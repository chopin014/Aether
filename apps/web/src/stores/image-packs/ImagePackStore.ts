/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * Which emoji and sticker packs a room can use.
 *
 * In order: the user's own pack, the packs the user enabled everywhere, the room's own packs, then the packs of every
 * server (Space) the room is in, nearest first. So a server's emoji work in all its channels, and packs a user
 * enabled work in every room, as Discord's emoji do with Nitro, but free.
 */

import { type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import type SpaceStore from "../spaces/SpaceStore";
import {
    ENABLED_PACKS_EVENT_TYPE,
    type ImagePack,
    type PackImage,
    type PackUsage,
    readEnabledPacks,
    readPack,
    ROOM_PACK_EVENT_TYPE,
    UNSTABLE_ENABLED_PACKS_EVENT_TYPE,
    UNSTABLE_ROOM_PACK_EVENT_TYPE,
    USER_PACK_EVENT_TYPE,
} from "./imagePackEvents";

/** One usable image, with the pack it comes from. */
export interface PackImageEntry {
    image: PackImage;
    pack: ImagePack;
}

/** How long a pack fetched from a room the user is not in is kept before it is fetched again. */
const REMOTE_PACK_TTL_MS = 10 * 60 * 1000;

/** The most servers whose packs one room uses: servers inside servers are followed, but not without end. */
const MAX_SPACES = 32;

// Reading a pack is cheap, but autocomplete asks on every key press, so each event is read once.
const parsedEvents = new WeakMap<MatrixEvent, ImagePack | null>();

function packFromEvent(event: MatrixEvent, id: string, roomId?: string, stateKey?: string): ImagePack | undefined {
    const cached = parsedEvents.get(event);
    if (cached !== undefined) return cached ?? undefined;
    const pack = readPack(event.getContent(), id, roomId, stateKey);
    parsedEvents.set(event, pack ?? null);
    return pack;
}

function packId(roomId: string, stateKey: string): string {
    return `${roomId}|${stateKey}`;
}

/**
 * The pack events of a room by state key. Where the stable and the older event share a state key, the newer one wins:
 * another app may have edited only one of them.
 */
function packEventsOf(room: Room): Map<string, MatrixEvent> {
    const byKey = new Map<string, MatrixEvent>();
    for (const type of [ROOM_PACK_EVENT_TYPE, UNSTABLE_ROOM_PACK_EVENT_TYPE]) {
        for (const event of room.currentState.getStateEvents(type)) {
            const stateKey = event.getStateKey() ?? "";
            const other = byKey.get(stateKey);
            if (!other || event.getTs() > other.getTs()) byKey.set(stateKey, event);
        }
    }
    return byKey;
}

/** The packs kept in a room's state, in state-key order so every device lists them alike. */
function roomPacks(room: Room): ImagePack[] {
    const events = packEventsOf(room);
    const packs: ImagePack[] = [];
    for (const stateKey of [...events.keys()].sort()) {
        const pack = packFromEvent(events.get(stateKey)!, packId(room.roomId, stateKey), room.roomId, stateKey);
        if (pack) packs.push(pack);
    }
    return packs;
}

/** Packs fetched from rooms the user enabled a pack from but is not in. */
class RemotePackCache {
    private readonly entries = new Map<string, { pack?: ImagePack; fetchedAt: number }>();
    private readonly pending = new Set<string>();

    public constructor(private readonly onFetched: () => void) {}

    /** The pack if it was fetched, starting a fetch when it is missing or old. */
    public get(client: MatrixClient, roomId: string, stateKey: string): ImagePack | undefined {
        const id = packId(roomId, stateKey);
        const entry = this.entries.get(id);
        if (!entry || Date.now() - entry.fetchedAt > REMOTE_PACK_TTL_MS) void this.fetch(client, roomId, stateKey);
        return entry?.pack;
    }

    private async fetch(client: MatrixClient, roomId: string, stateKey: string): Promise<void> {
        const id = packId(roomId, stateKey);
        if (this.pending.has(id)) return;
        this.pending.add(id);
        let pack: ImagePack | undefined;
        for (const type of [ROOM_PACK_EVENT_TYPE, UNSTABLE_ROOM_PACK_EVENT_TYPE]) {
            try {
                const content = await client.getStateEvent(roomId, type, stateKey);
                pack = readPack(content, id, roomId, stateKey);
                if (pack) break;
            } catch {
                // Not there under this name, or the room can't be read: try the other name.
            }
        }
        this.pending.delete(id);
        this.entries.set(id, { pack, fetchedAt: Date.now() });
        if (pack) this.onFetched();
    }
}

/** Where the store reads from, so tests can give their own. */
export interface ImagePackSources {
    client: MatrixClient;
    /** The servers a room is in, nearest first, including servers those servers are in. */
    parentSpaceIds(roomId: string): string[];
}

/**
 * The signed-in user's servers, set when the client starts. Importing the app's stores here instead would change the
 * order modules load in for everything that imports the emoji picker, and break classes that extend each other.
 */
let spaceStoreSource: (() => SpaceStore) | undefined;

/** Tells the store where the signed-in user's servers come from, or that there are none when signed out. */
export function setImagePackSpaceStore(source: (() => SpaceStore) | undefined): void {
    spaceStoreSource = source;
}

/** The servers a room is in, from the user's joined servers: direct parents first, then their parents. */
function spaceParentsFromSpaceStore(roomId: string): string[] {
    const spaceStore = spaceStoreSource?.();
    if (!spaceStore) return [];
    const direct = [...spaceStore.getKnownParents(roomId)];
    const all = spaceStore.getKnownParents(roomId, true);
    return [...direct, ...[...all].filter((id) => !direct.includes(id))];
}

/**
 * Finds the emoji and sticker packs a room can use.
 */
export class ImagePackStore {
    private static internalInstance?: ImagePackStore;

    /** The store for the signed-in user. */
    public static get instance(): ImagePackStore {
        if (!ImagePackStore.internalInstance) {
            ImagePackStore.internalInstance = new ImagePackStore(() => ({
                client: MatrixClientPeg.safeGet(),
                parentSpaceIds: spaceParentsFromSpaceStore,
            }));
        }
        return ImagePackStore.internalInstance;
    }

    private readonly remote: RemotePackCache;
    private readonly listeners = new Set<() => void>();

    public constructor(private readonly sources: () => ImagePackSources) {
        this.remote = new RemotePackCache(() => this.listeners.forEach((listener) => listener()));
    }

    /** Be told when a pack fetched from another room arrives. Returns a function that stops it. */
    public onRemotePackFetched(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * Every pack usable in a room, in the order the picker and autocomplete list them.
     * @param roomId - The room, or undefined for packs usable everywhere (the user's own and enabled packs).
     */
    public getPacks(roomId?: string): ImagePack[] {
        const sources = this.sources();
        const client = sources.client;
        const packs: ImagePack[] = [];
        const seen = new Set<string>();
        const add = (pack: ImagePack | undefined): void => {
            if (!pack || seen.has(pack.id)) return;
            seen.add(pack.id);
            packs.push(pack);
        };

        const userPack = client.getAccountData(USER_PACK_EVENT_TYPE);
        if (userPack) add(packFromEvent(userPack, "user"));

        const enabled = readEnabledPacks(
            client.getAccountData(ENABLED_PACKS_EVENT_TYPE)?.getContent(),
            client.getAccountData(UNSTABLE_ENABLED_PACKS_EVENT_TYPE)?.getContent(),
        );
        for (const { roomId: packRoomId, stateKey } of enabled) {
            const room = client.getRoom(packRoomId);
            if (room?.getMyMembership() === KnownMembership.Join) {
                add(roomPacks(room).find((pack) => pack.stateKey === stateKey));
            } else {
                add(this.remote.get(client, packRoomId, stateKey));
            }
        }

        if (!roomId) return packs;
        const room = client.getRoom(roomId);
        if (room) roomPacks(room).forEach(add);

        let spaces: string[] = [];
        try {
            spaces = sources.parentSpaceIds(roomId);
        } catch (error) {
            logger.warn("Could not list the servers of a room for its emoji", error);
        }
        for (const spaceId of spaces.slice(0, MAX_SPACES)) {
            const space = client.getRoom(spaceId);
            if (space) roomPacks(space).forEach(add);
        }
        return packs;
    }

    /**
     * Every image usable in a room for one use, pack by pack. An image listed twice with the same picture is kept once.
     * @param roomId - The room, or undefined for images usable everywhere.
     * @param usage - Emoji or stickers.
     */
    public getImages(roomId: string | undefined, usage: PackUsage): PackImageEntry[] {
        const entries: PackImageEntry[] = [];
        const seen = new Set<string>();
        for (const pack of this.getPacks(roomId)) {
            for (const image of pack.images) {
                if (!image.usage.has(usage)) continue;
                const key = `${image.shortcode}\u0000${image.url}`;
                if (seen.has(key)) continue;
                seen.add(key);
                entries.push({ image, pack });
            }
        }
        return entries;
    }
}
