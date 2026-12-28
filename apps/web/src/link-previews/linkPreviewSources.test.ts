import { describe, expect, it, vi } from "vitest";
import { type MatrixClient, MatrixError } from "matrix-js-sdk/src/matrix";

import { type UrlPreviewApi } from "../modules/UrlPreviewApi";
import { homeserverPreviews, modulePreviews } from "./linkPreviewSources";

const LINK = "https://example.org/a";

describe("homeserverPreviews", () => {
    const ask = (getUrlPreview: () => Promise<unknown>): Promise<unknown> =>
        homeserverPreviews({ getUrlPreview } as unknown as MatrixClient, 1)(LINK);

    it("tells a page without a preview from a homeserver that could not say", async () => {
        await expect(ask(async () => ({ "og:title": "A" }))).resolves.toMatchObject({ title: "A" });
        await expect(ask(() => Promise.reject(new MatrixError({}, 502)))).resolves.toBeNull();
        await expect(ask(() => Promise.reject(new MatrixError({}, 429)))).rejects.toThrow();
        await expect(ask(() => Promise.reject(new Error("Offline")))).rejects.toThrow("Offline");
    });
});

describe("modulePreviews", () => {
    it("takes everything a module says", async () => {
        const getPreview = vi
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                title: "A",
                description: "About",
                author: "Ann",
                siteIcon: "data:x",
                image: {
                    imageThumb: "https://m/t.png",
                    mxcImageFull: "mxc://a/b",
                    imageType: "image/png",
                    fileSize: 5,
                    width: 800,
                    height: 400,
                    alt: "Alt",
                    playable: true,
                },
                additionalBundleContent: { x: 1 },
            });
        const source = modulePreviews({ getPreview } as unknown as UrlPreviewApi);
        await expect(source(LINK)).resolves.toBeNull();
        await expect(source(LINK)).resolves.toEqual({
            title: "A",
            description: "About",
            author: "Ann",
            icon: "data:x",
            image: {
                src: "https://m/t.png",
                mxc: "mxc://a/b",
                mimetype: "image/png",
                size: 5,
                width: 800,
                height: 400,
                alt: "Alt",
            },
            video: true,
            extra: { x: 1 },
        });
    });
});
