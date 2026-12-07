/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { KnownMembership, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import SdkConfig from "../../SdkConfig";

/**
 * Ban lists (moderation policy lists, MSC2313) that Discover follows when the user has joined them. Anyone can run
 * a list and users choose which to follow, so no single operator decides what Discover hides.
 */
export const DEFAULT_BAN_LISTS = ["#community-moderation-effort-bl:neko.dev", "#matrix-org-coc-bl:matrix.org"];

const ROOM_RULE_TYPES = new Set(["m.policy.rule.room", "m.room.rule.room", "org.matrix.mjolnir.rule.room"]);
const SERVER_RULE_TYPES = new Set(["m.policy.rule.server", "m.room.rule.server", "org.matrix.mjolnir.rule.server"]);
const BAN_RECOMMENDATIONS = new Set(["m.ban", "org.matrix.mjolnir.ban"]);

/** Rooms and servers banned by the lists the user follows. */
export interface BanRules {
    rooms: RegExp[];
    servers: RegExp[];
}

/** The ban lists Discover offers, from config when set. */
export function banListAliases(): string[] {
    const configured = SdkConfig.getObject("room_directory")?.get("ban_lists");
    return Array.isArray(configured) ? configured.filter((alias) => typeof alias === "string") : DEFAULT_BAN_LISTS;
}

/** Turns a policy glob, where `*` is any run of characters and `?` one character, into a whole-string pattern. */
export function globToRegExp(glob: string): RegExp {
    const source = glob
        .split("")
        .map((char) => (char === "*" ? ".*" : char === "?" ? "." : char.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
        .join("");
    return new RegExp(`^${source}$`, "i");
}

/** Reads the ban rules out of a policy list's state events. Rules with other recommendations are ignored. */
export function banRulesFromState(events: Array<{ type: string; content?: Record<string, unknown> }>): BanRules {
    const rules: BanRules = { rooms: [], servers: [] };
    for (const { type, content } of events) {
        const entity = content?.entity;
        const recommendation = content?.recommendation;
        if (typeof entity !== "string" || !entity || typeof recommendation !== "string") continue;
        if (!BAN_RECOMMENDATIONS.has(recommendation)) continue;
        if (ROOM_RULE_TYPES.has(type)) rules.rooms.push(globToRegExp(entity));
        else if (SERVER_RULE_TYPES.has(type)) rules.servers.push(globToRegExp(entity));
    }
    return rules;
}

/** The server part of a room ID or alias, or undefined for room IDs without one (room version 12). */
function serverOf(id: string | undefined): string | undefined {
    const index = id?.indexOf(":") ?? -1;
    return index >= 0 ? id!.slice(index + 1) : undefined;
}

/** Whether the followed lists ban this room, its address or the server either lives on. */
export function isBanned(rules: BanRules, row: { room_id: string; canonical_alias?: string }): boolean {
    const ids = [row.room_id, row.canonical_alias].filter((id): id is string => !!id);
    if (rules.rooms.some((rule) => ids.some((id) => rule.test(id)))) return true;
    const servers = ids.map(serverOf).filter((server): server is string => !!server);
    return rules.servers.some((rule) => servers.some((server) => rule.test(server)));
}

/** One offered ban list and whether Discover is using it. */
export interface BanListState {
    alias: string;
    roomId?: string;
    /** The user has joined it, so its rules apply. */
    inUse: boolean;
}

/**
 * Loads the rules of every offered list the user has joined. A list's state can only be read by its members, so
 * lists the user has not joined are reported but not used.
 */
export async function loadBanLists(client: MatrixClient): Promise<{ lists: BanListState[]; rules: BanRules }> {
    const rules: BanRules = { rooms: [], servers: [] };
    const lists = await Promise.all(
        banListAliases().map(async (alias): Promise<BanListState> => {
            let roomId: string;
            try {
                roomId = (await client.getRoomIdForAlias(alias)).room_id;
            } catch (error) {
                logger.warn(`Could not find the ban list ${alias}`, error);
                return { alias, inUse: false };
            }
            if (client.getRoom(roomId)?.getMyMembership() !== KnownMembership.Join)
                return { alias, roomId, inUse: false };
            try {
                const listRules = banRulesFromState(await client.roomState(roomId));
                rules.rooms.push(...listRules.rooms);
                rules.servers.push(...listRules.servers);
                return { alias, roomId, inUse: true };
            } catch (error) {
                logger.warn(`Could not read the ban list ${alias}`, error);
                return { alias, roomId, inUse: false };
            }
        }),
    );
    return { lists, rules };
}
