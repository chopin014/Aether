import {
    type FilePeekContents,
    type FilePeekToken,
    type FilePeekTone,
    fileExtension,
    fileKind,
} from "@element-hq/web-shared-components";

/** The largest file whose contents are fetched to show how it starts, in bytes. */
export const MAX_PEEK_SIZE = 64 * 1024;

/** How many lines or rows show before the rest is asked for: as many as fit, and one that fades out. */
const FIRST_LINES = 7;
const FIRST_ROWS = 5;
/** How many show when it is. */
export const MAX_PEEK_LINES = 500;

/** Sizes that a table or a line of code is cut to, whatever its file holds. */
const MAX_COLUMNS = 20;
const MAX_CELL_LENGTH = 200;
const MAX_LINE_LENGTH = 2000;
/** About how many characters of text fit in the width of a card. */
const WRAPS_AT = 62;

/** What highlight.js calls a language, where a file's extension is not one of its names for it. */
const LANGUAGES: Record<string, string> = {
    jsonc: "json",
    json5: "json",
    ipynb: "json",
    pcss: "scss",
    vue: "xml",
    svelte: "xml",
    cfg: "ini",
    conf: "ini",
    env: "ini",
    fish: "bash",
    bat: "dos",
    hpp: "cpp",
};

/** The colour of each kind of piece highlight.js tells apart; the others stay plain. */
const TONES: Record<string, FilePeekTone> = {
    "hljs-keyword": "keyword",
    "hljs-literal": "keyword",
    "hljs-built_in": "keyword",
    "hljs-tag": "keyword",
    "hljs-selector-tag": "keyword",
    "hljs-meta": "keyword",
    "hljs-title": "name",
    "hljs-attr": "name",
    "hljs-attribute": "name",
    "hljs-section": "name",
    "hljs-property": "name",
    "hljs-variable": "name",
    "hljs-selector-class": "name",
    "hljs-selector-id": "name",
    "hljs-addition": "name",
    "hljs-string": "value",
    "hljs-number": "value",
    "hljs-regexp": "value",
    "hljs-symbol": "value",
    "hljs-deletion": "value",
    "hljs-comment": "comment",
    "hljs-quote": "comment",
};

/** Which preview a file gets, from its name and type; undefined for one that is not text. */
export function filePeekKind(name: string, mimetype?: string): FilePeekContents["kind"] | undefined {
    const kind = fileKind(name, mimetype);
    if (kind === "code") return "code";
    // Tables and texts have formats of their own too, which are not for reading as they are.
    if (kind === "table") return ["csv", "tsv"].includes(fileExtension(name)) ? "table" : undefined;
    if (kind === "text") return ["rtf", "epub"].includes(fileExtension(name)) ? undefined : "text";
    return undefined;
}

/** A file's text, or undefined if it is not text after all. */
export function decodeText(bytes: ArrayBuffer): string | undefined {
    const [first, second] = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
    const utf16 =
        (first === 0xff && second === 0xfe && "utf-16le") || (first === 0xfe && second === 0xff && "utf-16be");
    let text: string;
    try {
        text = new TextDecoder(utf16 || "utf-8", { fatal: true }).decode(bytes);
    } catch {
        if (utf16) return undefined;
        // What spreadsheets on Windows still save tables with accents in.
        text = new TextDecoder("windows-1252").decode(bytes);
    }
    // Text has none of these, and nearly everything else does.
    // oxlint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000e-\u001a]/.test(text) ? undefined : text;
}

/** What separates the columns: the one its first line has the most of, outside quotes. */
function separatorOf(text: string): string {
    const head = text.slice(0, text.search(/[\r\n]|$/)).replace(/"[^"]*"/g, "");
    return [",", ";", "\t", "|"].reduce((best, separator) =>
        head.split(separator).length > head.split(best).length ? separator : best,
    );
}

/** Reads a table's rows, whose cells can have separators, quotes and line breaks of their own inside quotes. */
export function parseTable(text: string): string[][] {
    const separator = separatorOf(text);
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;

    const endRow = (): void => {
        row.push(cell);
        // Tables made by hand often have empty lines, above all at the end.
        if (row.some((value) => value.trim())) rows.push(row);
        row = [];
        cell = "";
    };

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char !== '"') cell += char;
            else if (text[i + 1] === '"') cell += text[++i];
            else quoted = false;
        } else if (char === '"' && !cell) {
            quoted = true;
        } else if (char === separator) {
            row.push(cell);
            cell = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") i++;
            endRow();
        } else {
            cell += char;
        }
    }
    endRow();
    return rows;
}

/** Splits highlighted code into lines of coloured pieces. */
function tokensOf(html: string): FilePeekToken[][] {
    const lines: FilePeekToken[][] = [[]];
    const read = (parent: Node, outer?: FilePeekTone): void => {
        for (const node of parent.childNodes) {
            if (node instanceof Element) {
                const own = [...node.classList].map((name) => TONES[name]).find(Boolean);
                read(node, own ?? outer);
                continue;
            }
            for (const [i, text] of (node.textContent ?? "").split("\n").entries()) {
                if (i > 0) lines.push([]);
                if (text) lines.at(-1)!.push(outer ? { text, tone: outer } : { text });
            }
        }
    };
    // A document of its own, where nothing loads or runs.
    read(new DOMParser().parseFromString(`<pre>${html}</pre>`, "text/html").querySelector("pre")!);
    return lines;
}

async function highlight(code: string, name: string): Promise<FilePeekToken[][]> {
    const { default: highlighter } = await import("highlight.js");
    const extension = fileExtension(name);
    const language = LANGUAGES[extension] ?? extension;
    if (!highlighter.getLanguage(language)) return code.split("\n").map((text) => (text ? [{ text }] : []));
    return tokensOf(highlighter.highlight(code, { language, ignoreIllegals: true }).value);
}

/** A small file of text, which can be shown in part. */
export class FilePeekSource {
    private readonly rows?: string[][];
    private readonly lines: string[] = [];

    public constructor(
        private readonly kind: FilePeekContents["kind"],
        private readonly name: string,
        text: string,
    ) {
        if (kind === "table") {
            this.rows = parseTable(text);
            return;
        }
        // The line break at the end of the last line does not start another one.
        const body = text.replace(/\r\n?/g, "\n");
        // Not with a pattern: one that ends at the end of the text takes seconds on a file of nothing but line breaks.
        let end = body.length;
        while (body[end - 1] === "\n") end--;
        this.lines = end ? body.slice(0, end).split("\n") : [];
    }

    /** How many lines of text, or rows below the names of the columns, it has. */
    public get count(): number {
        return this.rows ? Math.max(0, this.rows.length - 1) : this.lines.length;
    }

    /** Whether there is nothing in it to show. */
    public get isEmpty(): boolean {
        return !(this.rows ?? this.lines).length;
    }

    /** Whether it is more than what shows of it at first. */
    public get hasMore(): boolean {
        if (this.rows) {
            // The fifth row is cut short by the edge of the card.
            return this.rows.length >= FIRST_ROWS || this.rows[0]?.length > 4;
        }
        if (this.kind === "code") return this.lines.length > 5 || this.lines.some((line) => line.length > 54);
        return this.lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / WRAPS_AT)), 0) > 5;
    }

    /** How many lines show of a file too long to be shown whole. */
    public get cutAt(): number | undefined {
        return this.count > MAX_PEEK_LINES ? MAX_PEEK_LINES : undefined;
    }

    /** Its first lines, or as much of it as can be shown. */
    public async contents(expanded: boolean): Promise<FilePeekContents> {
        if (this.rows) {
            const rows = this.rows.slice(0, expanded ? MAX_PEEK_LINES + 1 : FIRST_ROWS);
            const columns = Math.min(MAX_COLUMNS, Math.max(...rows.map((row) => row.length)));
            return {
                kind: "table",
                // Every row as long as the longest, as they often are not in the file.
                rows: rows.map((row) =>
                    Array.from({ length: columns }, (_, i) => (row[i] ?? "").trim().slice(0, MAX_CELL_LENGTH)),
                ),
            };
        }
        const lines = this.lines
            .slice(0, expanded ? MAX_PEEK_LINES : FIRST_LINES)
            .map((line) => line.slice(0, MAX_LINE_LENGTH));
        return this.kind === "code"
            ? { kind: "code", lines: await highlight(lines.join("\n"), this.name) }
            : { kind: "text", lines: lines.map((text) => (text ? [{ text }] : [])) };
    }
}
