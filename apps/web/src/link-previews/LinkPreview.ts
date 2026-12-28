import { type EncryptedFile } from "matrix-js-sdk/src/types";

/** A preview's picture, wherever it comes from. */
export interface LinkPreviewImage {
    /** Where it can be shown from as it is. */
    src?: string;
    /** The picture itself, for one that was made here and is not on a homeserver yet. */
    blob?: Blob;
    /** On a homeserver, as anyone can read it. */
    mxc?: string;
    /** On a homeserver, encrypted. */
    file?: EncryptedFile;
    mimetype?: string;
    /** In bytes. */
    size?: number;
    width: number;
    height: number;
    blurhash?: string;
    alt?: string;
}

/** What is known about the page a link leads to. */
export interface LinkPreview {
    title?: string;
    description?: string;
    /** Who made it, such as a video's channel. */
    author?: string;
    /** The site's icon, as a `data:` or homeserver URL. The site itself is never asked for it. */
    icon?: string;
    image?: LinkPreviewImage;
    /** Whether the page is a video. */
    video?: boolean;
    /** What a module adds to the preview when it is sent. */
    extra?: Record<string, unknown>;
}

const MAX_TITLE_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 600;
/** Wider pictures than this are cut at the sides, or they would be a line. */
const MAX_ASPECT_RATIO = 4;

/** One line of text out of something that is not trusted to be text, or nothing. */
export function previewText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== "string") return undefined;
    const text = value
        .slice(0, maxLength * 4)
        .replace(/\s+/g, " ")
        .trim();
    if (!text) return undefined;
    return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}

export const previewTitle = (value: unknown): string | undefined => previewText(value, MAX_TITLE_LENGTH);
export const previewDescription = (value: unknown): string | undefined => previewText(value, MAX_DESCRIPTION_LENGTH);

/** A number that OpenGraph may give as a string, or nothing. */
export function previewNumber(value: unknown): number | undefined {
    const number = typeof value === "string" ? Number.parseInt(value, 10) : value;
    return typeof number === "number" && Number.isFinite(number) && number > 0 ? number : undefined;
}

/**
 * The size to give a picture's place. Without a size it is taken to be a small square, which gets a place of fixed
 * size at the end of a row.
 */
export function previewImageSize(width: unknown, height: unknown): { width: number; height: number } {
    const w = previewNumber(width);
    const h = previewNumber(height);
    if (!w || !h) return { width: 48, height: 48 };
    return { width: w, height: Math.max(h, w / MAX_ASPECT_RATIO) };
}

/** The site a link leads to, as people know it. */
export function linkDomain(url: string): string {
    return new URL(url).hostname.replace(/^www\./, "");
}

/** Whether a link leads to one of these sites, or to a part of one, such as `m.` for phones. */
export function isOnSite(url: string, sites: readonly string[]): boolean {
    const { hostname } = new URL(url);
    return sites.some((site) => hostname === site || hostname.endsWith(`.${site}`));
}

const VIDEO_SITES = [
    "youtube.com",
    "youtu.be",
    "vimeo.com",
    "twitch.tv",
    "dailymotion.com",
    "dai.ly",
    "streamable.com",
];
/** These call their pictures videos. */
const GIF_SITES = ["giphy.com", "tenor.com"];
/** X says that every post is an article, but the pictures of those with a video come from an address of their own. */
const X_VIDEO_PICTURE = /^https:\/\/[\w.]+\/images\/media-preview\//;
const TIKTOK_VIDEO = /^\/(@[^/]+\/video\/\d|v\/\d|t\/\w)/;

/** Whether a page is a video, from its OpenGraph type and what it links to. */
export function isVideoPage(url: string, og: Record<string, unknown>): boolean {
    const { hostname, pathname } = new URL(url);
    if (isOnSite(url, GIF_SITES)) return false;
    if (isOnSite(url, ["facebook.com"])) return /\/(watch|reel|videos)\b/.test(pathname);
    const type = og["og:type"];
    // The other types are pages about films and series.
    if (type === "video" || type === "video.other") return true;
    if (isOnSite(url, ["tiktok.com"])) return TIKTOK_VIDEO.test(pathname) || /^v[mt]\./.test(hostname);
    if (isOnSite(url, ["x.com", "twitter.com"])) {
        const picture = og["og:image"];
        return typeof picture === "string" && X_VIDEO_PICTURE.test(picture);
    }
    // Many ordinary pages carry a video, so having one only counts on sites that are about them.
    return isOnSite(url, VIDEO_SITES) && !!(og["og:video"] || og["og:video:url"] || og["og:video:type"]);
}

/** Whether the pictures of a site's videos have a play button drawn into them. */
export function hasDrawnPlay(url: string): boolean {
    return isOnSite(url, ["tiktok.com", "x.com", "twitter.com"]);
}

/** Where people post things, and what the address of a post looks like there. */
const POSTS: [sites: string[], path: RegExp][] = [
    [["instagram.com"], /\/(p|reels?|tv)\/[\w-]+/],
    [["threads.net", "threads.com"], /\/post\/\w/],
    [["x.com", "twitter.com"], /\/status\/\d/],
    [["bsky.app"], /\/post\/\w/],
    [["facebook.com"], /\/(posts|photos?|reel|share|videos|watch)\b|photo\.php|permalink\.php/],
    [["pinterest.com"], /\/pin\//],
    [["fb.watch", "pin.it", "imgur.com", "giphy.com", "tenor.com"], /\/\w/],
    [["reddit.com"], /\/(comments|s|gallery)\//],
    [["tumblr.com"], /\/\d+/],
    [["mastodon.social"], /\/@[^/]+\/\d/],
];

/**
 * Whether a link is to something a person posted, where the text and the pictures matter more than the page. Those are
 * shown in full: a picture of any shape and more of the text.
 */
export function isPost(url: string): boolean {
    const { pathname } = new URL(url);
    if (/\.(png|jpe?g|webp|gif|avif)$/i.test(pathname)) return true;
    return POSTS.some(([sites, path]) => isOnSite(url, sites) && path.test(pathname));
}
