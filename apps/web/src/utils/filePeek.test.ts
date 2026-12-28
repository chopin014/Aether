// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { decodeText, filePeekKind, FilePeekSource, MAX_PEEK_LINES, MAX_PEEK_SIZE, parseTable } from "./filePeek";

const bytes = (...values: number[]): ArrayBuffer => new Uint8Array(values).buffer;

describe("filePeekKind", () => {
    it.each([
        ["lojas.csv", undefined, "table"],
        ["notas.txt", undefined, "text"],
        ["orbit.ts", "video/mp2t", "code"],
        ["LICENSE", "text/plain", "text"],
        ["lojas.xlsx", undefined, undefined],
        ["livro.epub", undefined, undefined],
        ["foto.png", "image/png", undefined],
        ["Dockerfile", undefined, undefined],
    ])("%s (%s) is read as %s", (name, mimetype, kind) => {
        expect(filePeekKind(name, mimetype)).toBe(kind);
    });
});

describe("decodeText", () => {
    it("reads UTF-8, with or without its mark, and UTF-16", () => {
        expect(decodeText(new TextEncoder().encode("ação").buffer as ArrayBuffer)).toBe("ação");
        expect(decodeText(bytes(0xef, 0xbb, 0xbf, 0x61))).toBe("a");
        expect(decodeText(bytes(0xff, 0xfe, 0x61, 0, 0xe7, 0))).toBe("aç");
    });

    it("reads the accents of older Windows files", () => {
        expect(decodeText(bytes(0x50, 0x72, 0x65, 0xe7, 0x6f))).toBe("Preço");
    });

    it("refuses what is not text", () => {
        expect(decodeText(bytes(0x4d, 0x5a, 0, 0, 3))).toBeUndefined();
        expect(decodeText(bytes())).toBe("");
    });
});

describe("parseTable", () => {
    it("reads quotes, line breaks inside them, and empty lines", () => {
        expect(parseTable('a,b\r\n"1, um","diz ""oi""\nduas linhas"\r\n\r\n2,\r\n')).toEqual([
            ["a", "b"],
            ["1, um", 'diz "oi"\nduas linhas'],
            ["2", ""],
        ]);
    });

    it.each([";", "\t", "|"])("finds columns separated by %j", (separator) => {
        expect(parseTable(`"Nome, completo"${separator}Preço\nAna${separator}1,50`)).toEqual([
            ["Nome, completo", "Preço"],
            ["Ana", "1,50"],
        ]);
    });
});

describe("FilePeekSource", () => {
    it("shows the first rows of a table, all as long as the longest", async () => {
        const peek = new FilePeekSource("table", "a.csv", `a,b\n1\n${"2,x\n".repeat(9)}`);
        expect(peek.count).toBe(10);
        expect(peek.hasMore).toBe(true);
        const first = await peek.contents(false);
        expect(first).toMatchObject({ kind: "table" });
        expect(first.kind === "table" && first.rows.slice(0, 2)).toEqual([
            ["a", "b"],
            ["1", ""],
        ]);
        const all = await peek.contents(true);
        expect(all.kind === "table" && all.rows).toHaveLength(11);
    });

    it("counts lines as an editor would", () => {
        expect(new FilePeekSource("text", "a.txt", "um\r\ndois\n\ntrês\n").count).toBe(4);
        expect(new FilePeekSource("text", "a.txt", "\n").isEmpty).toBe(true);
        expect(new FilePeekSource("text", "a.txt", "um").hasMore).toBe(false);
        expect(new FilePeekSource("text", "a.txt", "palavra ".repeat(60)).hasMore).toBe(true);
    });

    it("is quick about a file of nothing but line breaks", () => {
        const start = performance.now();
        const peek = new FilePeekSource("text", "a.txt", `${"\n".repeat(MAX_PEEK_SIZE - 1)}x`);
        expect(peek.count).toBe(MAX_PEEK_SIZE);
        // It took almost three seconds with a pattern that ends at the end of the text.
        expect(performance.now() - start).toBeLessThan(500);
        expect(new FilePeekSource("text", "a.txt", "\n\n\n").isEmpty).toBe(true);
    });

    it("stops at a number of lines in a long file", async () => {
        const peek = new FilePeekSource("text", "a.log", "linha\n".repeat(MAX_PEEK_LINES + 1));
        expect(peek.cutAt).toBe(MAX_PEEK_LINES);
        const all = await peek.contents(true);
        expect(all.kind === "text" && all.lines).toHaveLength(MAX_PEEK_LINES);
    });

    it("colours code, also over several lines", async () => {
        const code = '/* a\nb */\nexport const x = "<b>1</b>"; // fim';
        const contents = await new FilePeekSource("code", "a.ts", code).contents(false);
        if (contents.kind !== "code") throw new Error("not code");
        expect(contents.lines[0]).toEqual([{ text: "/* a", tone: "comment" }]);
        expect(contents.lines[1]).toEqual([{ text: "b */", tone: "comment" }]);
        expect(contents.lines[2]).toContainEqual({ text: "export", tone: "keyword" });
        expect(contents.lines[2]).toContainEqual({ text: '"<b>1</b>"', tone: "value" });
        expect(contents.lines.map((line) => line.map(({ text }) => text).join("")).join("\n")).toBe(code);
    });

    it("shows code in a language it does not know without colours", async () => {
        const contents = await new FilePeekSource("code", "a.toml5", "a = 1\n\nb").contents(false);
        expect(contents).toEqual({ kind: "code", lines: [[{ text: "a = 1" }], [], [{ text: "b" }]] });
    });
});
