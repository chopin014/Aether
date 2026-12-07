/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { FALLBACK_ICE_SERVER } from "matrix-js-sdk/src/webrtc/call";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import SettingsStore from "../settings/SettingsStore";

const logger = rootLogger.getChild("DirectShare");

/** How long the homeserver's answer is kept. */
const CACHE_MS = 60 * 60 * 1000;

let cached: { client: MatrixClient; at: number; servers: RTCIceServer[] } | undefined;

/**
 * Turns a TURN server's address into the STUN address of the same server. Every TURN server also answers STUN, which
 * is all a direct connection needs to find its way through a home router. Files are never relayed through the TURN
 * server: homeservers offer it for calls, and a file transfer could use much more of it than a call does.
 */
export function stunUrlOf(url: string): string | null {
    const match = /^turns?:([^?]+)/.exec(url);
    if (!match) return url.startsWith("stun:") || url.startsWith("stuns:") ? url : null;
    return `stun:${match[1]}`;
}

/**
 * The STUN servers direct connections use to find their public address: the homeserver's, or Matrix.org's fallback
 * unless the user turned that off for calls.
 */
export async function iceServersFor(client: MatrixClient): Promise<RTCIceServer[]> {
    if (cached?.client === client && Date.now() - cached.at < CACHE_MS) return cached.servers;
    let urls = client.getTurnServers().flatMap((server) => server.urls);
    if (urls.length === 0) {
        try {
            urls = (await client.turnServer()).uris ?? [];
        } catch (error) {
            logger.info("The homeserver offers no TURN server", error);
        }
    }
    const stun = [...new Set(urls.map(stunUrlOf).filter((url): url is string => url !== null))];
    if (stun.length === 0 && SettingsStore.getValue("fallbackICEServerAllowed") !== false) {
        stun.push(FALLBACK_ICE_SERVER);
    }
    const servers = stun.length > 0 ? [{ urls: stun }] : [];
    cached = { client, at: Date.now(), servers };
    return servers;
}
