import { type LinkPreviewItem } from "@element-hq/web-shared-components";
import encrypt from "matrix-encrypt-attachment";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { type EncryptedFile } from "matrix-js-sdk/src/types";

import { mediaFromContent, mediaFromMxc } from "../customisations/Media";
import { getBlobSafeMimeType } from "../utils/blobs";
import { readUpTo } from "../utils/fetchSmallFile";
import { type LinkPreview } from "./LinkPreview";

const logger = rootLogger.getChild("LinkPictures");

/** Twice the size they are shown at, for sharp screens. */
const PICTURE_SIZE = { width: 800, height: 600 };
const ICON_SIZE = 48;

/** The ones made here are about 100 KB each, but other apps send them as the site has them. */
const MAX_PICTURES = 100;
const MAX_KEPT_BYTES = 64 * 1024 * 1024;
/** Whoever sent a picture may have lied about its size, so no more than this of it is ever downloaded. */
export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const MAX_DOWNLOADS = 4;
const DOWNLOAD_TIMEOUT_MS = 20_000;

/**
 * The pictures of previews that are here: the encrypted ones that were decrypted, so that going back to a conversation
 * shows them at once, and the ones that were made here. All their object URLs are made and taken back here.
 */
export class LinkPictures {
    private static internalInstance?: LinkPictures;

    public static get instance(): LinkPictures {
        return (this.internalInstance ??= new LinkPictures());
    }

    /** By `mxc://` URL, or by the picture itself when it is not on a homeserver. The one used longest ago is first. */
    private readonly pictures = new Map<string | Blob, { url: string; size: number }>();
    private keptBytes = 0;
    private readonly pending = new Map<string, Promise<string>>();
    /** Not worth downloading again. */
    private readonly tooLarge = new Set<string>();
    private downloads = 0;
    private readonly waiting: (() => void)[] = [];
    /** Stops the downloads when everything is forgotten. */
    private forgotten = new AbortController();

    /** Where a picture can be shown from, if it is here. */
    public get(file: EncryptedFile): string | undefined {
        return this.use(file.url);
    }

    /** Where a picture that was made here can be shown from. */
    public of(blob: Blob): string {
        return this.use(blob) ?? this.keep(blob, blob);
    }

    /** Remembers a picture that is here before it was downloaded, such as one that was just sent. */
    public add(mxc: string, blob: Blob): string {
        this.drop(mxc);
        return this.keep(mxc, blob);
    }

    /** Downloads and decrypts a picture. */
    public async load(file: EncryptedFile, mimetype?: string): Promise<string> {
        const here = this.get(file);
        if (here) return here;
        if (this.tooLarge.has(file.url)) throw new Error("Too large");
        let pending = this.pending.get(file.url);
        if (!pending) {
            const { signal } = this.forgotten;
            pending = this.download(file, mimetype, signal)
                .then((blob) => {
                    signal.throwIfAborted();
                    return this.add(file.url, blob);
                })
                .finally(() => {
                    if (!signal.aborted) this.pending.delete(file.url);
                });
            this.pending.set(file.url, pending);
        }
        return pending;
    }

    /** Forgets everything, as when signing out. */
    public clear(): void {
        this.forgotten.abort();
        this.forgotten = new AbortController();
        for (const key of this.pictures.keys()) this.drop(key);
        this.pending.clear();
        this.tooLarge.clear();
    }

    private use(key: string | Blob): string | undefined {
        const picture = this.pictures.get(key);
        if (!picture) return undefined;
        this.pictures.delete(key);
        this.pictures.set(key, picture);
        return picture.url;
    }

    private keep(key: string | Blob, blob: Blob): string {
        const url = URL.createObjectURL(blob);
        this.pictures.set(key, { url, size: blob.size });
        this.keptBytes += blob.size;
        for (const oldest of this.pictures.keys()) {
            if (this.pictures.size <= MAX_PICTURES && this.keptBytes <= MAX_KEPT_BYTES) break;
            // One that is on screen stays there: it has been drawn already.
            if (oldest !== key) this.drop(oldest);
        }
        return url;
    }

    private drop(key: string | Blob): void {
        const picture = this.pictures.get(key);
        if (!picture) return;
        this.pictures.delete(key);
        this.keptBytes -= picture.size;
        URL.revokeObjectURL(picture.url);
    }

    /** Waits for its turn, as a conversation can come with any number of pictures. */
    private async download(file: EncryptedFile, mimetype: string | undefined, forgotten: AbortSignal): Promise<Blob> {
        if (this.downloads >= MAX_DOWNLOADS) await new Promise<void>((resolve) => this.waiting.push(resolve));
        else this.downloads++;
        try {
            forgotten.throwIfAborted();
            const signal = AbortSignal.any([forgotten, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
            const address = mediaFromContent({ file }).srcHttp;
            if (!address) throw new Error("Not on a homeserver");
            const response = await fetch(address, { signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await readUpTo(response, MAX_PICTURE_BYTES);
            if (!data) {
                this.tooLarge.add(file.url);
                throw new Error("Too large");
            }
            // The type comes from the sender, and only some are safe to open.
            const type = getBlobSafeMimeType(mimetype?.split(";")[0].trim() ?? "");
            return new Blob([await encrypt.decryptAttachment(data, file)], { type });
        } finally {
            const next = this.waiting.shift();
            if (next) next();
            else this.downloads--;
        }
    }
}

interface ShowPicturesOptions {
    client: MatrixClient;
    /** Whether pictures are shown at all. Their place is kept either way. */
    visible: boolean;
    /** Called when a picture that had to be decrypted can be shown. */
    onReady: () => void;
}

/** The pictures of a preview as something that can be shown. */
export function showPictures(
    { icon, image }: LinkPreview,
    { client, visible, onReady }: ShowPicturesOptions,
): Pick<LinkPreviewItem, "icon" | "picture"> {
    const thumbnail = (mxc: string, width: number, height: number): string | undefined =>
        mediaFromMxc(mxc, client).getThumbnailOfSourceHttp(width, height, "scale") ?? undefined;

    let src: string | undefined;
    if (image && visible) {
        const { blob, mxc, file, mimetype } = image;
        const here = blob ? LinkPictures.instance.of(blob) : file && LinkPictures.instance.get(file);
        src = image.src ?? here ?? (mxc && thumbnail(mxc, PICTURE_SIZE.width, PICTURE_SIZE.height));
        if (file && !src) {
            LinkPictures.instance.load(file, mimetype).then(onReady, (error) => {
                logger.warn("Could not decrypt the picture of a link preview", error);
            });
        }
    }
    let shownIcon = icon;
    if (icon && !icon.startsWith("data:")) {
        if (!visible) shownIcon = undefined;
        else if (icon.startsWith("mxc://")) shownIcon = thumbnail(icon, ICON_SIZE, ICON_SIZE);
    }
    return {
        icon: shownIcon,
        picture: image && {
            src,
            blurhash: image.blurhash,
            width: image.width,
            height: image.height,
            alt: image.alt,
        },
    };
}
