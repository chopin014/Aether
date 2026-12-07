/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, type MatrixClient, MatrixError, Visibility } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

/**
 * Whether a server shows in its homeserver's public directory.
 * - `listed`: it is in the directory.
 * - `refused`: the homeserver does not let this user list rooms. Synapse refuses by default since 1.126, and
 *   matrix.org curates its directory by hand.
 * - `unknown`: the homeserver could not be asked.
 */
export type ServerListing = "listed" | "refused" | "unknown";

/** Longest address localpart we make from a server's name, before any suffix. */
const MAX_LOCALPART = 40;
/** Addresses tried before giving up: the plain name, then the name with random suffixes. */
const ADDRESS_ATTEMPTS = 3;

/**
 * Makes an address localpart from a server's name: lowercase letters, digits, `-` and `_`, with accents removed.
 * Returns undefined when nothing usable is left, for example for a name written only in emoji.
 */
export function serverAliasLocalpart(name: string): string | undefined {
    const localpart = name
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .trim()
        .replace(/\s+/g, "-")
        .replace(/[^a-z0-9_-]+/g, "")
        .replace(/-{2,}/g, "-")
        .replace(/^[-_]+|[-_]+$/g, "")
        .slice(0, MAX_LOCALPART)
        .replace(/[-_]+$/g, "");
    return localpart || undefined;
}

function randomSuffix(): string {
    return Math.floor(Math.random() * 36 ** 4)
        .toString(36)
        .padStart(4, "0");
}

/**
 * Gives a new server a public address such as `#my-server:example.org` and makes it the canonical one.
 *
 * Crawlers like matrixrooms.info only index rooms that have an address, and invite links read better with one. A
 * taken address is retried with a short random suffix. Returns the address, or undefined if none could be set; the
 * server works without one.
 */
export async function giveServerAddress(
    client: MatrixClient,
    roomId: string,
    name: string,
): Promise<string | undefined> {
    const domain = client.getDomain();
    if (!domain) return undefined;
    const base = serverAliasLocalpart(name) ?? "server";
    for (let attempt = 0; attempt < ADDRESS_ATTEMPTS; attempt++) {
        const alias = `#${attempt === 0 ? base : `${base}-${randomSuffix()}`}:${domain}`;
        try {
            await client.createAlias(alias, roomId);
        } catch (error) {
            // A taken address answers M_ROOM_IN_USE; anything else will not get better with another name.
            if (error instanceof MatrixError && error.errcode === "M_ROOM_IN_USE") continue;
            logger.warn("Could not give the new server an address", error);
            return undefined;
        }
        try {
            await client.sendStateEvent(roomId, EventType.RoomCanonicalAlias, { alias }, "");
        } catch (error) {
            // The address still resolves without being canonical, so keep it.
            logger.warn("Could not make the server's address canonical", error);
        }
        return alias;
    }
    return undefined;
}

/**
 * Lists a server in its homeserver's public directory and reports whether that worked.
 *
 * Creating a room as public does not prove it is listed: Synapse silently leaves it out when its publication rules
 * refuse, so this reads the visibility back and asks once more when needed.
 */
export async function publishServer(client: MatrixClient, roomId: string): Promise<ServerListing> {
    try {
        const { visibility } = await client.getRoomDirectoryVisibility(roomId);
        if (visibility === Visibility.Public) return "listed";
    } catch (error) {
        logger.warn("Could not read whether the server is listed", error);
        return "unknown";
    }
    try {
        await client.setRoomDirectoryVisibility(roomId, Visibility.Public);
        return "listed";
    } catch (error) {
        if (error instanceof MatrixError && error.httpStatus === 403) return "refused";
        logger.warn("Could not list the server in the directory", error);
        return "unknown";
    }
}
