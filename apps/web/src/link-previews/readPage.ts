import { isVideoPage, previewDescription, previewNumber, previewTitle } from "./LinkPreview";

/** A picture that a page says it has, not looked at yet. */
export interface PagePicture {
    url: string;
    width?: number;
    height?: number;
    alt?: string;
    /** The shape, as width divided by height, to cut it to, for one that has bars at its sides. */
    shape?: number;
}

/** What a page says about itself. */
export interface PageDescription {
    title?: string;
    description?: string;
    author?: string;
    siteName?: string;
    video?: boolean;
    /** The best one first. */
    pictures: PagePicture[];
    /** Addresses of the site's icon, the best one first. */
    icons: string[];
}

/** Turns a page into text the way a browser would: by what the site says, then by what the page says. */
export function decodePage(body: Uint8Array, contentType: string): string {
    const start = new TextDecoder("latin1").decode(body.subarray(0, 4096));
    const charset =
        /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ??
        /<meta[^>]+charset=["']?([\w-]+)/i.exec(start)?.[1] ??
        "utf-8";
    try {
        return new TextDecoder(charset).decode(body);
    } catch {
        // A charset that nobody knows.
        return new TextDecoder().decode(body);
    }
}

/**
 * Reads what a page says about itself for link previews: OpenGraph, the same for Twitter, or else plain HTML.
 *
 * @param url - Where the page was, for what it links to.
 * @param html - The page. It is only read: nothing in it runs or loads.
 */
export function readPage(url: string, html: string): PageDescription {
    const page = new DOMParser().parseFromString(html, "text/html");
    const base = resolve(page.querySelector("base[href]")?.getAttribute("href"), url) ?? url;

    const meta: Record<string, string> = {};
    for (const element of page.querySelectorAll("meta[content]")) {
        const name = (element.getAttribute("property") ?? element.getAttribute("name"))?.trim().toLowerCase();
        const content = element.getAttribute("content")?.trim();
        // The first one is the main one when there are several, as with pictures.
        if (name && content) meta[name] ??= content;
    }

    const siteName = previewTitle(meta["og:site_name"]);
    const heading = previewTitle(page.querySelector("head title")?.textContent);
    const title = [meta["og:title"] ?? meta["twitter:title"], heading, siteName]
        .map((name) => previewTitle(name?.replace(FIRST_PAGE, "")))
        .find((name) => name);
    const author = previewTitle(meta["profile:username"] ?? meta["article:author"] ?? meta["author"]);
    return {
        title: title && withoutSiteName(title, siteName),
        description: previewDescription(meta["og:description"] ?? meta["twitter:description"] ?? meta["description"]),
        // Many sites put the address of the author's page here.
        author: author && !URL.canParse(author) ? author : undefined,
        siteName,
        video: isVideoPage(url, meta) || undefined,
        pictures: readPictures(meta, base),
        icons: readIcons(page, base),
    };
}

/** The domain is next to the title anyway, so "Page | Site" says it twice. */
function withoutSiteName(title: string, siteName?: string): string {
    if (!siteName || !title.toLowerCase().endsWith(siteName.toLowerCase())) return title;
    // Only behind a separator: in "Live on Site" it is part of the sentence.
    return /^(.+?)\s+[|·•—–-]\s+$/.exec(title.slice(0, -siteName.length))?.[1] ?? title;
}

/** What a site calls its first page, which says nothing next to a link. */
const FIRST_PAGE = /^(home ?page|home|index|in[ií]cio|p[aá]gina inicial|untitled)(?:\s+[|\\·•—–-]\s+|$)/i;

function readPictures(meta: Record<string, string>, base: string): PagePicture[] {
    const url = resolve(meta["og:image:secure_url"] ?? meta["og:image"] ?? meta["og:image:url"], base);
    const other = resolve(meta["twitter:image"] ?? meta["twitter:image:src"], base);
    const pictures: PagePicture[] = [];
    if (url) {
        pictures.push({
            url,
            width: previewNumber(meta["og:image:width"]),
            height: previewNumber(meta["og:image:height"]),
            alt: previewTitle(meta["og:image:alt"]),
        });
    }
    if (other && other !== url) pictures.push({ url: other, alt: previewTitle(meta["twitter:image:alt"]) });
    return pictures;
}

/** Icons are shown at 22 pixels, so at 44 on a sharp screen. */
const ICON_PX = 44;

function readIcons(page: Document, base: string): string[] {
    const icons: { url: string; score: number }[] = [];
    for (const link of page.querySelectorAll("link[rel][href]")) {
        const rel = link.getAttribute("rel")!.toLowerCase().split(/\s+/);
        const url = resolve(link.getAttribute("href"), base);
        if (!url || !rel.some((name) => name === "icon" || name.startsWith("apple-touch-icon"))) continue;
        const size = previewNumber(link.getAttribute("sizes")) ?? 0;
        const vector = /svg/.test(link.getAttribute("type") ?? "") || /\.svg($|\?)/.test(url);
        // The smallest one that is large enough, as the largest can be a whole poster.
        let score = 1;
        if (vector) score = 3;
        else if (size >= ICON_PX) score = 4 - size / 10_000;
        else if (rel.some((name) => name.startsWith("apple"))) score = 3.5;
        else if (size) score = 1 + size / 100;
        // Some sites have another icon for dark browsers; the plain one is what people know.
        if (link.hasAttribute("media")) score -= 0.5;
        icons.push({ url, score });
    }
    const urls = icons.sort((a, b) => b.score - a.score).map(({ url }) => url);
    return [...new Set([...urls, new URL("/favicon.ico", base).href])];
}

/** An address on a page as a full one, if it leads to a website or holds a picture itself. */
function resolve(address: string | null | undefined, base: string): string | undefined {
    if (!address || !URL.canParse(address, base)) return undefined;
    const url = new URL(address, base);
    return ["http:", "https:"].includes(url.protocol) || address.startsWith("data:image/") ? url.href : undefined;
}
