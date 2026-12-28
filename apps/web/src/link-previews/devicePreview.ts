import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import PlatformPeg from "../PlatformPeg";
import { linkDomain, type LinkPreview, type LinkPreviewImage, previewImageSize, previewTitle } from "./LinkPreview";
import { encodeIcon, encodePicture } from "./linkPictureEncoder";
import { type LinkPreviewSource } from "./linkPreviewSources";
import { decodePage, type PagePicture, readPage } from "./readPage";
import { type LinkPreviewFetch, pageAddress, readFromService, tidyDescription } from "./sitePreviews";

const logger = rootLogger.getChild("devicePreview");

/** Pictures smaller than this are the site's icon, or there to count visits. */
const MIN_PICTURE_PX = 96;
/** How long a preview that was made is used again, as when a link is pasted, removed and pasted again. */
const REUSE_MS = 10 * 60 * 1000;
const MAX_REUSED = 30;

const recent = new Map<string, { at: number; preview: Promise<LinkPreview | null> }>();

/** Makes previews on this device, on platforms that can: only the site gets to know that someone has its link. */
export function devicePreviews(): LinkPreviewSource | undefined {
    const platform = PlatformPeg.get();
    if (!platform?.canFetchLinkPreviews) return undefined;
    return makeOnce;
}

/** Forgets the previews that were made, as when signing out. */
export function forgetDevicePreviews(): void {
    recent.clear();
}

const makeOnce: LinkPreviewSource = (url) => {
    const known = recent.get(url);
    if (known && Date.now() - known.at < REUSE_MS) return known.preview;
    const platform = PlatformPeg.get()!;
    const preview = makeLinkPreview(url, (address, kind) => platform.fetchForLinkPreview(address, kind));
    recent.delete(url);
    recent.set(url, { at: Date.now(), preview });
    // What failed may work the next time.
    preview.catch(() => recent.delete(url));
    for (const oldest of recent.keys()) {
        if (recent.size <= MAX_REUSED) break;
        recent.delete(oldest);
    }
    return preview;
};

function repeats(text: string | undefined, other: string | undefined): boolean {
    return !!text && !!other?.toLowerCase().includes(text.toLowerCase());
}

/**
 * Makes a link's preview from its page.
 *
 * @param url - The link.
 * @param fetch - How to get something from a site.
 * @returns nothing when the page has nothing to say, or refuses to.
 * @throws when the site could not be reached.
 */
export async function makeLinkPreview(url: string, fetch: LinkPreviewFetch): Promise<LinkPreview | null> {
    let page = await readFromService(url, fetch).catch((e) => {
        logger.debug("Could not read a site's service", e);
        return undefined;
    });
    if (!page) {
        const { status, url: address, contentType, body } = await fetch(pageAddress(url), "page");
        if (status < 200 || status >= 300 || !body.length) return null;
        if (contentType.trim().toLowerCase().startsWith("image/")) return picturePreview(url, body, contentType);
        page = readPage(address, decodePage(body, contentType));
    }
    page = tidyDescription(url, page);

    const [image, icon] = await Promise.all([getPicture(page.pictures, fetch), getIcon(page.icons, fetch)]);
    const { title, author, video, siteName } = page;
    const description = isSaid(page.description, title, siteName) ? undefined : page.description;
    const preview: LinkPreview = {
        title,
        description,
        // Profiles and posts often have the name in the title already.
        author: repeats(author, siteName) || (!video && repeats(author, title)) ? undefined : author,
        icon,
        image,
        video,
    };
    return saysSomething(url, preview) ? preview : null;
}

/** The preview of a link that is a picture itself. */
async function picturePreview(url: string, body: Uint8Array, contentType: string): Promise<LinkPreview | null> {
    const image = await toImage({ url }, body, contentType);
    let name = new URL(url).pathname.split("/").pop() ?? "";
    try {
        name = decodeURIComponent(name);
    } catch {
        // Shown as it is.
    }
    return image ? { title: previewTitle(name), image } : null;
}

function isSaid(text: string | undefined, ...before: (string | undefined)[]): boolean {
    return before.some((said) => said?.toLowerCase() === text?.toLowerCase());
}

/** Whether a preview has more to it than the link itself, which is shown above it. */
function saysSomething(url: string, { title, description, image }: LinkPreview): boolean {
    if (image || description) return true;
    if (!title) return false;
    // The name of the site is in its address already.
    const domain = linkDomain(url);
    return !domain.startsWith(title.toLowerCase().replace(/\s+/g, ""));
}

async function getPicture(pictures: PagePicture[], fetch: LinkPreviewFetch): Promise<LinkPreviewImage | undefined> {
    for (const picture of pictures) {
        try {
            const { status, contentType, body } = await fetch(picture.url, "image");
            const image = status === 200 && body.length ? await toImage(picture, body, contentType) : undefined;
            if (image) return image;
        } catch (e) {
            logger.debug("Could not get a page's picture", e);
        }
    }
}

async function toImage(
    { alt, shape }: PagePicture,
    body: Uint8Array,
    contentType: string,
): Promise<LinkPreviewImage | undefined> {
    const { blob, width, height, blurhash } = await encodePicture(body, contentType, shape);
    if (width < MIN_PICTURE_PX || height < MIN_PICTURE_PX) return undefined;
    return {
        blob,
        mimetype: blob.type,
        size: blob.size,
        ...previewImageSize(width, height),
        blurhash,
        alt,
    };
}

async function getIcon(icons: string[], fetch: LinkPreviewFetch): Promise<string | undefined> {
    // Each one is a request that the preview waits for.
    for (const url of icons.slice(0, 3)) {
        try {
            if (url.startsWith("data:")) {
                const [, type, data] = /^data:([^;,]+);base64,(.*)$/s.exec(url) ?? [];
                if (data)
                    return await encodeIcon(
                        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
                        type,
                    );
                continue;
            }
            const { status, contentType, body } = await fetch(url, "image");
            if (status !== 200 || !body.length) continue;
            const icon = await encodeIcon(body, contentType);
            if (icon) return icon;
        } catch (e) {
            logger.debug("Could not get a site's icon", e);
        }
    }
}
