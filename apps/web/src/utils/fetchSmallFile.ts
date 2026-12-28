import encrypt from "matrix-encrypt-attachment";
import { type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { type MediaEventContent } from "matrix-js-sdk/src/types";

import { mediaFromContent } from "../customisations/Media";
import { queryUploadedMediaCache } from "./UploadedMediaCache";

/**
 * Reads a response, and stops the download as soon as there is more of it than wanted.
 *
 * @returns the bytes, or undefined if there are more than the limit
 */
export async function readUpTo(response: Response, limit: number): Promise<ArrayBuffer | undefined> {
    if (Number(response.headers.get("content-length")) > limit) {
        await response.body?.cancel();
        return undefined;
    }
    const reader = response.body?.getReader();
    if (!reader) return new ArrayBuffer(0);
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return new Blob(chunks).arrayBuffer();
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            return undefined;
        }
        chunks.push(value);
    }
}

/**
 * Fetches the file of a message nobody asked to download, decrypted if it was encrypted. Whoever sent it may have lied
 * about its size, so no more than the limit is ever downloaded or held.
 *
 * @param event - the message with the file
 * @param limit - the most bytes it may have
 * @returns the bytes of the file, or undefined if there are more
 */
export async function fetchSmallFile(event: MatrixEvent, limit: number): Promise<ArrayBuffer | undefined> {
    const content = event.getContent<MediaEventContent>();
    const media = mediaFromContent(content);
    const uploaded = queryUploadedMediaCache(media.srcMxc);
    if (uploaded) return uploaded.size > limit ? undefined : uploaded.arrayBuffer();

    const data = await readUpTo(await media.downloadSource(), limit);
    // Encryption leaves the size as it is.
    return data && media.isEncrypted ? encrypt.decryptAttachment(data, content.file!) : data;
}
