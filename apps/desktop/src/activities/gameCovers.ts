/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Steam's store images, the same host its store pages load them from. */
const STEAM_IMAGES = "https://shared.steamstatic.com/store_item_assets/";
/** Steam's public store API, which knows where newer games keep their art. */
const STEAM_ITEMS_API = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";
/** Covers larger than this are not cover art. */
const MAX_COVER_BYTES = 4 * 1024 * 1024;
/** A store API answer for one game is a few kilobytes. */
const MAX_ITEMS_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

/** The portrait cover in a Steam library cache folder: the one Steam's own library shows. */
export function pickSteamCover(files: string[]): string | undefined {
    return (
        files.find((f) => f === "library_600x900.jpg") ??
        files.find((f) => f === "library_600x900_2x.jpg") ??
        files.find((f) => /^library_capsule(_2x)?\.jpg$/.test(f))
    );
}

/** Where Steam keeps the portrait cover of an older game, without asking its API. */
export function steamCoverUrl(appId: string): string {
    return `${STEAM_IMAGES}steam/apps/${appId}/library_600x900.jpg`;
}

/** The address of a game's portrait cover from a GetItems answer, if it lists one. */
export function coverFromItems(response: unknown): string | undefined {
    const item = (response as { response?: { store_items?: unknown[] } })?.response?.store_items?.[0] as
        | { assets?: { asset_url_format?: unknown; library_capsule?: unknown } }
        | undefined;
    const format = item?.assets?.asset_url_format;
    const capsule = item?.assets?.library_capsule;
    if (typeof format !== "string" || typeof capsule !== "string") return undefined;
    if (!/^steam\/apps\/\d+\/\$\{FILENAME\}(\?t=\d+)?$/.test(format) || !/^[\w./-]+\.jpg$/.test(capsule)) {
        return undefined;
    }
    return STEAM_IMAGES + format.replace("${FILENAME}", capsule);
}

type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** Whether a response came from Steam, also after redirects (an empty address means it was not redirected). */
function fromSteam(response: Response): boolean {
    if (!response.url) return true;
    try {
        const { protocol, hostname } = new URL(response.url);
        return protocol === "https:" && (hostname.endsWith(".steamstatic.com") || hostname === "api.steampowered.com");
    } catch {
        return false;
    }
}

/** The body, read only up to `max` bytes: a larger one is dropped without being read to the end. */
async function readCapped(response: Response, max: number): Promise<Buffer | undefined> {
    if (Number(response.headers.get("content-length") ?? 0) > max) return undefined;
    const reader = response.body?.getReader();
    if (!reader) return undefined;
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > max) return undefined;
            chunks.push(value);
        }
    } finally {
        // Stops the download when it was too large; harmless once it ended.
        void reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(chunks);
}

async function download(fetch: Fetch, url: string): Promise<Buffer | undefined> {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }).catch(() => undefined);
    if (!response?.ok || !fromSteam(response) || !response.headers.get("content-type")?.startsWith("image/")) {
        return undefined;
    }
    const body = await readCapped(response, MAX_COVER_BYTES).catch(() => undefined);
    return body?.length ? body : undefined;
}

/**
 * A game's portrait cover as image bytes: from Steam's local library cache when the game is in it, else from Steam's
 * store images (asking its store API for the address when the usual one is missing). Only the person picking the game
 * contacts Steam; the cover is then stored on their homeserver, so people viewing their profile never do.
 */
export async function findSteamCover(
    appId: string,
    { caches, fetch }: { caches: string[]; fetch: Fetch },
): Promise<Buffer | undefined> {
    if (!/^\d{1,10}$/.test(appId)) return undefined;
    for (const cache of caches) {
        const dir = path.join(cache, appId);
        const file = pickSteamCover(await readdir(dir).catch(() => []));
        if (file) {
            const bytes = await readFile(path.join(dir, file)).catch(() => undefined);
            if (bytes?.length) return bytes;
        }
    }
    const direct = await download(fetch, steamCoverUrl(appId));
    if (direct) return direct;
    const input = JSON.stringify({
        ids: [{ appid: Number(appId) }],
        context: { language: "english", country_code: "US" },
        data_request: { include_assets: true },
    });
    const items = await fetch(`${STEAM_ITEMS_API}?input_json=${encodeURIComponent(input)}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
        .then(async (response) => {
            if (!response.ok || !fromSteam(response)) return undefined;
            const body = await readCapped(response, MAX_ITEMS_BYTES);
            return body ? (JSON.parse(body.toString("utf8")) as unknown) : undefined;
        })
        .catch(() => undefined);
    const url = coverFromItems(items);
    return url ? download(fetch, url) : undefined;
}
