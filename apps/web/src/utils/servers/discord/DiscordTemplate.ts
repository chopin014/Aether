/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * A Discord server template as Discord's public API serves it (`GET /guilds/templates/{code}`), reduced to what an
 * import reads. Its ids are small placeholder numbers, not real Discord ids; role 0 is @everyone. Templates carry no
 * icon, banner, emoji, stickers, members, messages, onboarding, welcome screen or events.
 */

/** Discord's channel types an import knows about. */
export enum DiscordChannelType {
    Text = 0,
    Voice = 2,
    Category = 4,
    Announcement = 5,
    Stage = 13,
    Forum = 15,
    Media = 16,
}

/** A permission overwrite on a channel. */
export interface DiscordOverwrite {
    id: string;
    /** 0 for a role, 1 for a member. */
    type: number;
    /** Permission bits as a decimal string. */
    allow: string;
    deny: string;
}

/** A channel or category of the template. */
export interface DiscordChannel {
    id: string;
    type: number;
    name: string;
    position: number;
    topic?: string;
    parentId?: string;
    overwrites: DiscordOverwrite[];
    nsfw: boolean;
    /** Slow mode, in seconds between messages. */
    rateLimitPerUser: number;
    bitrate?: number;
    userLimit?: number;
}

/** A role of the template, with the fields an import reads, plus the role exactly as Discord sent it. */
export interface DiscordRole {
    id: string;
    name: string;
    /** Permission bits as a decimal string. */
    permissions: string;
    /** The role as Discord sent it, kept for when Aether has roles of its own. */
    raw: Record<string, unknown>;
}

/** A server template. */
export interface DiscordTemplate {
    code: string;
    name: string;
    description?: string;
    channels: DiscordChannel[];
    roles: DiscordRole[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** An id, which Discord gives as a number in templates and as a string elsewhere. */
function readId(value: unknown): string | undefined {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
    if (typeof value === "string" && /^\d{1,20}$/.test(value)) return value;
    return undefined;
}

/** A permission bitfield: a decimal string, or a number from older API versions. */
function readBits(value: unknown): string {
    if (typeof value === "string" && /^\d{1,20}$/.test(value)) return value;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
    return "0";
}

const readString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const readNumber = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;

function readOverwrite(value: unknown): DiscordOverwrite | undefined {
    if (!isObject(value)) return undefined;
    const id = readId(value.id);
    const type = readNumber(value.type);
    if (id === undefined || type === undefined) return undefined;
    return { id, type, allow: readBits(value.allow), deny: readBits(value.deny) };
}

function readChannel(value: unknown): DiscordChannel | undefined {
    if (!isObject(value)) return undefined;
    const id = readId(value.id);
    const type = readNumber(value.type);
    if (id === undefined || type === undefined) return undefined;
    const overwrites = Array.isArray(value.permission_overwrites) ? value.permission_overwrites : [];
    return {
        id,
        type,
        name: readString(value.name) ?? "",
        position: readNumber(value.position) ?? 0,
        topic: readString(value.topic),
        parentId: readId(value.parent_id),
        overwrites: overwrites.map(readOverwrite).filter((overwrite) => overwrite !== undefined),
        nsfw: value.nsfw === true,
        rateLimitPerUser: readNumber(value.rate_limit_per_user) ?? 0,
        bitrate: readNumber(value.bitrate),
        userLimit: readNumber(value.user_limit),
    };
}

function readRole(value: unknown): DiscordRole | undefined {
    if (!isObject(value)) return undefined;
    const id = readId(value.id);
    if (id === undefined) return undefined;
    return { id, name: readString(value.name) ?? "", permissions: readBits(value.permissions), raw: value };
}

/**
 * Read a template from Discord's answer, dropping channels and roles it cannot make sense of.
 * @returns the template, or undefined when the answer is not a template at all.
 */
export function readDiscordTemplate(body: unknown): DiscordTemplate | undefined {
    if (!isObject(body) || !isObject(body.serialized_source_guild)) return undefined;
    const guild = body.serialized_source_guild;
    const channels = Array.isArray(guild.channels) ? guild.channels : [];
    const roles = Array.isArray(guild.roles) ? guild.roles : [];
    return {
        code: readString(body.code) ?? "",
        name: readString(guild.name) || readString(body.name) || "",
        description: readString(guild.description) || readString(body.description) || undefined,
        channels: channels.map(readChannel).filter((channel) => channel !== undefined),
        roles: roles.map(readRole).filter((role) => role !== undefined),
    };
}
