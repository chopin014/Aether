import { type IContent } from "matrix-js-sdk/src/matrix";
import { type EncryptedFile } from "matrix-js-sdk/src/types";

import {
    isVideoPage,
    type LinkPreview,
    type LinkPreviewImage,
    previewDescription,
    previewImageSize,
    previewNumber,
    previewTitle,
} from "./LinkPreview";
import { linkPreviewable } from "../utils/UrlUtils";

/** Previews sent inside a message: MSC4095, which was accepted, and the name it had before that. */
export const LINK_PREVIEWS_FIELD = "m.url_previews";
export const UNSTABLE_LINK_PREVIEWS_FIELD = "com.beeper.linkpreviews";

/** The site's icon, as a small `data:` URL, so that showing it asks nobody for anything. */
export const LINK_PREVIEW_ICON_FIELD = "io.aether.icon";
/** Room for a 32 pixel icon, while a message can hold 64 KiB in all. */
export const MAX_LINK_PREVIEW_ICON_LENGTH = 6000;
const ICON_URL = /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/;

/** What a message says about one of its links. */
export interface BundledLinkPreview {
    url: string;
    /** Nothing when the message only says that the link may have a preview. */
    preview?: LinkPreview;
}

/**
 * Reads the previews inside a message. Everything in them comes from the sender, so nothing is taken for granted and
 * links that are not in the message's text are left out.
 *
 * @returns nothing when the message does not say anything about previews, which is not the same as an empty list: that
 *     is a sender who wants none.
 */
export function readLinkPreviewBundle(content: IContent): BundledLinkPreview[] | undefined {
    const bundle = content[LINK_PREVIEWS_FIELD] ?? content[UNSTABLE_LINK_PREVIEWS_FIELD];
    if (!Array.isArray(bundle)) return undefined;
    const body = typeof content.body === "string" ? content.body : "";
    const previews = new Map<string, BundledLinkPreview>();
    for (const entry of bundle) {
        if (!entry || typeof entry !== "object") continue;
        const url = entry["matrix:matched_url"] ?? entry["matched_url"];
        if (typeof url !== "string" || !linkPreviewable(url) || !body.includes(url) || previews.has(url)) continue;
        previews.set(url, { url, preview: readEntry(url, entry) });
    }
    return [...previews.values()];
}

function readEntry(url: string, entry: Record<string, unknown>): LinkPreview | undefined {
    const preview: LinkPreview = {
        title: previewTitle(entry["og:title"]),
        description: previewDescription(entry["og:description"]),
        author: previewTitle(entry["profile:username"]),
        icon: readIcon(entry[LINK_PREVIEW_ICON_FIELD]),
        image: readImage(entry),
        video: isVideoPage(url, entry) || undefined,
    };
    // An address alone, however it is put, is not a preview.
    return preview.title || preview.description || preview.image ? preview : undefined;
}

function readIcon(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length > MAX_LINK_PREVIEW_ICON_LENGTH) return undefined;
    return ICON_URL.test(value) ? value : undefined;
}

function readImage(entry: Record<string, unknown>): LinkPreviewImage | undefined {
    const file = (entry["matrix:image:encrypted"] ?? entry["beeper:image:encryption"]) as EncryptedFile | undefined;
    const encrypted = typeof file?.url === "string" && file.url.startsWith("mxc://") && !!file.key;
    const mxc = entry["og:image"];
    if (!encrypted && !(typeof mxc === "string" && mxc.startsWith("mxc://"))) return undefined;
    const blurhash = entry["matrix:image:blurhash"];
    const mimetype = entry["og:image:type"];
    return {
        ...(encrypted ? { file } : { mxc: mxc as string }),
        ...previewImageSize(entry["og:image:width"], entry["og:image:height"]),
        size: previewNumber(entry["matrix:image:size"]),
        mimetype: typeof mimetype === "string" ? mimetype : undefined,
        blurhash: typeof blurhash === "string" && isBlurhash(blurhash) ? blurhash : undefined,
        alt: previewTitle(entry["og:image:alt"]),
    };
}

/** What a message says about one link, under both names. */
export interface LinkPreviewEntry {
    stable: Record<string, unknown>;
    unstable: Record<string, unknown>;
}

/** Says that a link may have a preview, without having one. */
export function bareEntry(url: string): LinkPreviewEntry {
    return { stable: { "matrix:matched_url": url }, unstable: { matched_url: url } };
}

/**
 * Writes a preview the way it is sent.
 * @param image - Its picture, where it was uploaded to.
 */
export function makeEntry(url: string, preview: LinkPreview, image: LinkPreviewImage | undefined): LinkPreviewEntry {
    const { title, description, author, video, icon, extra } = preview;
    const common = defined({
        "og:title": title,
        "og:description": description,
        "og:type": video ? "video.other" : undefined,
        "profile:username": author,
        ...(image && {
            "og:image": image.file ? undefined : image.mxc,
            "og:image:width": Math.round(image.width),
            "og:image:height": Math.round(image.height),
            "og:image:type": image.mimetype,
            "og:image:alt": image.alt,
            "matrix:image:size": image.size,
        }),
        ...extra,
    });
    return {
        stable: defined({
            "matrix:matched_url": url,
            ...common,
            "matrix:image:encrypted": image?.file,
            "matrix:image:blurhash": image?.blurhash,
            [LINK_PREVIEW_ICON_FIELD]: icon?.startsWith("data:") ? icon : undefined,
        }),
        unstable: defined({ "matched_url": url, ...common, "beeper:image:encryption": image?.file }),
    };
}

function defined(entry: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
}

/** The entries that a message has, by their links, to send them again as they are. */
export function readEntries(content: IContent): Map<string, LinkPreviewEntry> {
    const entries = new Map<string, LinkPreviewEntry>();
    const stable = Array.isArray(content[LINK_PREVIEWS_FIELD]) ? content[LINK_PREVIEWS_FIELD] : [];
    const unstable = Array.isArray(content[UNSTABLE_LINK_PREVIEWS_FIELD]) ? content[UNSTABLE_LINK_PREVIEWS_FIELD] : [];
    for (const { url, preview } of readLinkPreviewBundle(content) ?? []) {
        const made = preview ? makeEntry(url, preview, preview.image) : bareEntry(url);
        entries.set(url, {
            stable: stable.find((entry) => entry?.["matrix:matched_url"] === url) ?? made.stable,
            unstable: unstable.find((entry) => entry?.["matched_url"] === url) ?? made.unstable,
        });
    }
    return entries;
}

/** A message can be 64 KiB with all that is around it, and encrypting it makes it a third larger. */
const MAX_CONTENT_LENGTH = 44_000;

/**
 * Leaves out what does not fit into the message: first the icons, then what is known of the last links, and then those
 * links themselves.
 */
export function withinSize(entries: LinkPreviewEntry[], content: IContent): LinkPreviewEntry[] {
    const size = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
    const { [LINK_PREVIEWS_FIELD]: _stable, [UNSTABLE_LINK_PREVIEWS_FIELD]: _unstable, ...rest } = content;
    const room = MAX_CONTENT_LENGTH - size(rest);
    if (size(entries) <= room) return entries;
    const fitting = entries.map(({ stable, unstable }) => {
        const { [LINK_PREVIEW_ICON_FIELD]: _icon, ...others } = stable;
        return { stable: others, unstable };
    });
    for (let i = fitting.length - 1; i >= 0 && size(fitting) > room; i--) {
        fitting[i] = bareEntry(String(fitting[i].unstable.matched_url));
    }
    while (fitting.length && size(fitting) > room) fitting.pop();
    return fitting;
}

const BASE83 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~";

/** Whether text is a blurhash that can be drawn; drawing anything else throws. */
export function isBlurhash(text: string): boolean {
    if (text.length < 6 || ![...text].every((char) => BASE83.includes(char))) return false;
    const size = BASE83.indexOf(text[0]);
    return text.length === 4 + 2 * (Math.floor(size / 9) + 1) * ((size % 9) + 1);
}
