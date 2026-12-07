/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { coverFromItems, findSteamCover, pickSteamCover, steamCoverUrl } from "./gameCovers.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

function image(bytes = JPEG): Response {
    return new Response(bytes, { headers: { "content-type": "image/jpeg", "content-length": String(bytes.length) } });
}

describe("gameCovers", () => {
    let dir: string | undefined;
    afterEach(async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
        dir = undefined;
    });

    it("picks the portrait cover from a Steam library cache folder", () => {
        expect(pickSteamCover(["header.jpg", "library_600x900.jpg", "logo.png"])).toBe("library_600x900.jpg");
        expect(pickSteamCover(["abc/library_capsule.jpg", "library_capsule_2x.jpg"])).toBe("library_capsule_2x.jpg");
        expect(pickSteamCover(["header.jpg"])).toBeUndefined();
    });

    it("reads the address of a newer game's cover from the store API, and nothing it does not expect", () => {
        const items = (assets: object) => ({ response: { store_items: [{ assets }] } });
        expect(
            coverFromItems(
                items({
                    asset_url_format: "steam/apps/1030300/${FILENAME}?t=1776125736",
                    library_capsule: "93637c34/library_capsule.jpg",
                }),
            ),
        ).toBe(
            "https://shared.steamstatic.com/store_item_assets/steam/apps/1030300/93637c34/library_capsule.jpg?t=1776125736",
        );
        expect(
            coverFromItems(items({ asset_url_format: "//evil.example/${FILENAME}", library_capsule: "a.jpg" })),
        ).toBe(undefined);
        expect(coverFromItems({})).toBeUndefined();
    });

    it("uses the local cache first, without going online", async () => {
        dir = await mkdtemp(path.join(tmpdir(), "covers-"));
        await mkdir(path.join(dir, "427520"));
        await writeFile(path.join(dir, "427520", "library_600x900.jpg"), JPEG);
        const fetch = vi.fn();
        expect(await findSteamCover("427520", { caches: [dir], fetch })).toEqual(JPEG);
        expect(fetch).not.toHaveBeenCalled();
    });

    it("downloads the usual cover, else asks the store API where it is", async () => {
        const fetch = vi.fn(async (url: string) =>
            url === steamCoverUrl("427520") ? image() : new Response(null, { status: 404 }),
        );
        expect(await findSteamCover("427520", { caches: [], fetch })).toEqual(JPEG);

        const newer = vi.fn(async (url: string) => {
            if (url.startsWith("https://api.steampowered.com/"))
                return Response.json({
                    response: {
                        store_items: [
                            {
                                assets: {
                                    asset_url_format: "steam/apps/1030300/${FILENAME}",
                                    library_capsule: "h/library_capsule.jpg",
                                },
                            },
                        ],
                    },
                });
            if (url.endsWith("/h/library_capsule.jpg")) return image();
            return new Response(null, { status: 404 });
        });
        expect(await findSteamCover("1030300", { caches: [], fetch: newer })).toEqual(JPEG);
        expect(newer).toHaveBeenCalledTimes(3);
    });

    it("refuses odd ids, pages that are not images and oversized files", async () => {
        const fetch = vi.fn(async () => new Response("<html>", { headers: { "content-type": "text/html" } }));
        expect(await findSteamCover("../etc", { caches: [], fetch })).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
        expect(await findSteamCover("1", { caches: [], fetch })).toBeUndefined();
        const huge = vi.fn(async () => image(Buffer.alloc(5 * 1024 * 1024)));
        expect(await findSteamCover("2", { caches: [], fetch: huge })).toBeUndefined();
    });

    it("stops reading a cover that turns out larger than it said, and drops redirects away from Steam", async () => {
        let pulled = 0;
        // 20 MiB in 1 MiB pieces, while the headers claim 10 bytes.
        const endless = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (++pulled > 20) return controller.close();
                controller.enqueue(new Uint8Array(1024 * 1024));
            },
        });
        const lying = vi.fn(
            async () => new Response(endless, { headers: { "content-type": "image/jpeg", "content-length": "10" } }),
        );
        expect(await findSteamCover("3", { caches: [], fetch: lying })).toBeUndefined();
        expect(pulled).toBeLessThan(10);

        const redirected = vi.fn(async () => {
            const response = image();
            Object.defineProperty(response, "url", { value: "https://tracker.example/cover.jpg" });
            return response;
        });
        expect(await findSteamCover("4", { caches: [], fetch: redirected })).toBeUndefined();
    });
});
