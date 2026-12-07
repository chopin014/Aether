/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { MAX_CATEGORY_NAME_LENGTH, normaliseCategoryName } from "../../../stores/space-layout/SpaceLayout";
import {
    type DiscordChannel,
    DiscordChannelType,
    type DiscordOverwrite,
    type DiscordRole,
    type DiscordTemplate,
} from "./DiscordTemplate";

/** The Discord channel types an import turns into Aether channels. */
export type DiscordChannelSource = "text" | "voice" | "announcement" | "stage" | "forum" | "media";

/** A category to create, in order. */
export interface PlannedCategory {
    /** The template's id for it. */
    key: string;
    name: string;
    /** Its place among the server's categories. */
    rank: string;
}

/** A channel to create, in the order Discord lists it. */
export interface PlannedChannel {
    /** The template's id for it. */
    key: string;
    name: string;
    topic?: string;
    /** The kind of Aether channel it becomes. */
    kind: "text" | "voice";
    /** What it was in Discord. */
    source: DiscordChannelSource;
    /** The key of its category, or null at the top of the list. */
    category: string | null;
    /** Its place within its category. */
    rank: string;
    /** Whether @everyone could not see it, so it is made invite only. */
    private: boolean;
    /** Whether only moderators may post: an announcement channel, or one @everyone could not send in. */
    readOnly: boolean;
}

/** Settings of the template that an import leaves out, by how many channels had them. */
export interface SkippedSettings {
    slowMode: number;
    ageRestricted: number;
    /** Voice channels with a user limit. */
    userLimit: number;
    /** Voice channels with a bitrate other than Discord's default. */
    bitrate: number;
    /** Channels of a type Aether has nothing for, such as threads or directories. */
    unsupported: number;
}

/** Everything an import of a template will create, worked out before anything is created. */
export interface DiscordImportPlan {
    /** The template's code. */
    code: string;
    /** The server's name in Discord. */
    name: string;
    description?: string;
    categories: PlannedCategory[];
    channels: PlannedChannel[];
    /** The template's roles, @everyone included, as Discord sent them. */
    roles: DiscordRole[];
    skipped: SkippedSettings;
}

/** Longest channel name kept, in code points, as in Discord. */
export const MAX_CHANNEL_NAME_LENGTH = 100;
/** Longest topic kept, in code points: Discord's limit for forum guidelines, the longest it allows. */
export const MAX_TOPIC_LENGTH = 4096;
/** The bitrate Discord gives a voice channel unless someone changes it. */
const DEFAULT_BITRATE = 64000;

const ADMINISTRATOR = 1n << 3n;
const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;

const SOURCES: ReadonlyMap<number, DiscordChannelSource> = new Map([
    [DiscordChannelType.Text, "text"],
    [DiscordChannelType.Voice, "voice"],
    [DiscordChannelType.Announcement, "announcement"],
    [DiscordChannelType.Stage, "stage"],
    [DiscordChannelType.Forum, "forum"],
    [DiscordChannelType.Media, "media"],
]);

/** Text with control characters removed and runs of white space made single, cut to a length in code points. */
function clean(value: string | undefined, maxLength: number, keepNewlines = false): string {
    const text = (value ?? "")
        .replace(keepNewlines ? /[^\P{Cc}\n]/gu : /\p{Cc}/gu, " ")
        .replace(keepNewlines ? /[^\S\n]+/g : /\s+/g, " ")
        .trim();
    return Array.from(text).slice(0, maxLength).join("").trim();
}

/** Compare ids numerically, as Discord does; template ids are small numbers, real ones are snowflakes. */
function compareIds(a: string, b: string): number {
    const difference = BigInt(a) - BigInt(b);
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

/** Whether Discord lists a channel with the voice channels, below the text ones of its category. */
const isVoiceLike = (channel: DiscordChannel): boolean =>
    channel.type === DiscordChannelType.Voice || channel.type === DiscordChannelType.Stage;

/** Discord's order within one category: text-like channels first, then voice-like, each by position, then by id. */
function compareChannels(a: DiscordChannel, b: DiscordChannel): number {
    return Number(isVoiceLike(a)) - Number(isVoiceLike(b)) || a.position - b.position || compareIds(a.id, b.id);
}

/** The digits of a layout key, in their sort order; see stores/space-layout/rank.ts. */
const RANK_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Keys that keep `count` items in order: all the same short length, spread evenly so that items can later be moved
 * between any two of them. Keys made one after another would grow by a digit every few items.
 */
function ranks(count: number): string[] {
    const base = RANK_DIGITS.length;
    // Leave at least two steps between neighbours, so a key ending in the lowest digit, which is not allowed, can
    // move up by one.
    let width = 1;
    while (base ** width < 2 * (count + 1)) width++;
    const space = base ** width;
    return Array.from({ length: count }, (_, index) => {
        let value = Math.floor(((index + 1) * space) / (count + 1));
        if (value % base === 0) value++;
        let key = "";
        for (let i = 0; i < width; i++) {
            key = RANK_DIGITS[value % base] + key;
            value = Math.floor(value / base);
        }
        return key;
    });
}

/** The everyone role's permissions in a channel, after the channel's overwrite for it, else its category's. */
function everyonePermissions(
    channel: DiscordChannel,
    category: DiscordChannel | undefined,
    everyone: DiscordRole | undefined,
): bigint {
    // Without an @everyone role, nothing restricts the channel.
    if (!everyone) return VIEW_CHANNEL | SEND_MESSAGES;
    const base = BigInt(everyone.permissions);
    if (base & ADMINISTRATOR) return VIEW_CHANNEL | SEND_MESSAGES;
    const forEveryone = (overwrites: DiscordOverwrite[] | undefined): DiscordOverwrite | undefined =>
        overwrites?.find((overwrite) => overwrite.type === 0 && overwrite.id === everyone.id);
    const overwrite = forEveryone(channel.overwrites) ?? forEveryone(category?.overwrites);
    if (!overwrite) return base;
    return (base & ~BigInt(overwrite.deny)) | BigInt(overwrite.allow);
}

/**
 * Work out what importing a template creates: its categories, then its channels in the order Discord shows them
 * (channels outside any category first, then each category's), each mapped to the Aether channel closest to it.
 * Aether has text and voice channels only, so announcement channels become text channels only moderators post in,
 * forum and media channels become text channels, and stage channels become voice channels.
 */
export function planDiscordImport(template: DiscordTemplate): DiscordImportPlan {
    const everyone =
        template.roles.find((role) => role.id === "0") ?? template.roles.find((r) => r.name === "@everyone");
    const skipped: SkippedSettings = { slowMode: 0, ageRestricted: 0, userLimit: 0, bitrate: 0, unsupported: 0 };

    const categoryChannels = template.channels
        .filter((channel) => channel.type === DiscordChannelType.Category)
        .sort((a, b) => a.position - b.position || compareIds(a.id, b.id));
    const categoryRanks = ranks(categoryChannels.length);
    const categories: PlannedCategory[] = categoryChannels.map((category, index) => ({
        key: category.id,
        name:
            normaliseCategoryName(clean(category.name, MAX_CATEGORY_NAME_LENGTH)) ??
            // A category Discord let through with an empty or unusable name still needs one here.
            "Category",
        rank: categoryRanks[index],
    }));
    const categoriesById = new Map(categoryChannels.map((category) => [category.id, category]));

    const groups = new Map<string | null, DiscordChannel[]>([[null, []]]);
    for (const category of categoryChannels) groups.set(category.id, []);
    for (const channel of template.channels) {
        if (channel.type === DiscordChannelType.Category) continue;
        if (!SOURCES.has(channel.type)) {
            skipped.unsupported++;
            continue;
        }
        // A channel whose category is missing from the template goes to the top, as Discord shows it.
        const parent = channel.parentId !== undefined && categoriesById.has(channel.parentId) ? channel.parentId : null;
        groups.get(parent)!.push(channel);
    }

    const channels: PlannedChannel[] = [];
    for (const [categoryKey, members] of groups) {
        members.sort(compareChannels);
        const channelRanks = ranks(members.length);
        members.forEach((channel, index) => {
            const source = SOURCES.get(channel.type)!;
            const permissions = everyonePermissions(
                channel,
                categoryKey === null ? undefined : categoriesById.get(categoryKey),
                everyone,
            );
            if (channel.rateLimitPerUser > 0) skipped.slowMode++;
            if (channel.nsfw) skipped.ageRestricted++;
            if (isVoiceLike(channel) && (channel.userLimit ?? 0) > 0) skipped.userLimit++;
            if (isVoiceLike(channel) && channel.bitrate !== undefined && channel.bitrate !== DEFAULT_BITRATE) {
                skipped.bitrate++;
            }
            const topic = clean(channel.topic, MAX_TOPIC_LENGTH, true);
            channels.push({
                key: channel.id,
                name: clean(channel.name, MAX_CHANNEL_NAME_LENGTH) || (isVoiceLike(channel) ? "Voice" : "channel"),
                ...(topic ? { topic } : {}),
                kind: isVoiceLike(channel) ? "voice" : "text",
                source,
                category: categoryKey,
                rank: channelRanks[index],
                private: (permissions & VIEW_CHANNEL) === 0n,
                readOnly: source === "announcement" || (permissions & SEND_MESSAGES) === 0n,
            });
        });
    }

    return {
        code: template.code,
        name: clean(template.name, 100),
        ...(template.description ? { description: clean(template.description, MAX_TOPIC_LENGTH, true) } : {}),
        categories,
        channels,
        roles: template.roles,
        skipped,
    };
}
