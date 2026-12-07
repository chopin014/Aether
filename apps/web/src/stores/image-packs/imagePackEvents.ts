/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * The events that carry custom emoji and sticker packs, and how they are read.
 *
 * Packs are in the Matrix spec since v1.19 (`m.room.image_pack`), but every other Matrix app still writes the older
 * `im.ponies.*` names, with the same content. Aether reads both, so the packs people already made in Cinny,
 * FluffyChat or Nheko show up. Everything is read defensively: these events come from any app.
 */

/** A pack kept in a room's state, keyed by any state key. */
export const ROOM_PACK_EVENT_TYPE = "m.room.image_pack";
/** The older name of {@link ROOM_PACK_EVENT_TYPE} that other Matrix apps still write. */
export const UNSTABLE_ROOM_PACK_EVENT_TYPE = "im.ponies.room_emotes";

/** Global account data listing room packs the user uses in every room. */
export const ENABLED_PACKS_EVENT_TYPE = "m.image_pack.rooms";
/** The older name of {@link ENABLED_PACKS_EVENT_TYPE}. */
export const UNSTABLE_ENABLED_PACKS_EVENT_TYPE = "im.ponies.emote_rooms";

/** Global account data holding the user's own pack. The spec has no stable name for it yet. */
export const USER_PACK_EVENT_TYPE = "im.ponies.user_emotes";

/** What an image in a pack is for. */
export type PackUsage = "emoticon" | "sticker";

const ALL_USAGES: readonly PackUsage[] = ["emoticon", "sticker"];

/** The longest shortcode the spec allows. */
const SHORTCODE_MAX_LENGTH = 100;

/**
 * A shortcode Aether reads. The spec allows only letters, digits, `-` and `_`, but older packs made elsewhere use
 * other characters, so anything without spaces or colons is read.
 */
const READABLE_SHORTCODE = /^[^\s:]+$/u;

/** Details of a pack image, as far as they are known. */
export interface PackImageInfo {
    w?: number;
    h?: number;
    mimetype?: string;
    size?: number;
    /** Whether the image moves: lets apps show a still frame without fetching the image first. */
    isAnimated?: boolean;
}

/** One emoji or sticker of a pack. */
export interface PackImage {
    shortcode: string;
    /** Where the image is: always an `mxc://` URL. */
    url: string;
    /** A description of the image, for screen readers and apps that can't show it. */
    body?: string;
    usage: ReadonlySet<PackUsage>;
    info?: PackImageInfo;
}

/** A pack of emoji and stickers, read from a room's state or from account data. */
export interface ImagePack {
    /** Unique among the packs of one room: the room ID and state key, or "user" for the user's own pack. */
    id: string;
    /** The room holding the pack, absent for the user's own pack. */
    roomId?: string;
    stateKey?: string;
    displayName?: string;
    avatarUrl?: string;
    attribution?: string;
    /** The images, in the order the pack lists them. */
    images: PackImage[];
}

function isMxc(value: unknown): value is string {
    return typeof value === "string" && value.startsWith("mxc://") && value.length > "mxc://".length;
}

function readUsage(value: unknown): PackUsage[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const usage = value.filter((u): u is PackUsage => u === "emoticon" || u === "sticker");
    // An empty or unknown list means the pack didn't say, so both uses apply, as the spec says.
    return usage.length ? usage : undefined;
}

function readNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readInfo(value: unknown): PackImageInfo | undefined {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    const info: PackImageInfo = {};
    const w = readNumber(raw.w);
    const h = readNumber(raw.h);
    const size = readNumber(raw.size);
    if (w !== undefined) info.w = w;
    if (h !== undefined) info.h = h;
    if (size !== undefined) info.size = size;
    if (typeof raw.mimetype === "string") info.mimetype = raw.mimetype;
    // The stable flag first, then its unstable name (MSC4230).
    const animated = raw["is_animated"] ?? raw["org.matrix.msc4230.is_animated"];
    if (typeof animated === "boolean") info.isAnimated = animated;
    return Object.keys(info).length ? info : undefined;
}

/**
 * Read a pack from an event's content, or undefined when it has no usable image.
 * @param content - The content of a pack event, stable or unstable.
 * @param id - The pack's ID.
 * @param roomId - The room holding the pack, if any.
 * @param stateKey - The pack event's state key, if any.
 */
export function readPack(content: unknown, id: string, roomId?: string, stateKey?: string): ImagePack | undefined {
    if (!content || typeof content !== "object") return undefined;
    const raw = content as Record<string, unknown>;
    const meta = raw.pack && typeof raw.pack === "object" ? (raw.pack as Record<string, unknown>) : {};
    const packUsage = readUsage(meta.usage) ?? ALL_USAGES;

    const images: PackImage[] = [];
    const seen = new Set<string>();
    const rawImages = raw.images && typeof raw.images === "object" ? (raw.images as Record<string, unknown>) : {};
    for (const [shortcode, value] of Object.entries(rawImages)) {
        if (!shortcode || shortcode.length > SHORTCODE_MAX_LENGTH || !READABLE_SHORTCODE.test(shortcode)) continue;
        if (seen.has(shortcode) || !value || typeof value !== "object") continue;
        const image = value as Record<string, unknown>;
        if (!isMxc(image.url)) continue;
        seen.add(shortcode);
        images.push({
            shortcode,
            url: image.url,
            body: typeof image.body === "string" && image.body.trim() ? image.body : undefined,
            usage: new Set(readUsage(image.usage) ?? packUsage),
            info: readInfo(image.info),
        });
    }
    if (!images.length) return undefined;

    return {
        id,
        roomId,
        stateKey,
        displayName: typeof meta.display_name === "string" && meta.display_name.trim() ? meta.display_name : undefined,
        avatarUrl: isMxc(meta.avatar_url) ? meta.avatar_url : undefined,
        attribution: typeof meta.attribution === "string" && meta.attribution ? meta.attribution : undefined,
        images,
    };
}

/**
 * The packs a user enabled everywhere, as (room ID, state key) pairs, read from the stable and unstable account data.
 * @param contents - The contents of the stable and unstable account data events, either may be missing.
 */
export function readEnabledPacks(...contents: unknown[]): Array<{ roomId: string; stateKey: string }> {
    const pairs: Array<{ roomId: string; stateKey: string }> = [];
    const seen = new Set<string>();
    for (const content of contents) {
        const rooms = content && typeof content === "object" ? (content as Record<string, unknown>).rooms : undefined;
        if (!rooms || typeof rooms !== "object") continue;
        for (const [roomId, keys] of Object.entries(rooms as Record<string, unknown>)) {
            if (!roomId.startsWith("!") || !keys || typeof keys !== "object") continue;
            for (const stateKey of Object.keys(keys)) {
                const key = `${roomId}\u0000${stateKey}`;
                if (seen.has(key)) continue;
                seen.add(key);
                pairs.push({ roomId, stateKey });
            }
        }
    }
    return pairs;
}
