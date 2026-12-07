/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, type Room } from "matrix-js-sdk/src/matrix";

import { isCategoryId } from "../../../stores/space-layout/SpaceLayout";
import { isValidRank } from "../../../stores/space-layout/rank";
import { type ServerAudience } from "../createServer";
import { type DiscordImportPlan, type DiscordChannelSource, type SkippedSettings } from "./discordImportPlan";

/*
 * What a server imported from a Discord template was meant to hold, kept in the server's Space so that an import cut
 * short can be finished later, from any device, and so the template's roles are there for when Aether has roles.
 * None of this is part of the Matrix specification; other clients ignore it.
 */

/**
 * The import, as Space state: the plan under state key "" ({@link DiscordImportRecord}), and the template's roles as
 * Discord sent them under {@link DISCORD_IMPORT_ROLES_STATE_KEY} ({@link DiscordImportRolesRecord}).
 */
export const DISCORD_IMPORT_EVENT_TYPE = "io.aether.import.discord" as const;
export const DISCORD_IMPORT_ROLES_STATE_KEY = "roles";
/**
 * Marks a channel's room as made by an import, in its creation event: `{ space, channel }`, the Space's room id and the
 * template's id for the channel. A continued import finds the channels it already made by it.
 */
export const DISCORD_IMPORT_CHANNEL_FIELD = "io.aether.import.discord";

/** The version of the records this client writes. */
const VERSION = 1;
/**
 * Largest record written, in bytes of its JSON. Homeservers refuse events over 64 KiB, signatures and all, so this
 * leaves room for those.
 */
export const MAX_RECORD_BYTES = 56_000;

/** A channel the import creates. */
export interface RecordedChannel {
    key: string;
    name: string;
    topic?: string;
    kind: "text" | "voice";
    /** What it was in Discord; left out when that is a plain text or voice channel, as its kind says. */
    source?: DiscordChannelSource;
    /** The template's id for its category, one of the record's categories, or null at the top of the list. */
    category: string | null;
    order: string;
    private?: boolean;
    read_only?: boolean;
}

/** A category the import created with the server. */
export interface RecordedCategory {
    /** The template's id for it. */
    key: string;
    /** Its Aether category id. */
    id: string;
    name: string;
}

/** A server's Discord import: what it creates, and whether it has finished. */
export interface DiscordImportRecord {
    v: number;
    /** The template's code. */
    code: string;
    audience: ServerAudience;
    status: "running" | "done";
    categories: RecordedCategory[];
    channels: RecordedChannel[];
    skipped: SkippedSettings;
}

/** The template's roles, as Discord sent them. */
export interface DiscordImportRolesRecord {
    v: number;
    roles: Record<string, unknown>[];
    /** Whether roles were left out to keep the record within size. */
    truncated?: boolean;
}

/** Thrown when a template has too many channels to record. */
export class DiscordImportTooLargeError extends Error {
    public constructor() {
        super("The template is too large to import");
        this.name = "DiscordImportTooLargeError";
    }
}

const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * The record of a new import.
 * @param categoryIds - The Aether category id made for each of the plan's categories, by its key.
 * @throws {@link DiscordImportTooLargeError} when even without topics the record would be too large.
 */
export function makeDiscordImportRecord(
    plan: DiscordImportPlan,
    audience: ServerAudience,
    categoryIds: ReadonlyMap<string, string>,
): DiscordImportRecord {
    const record: DiscordImportRecord = {
        v: VERSION,
        code: plan.code,
        audience,
        status: "running",
        categories: plan.categories.map((category) => ({
            key: category.key,
            id: categoryIds.get(category.key)!,
            name: category.name,
        })),
        channels: plan.channels.map((channel) => ({
            key: channel.key,
            name: channel.name,
            ...(channel.topic ? { topic: channel.topic } : {}),
            kind: channel.kind,
            ...(channel.source !== channel.kind ? { source: channel.source } : {}),
            category: channel.category,
            order: channel.rank,
            ...(channel.private ? { private: true } : {}),
            ...(channel.readOnly ? { read_only: true } : {}),
        })),
        skipped: plan.skipped,
    };
    // Topics are what makes a large template's record too large; the last ones go first. Each one removed takes
    // `,"topic":<its JSON>` with it.
    let size = byteLength(record);
    for (let i = record.channels.length - 1; i >= 0 && size > MAX_RECORD_BYTES; i--) {
        const { topic } = record.channels[i];
        if (topic === undefined) continue;
        size -= byteLength(topic) + ',"topic":'.length;
        delete record.channels[i].topic;
    }
    if (byteLength(record) > MAX_RECORD_BYTES) throw new DiscordImportTooLargeError();
    return record;
}

/** The record of the template's roles, the last ones left out if there are too many to record. */
export function makeDiscordImportRolesRecord(plan: DiscordImportPlan): DiscordImportRolesRecord {
    const record: DiscordImportRolesRecord = { v: VERSION, roles: plan.roles.map((role) => role.raw) };
    while (record.roles.length > 0 && byteLength(record) > MAX_RECORD_BYTES) {
        record.roles.pop();
        record.truncated = true;
    }
    return record;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function readChannel(value: unknown): RecordedChannel | undefined {
    if (!isObject(value)) return undefined;
    const { key, name, topic, kind, source, category, order } = value;
    if (typeof key !== "string" || typeof name !== "string" || !name) return undefined;
    if (kind !== "text" && kind !== "voice") return undefined;
    if (category !== null && typeof category !== "string") return undefined;
    if (!isValidRank(order)) return undefined;
    return {
        key,
        name,
        ...(typeof topic === "string" && topic ? { topic } : {}),
        kind,
        ...(typeof source === "string" && source !== kind ? { source: source as DiscordChannelSource } : {}),
        category,
        order,
        ...(value.private === true ? { private: true } : {}),
        ...(value.read_only === true ? { read_only: true } : {}),
    };
}

/** A Space's import record, or undefined when it has none or cannot be read. */
export function readDiscordImportRecord(space: Room): DiscordImportRecord | undefined {
    const content = space.currentState.getStateEvents(DISCORD_IMPORT_EVENT_TYPE, "")?.getContent();
    if (!isObject(content) || !Array.isArray(content.channels)) return undefined;
    if (content.audience !== "friends" && content.audience !== "community") return undefined;
    const channels = content.channels.map(readChannel);
    // A record with a channel this client cannot read is not one to carry on: it would leave that channel out.
    if (channels.some((channel) => channel === undefined)) return undefined;
    const categories = (Array.isArray(content.categories) ? content.categories : []).filter(
        (category): category is RecordedCategory =>
            isObject(category) &&
            typeof category.key === "string" &&
            isCategoryId(category.id) &&
            typeof category.name === "string",
    );
    const skipped = isObject(content.skipped) ? content.skipped : {};
    const count = (value: unknown): number => (typeof value === "number" && value >= 0 ? value : 0);
    return {
        v: typeof content.v === "number" ? content.v : VERSION,
        code: typeof content.code === "string" ? content.code : "",
        audience: content.audience,
        status: content.status === "done" ? "done" : "running",
        categories: categories.map(({ key, id, name }) => ({ key, id, name })),
        channels: channels as RecordedChannel[],
        skipped: {
            slowMode: count(skipped.slowMode),
            ageRestricted: count(skipped.ageRestricted),
            userLimit: count(skipped.userLimit),
            bitrate: count(skipped.bitrate),
            unsupported: count(skipped.unsupported),
        },
    };
}

/** Whether a Space has an import that has not finished. */
export function hasUnfinishedDiscordImport(space: Room): boolean {
    return readDiscordImportRecord(space)?.status === "running";
}

/**
 * The channels an import has already made for a Space, by the template's id for them: rooms the client knows whose
 * creation event carries the import's mark.
 */
export function findImportedChannels(rooms: Room[], spaceId: string): Map<string, string> {
    const found = new Map<string, string>();
    for (const room of rooms) {
        const mark = room.currentState.getStateEvents(EventType.RoomCreate, "")?.getContent()[
            DISCORD_IMPORT_CHANNEL_FIELD
        ];
        if (!isObject(mark) || mark.space !== spaceId || typeof mark.channel !== "string") continue;
        if (!found.has(mark.channel)) found.set(mark.channel, room.roomId);
    }
    return found;
}
