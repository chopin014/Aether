/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    EventType,
    HistoryVisibility,
    JoinRule,
    type MatrixClient,
    Preset,
    type Room,
    RoomType,
} from "matrix-js-sdk/src/matrix";

import createRoom from "../../../createRoom";
import { createSpace } from "../../../components/views/spaces/SpaceCreateMenu";
import {
    BUILTIN_TEXT_CATEGORY,
    BUILTIN_VOICE_CATEGORY,
    newCategoryId,
    SPACE_CATEGORY_DELETED_EVENT_TYPE,
    SPACE_CATEGORY_EVENT_TYPE,
    SPACE_CHANNEL_EVENT_TYPE,
    SPACE_LAYOUT_VERSION,
} from "../../../stores/space-layout/SpaceLayout";
import { SPACE_CHILD_JOINABLE_FIELD } from "../../../stores/spaces/joinableChild";
import { privateShouldBeEncrypted } from "../../rooms";
import { waitForRoom } from "../../room/waitForRoom";
import { type ServerAudience } from "../createServer";
import { type DiscordImportPlan } from "./discordImportPlan";
import {
    DISCORD_IMPORT_CHANNEL_FIELD,
    DISCORD_IMPORT_EVENT_TYPE,
    DISCORD_IMPORT_ROLES_STATE_KEY,
    type DiscordImportRecord,
    findImportedChannels,
    makeDiscordImportRecord,
    makeDiscordImportRolesRecord,
    readDiscordImportRecord,
    type RecordedChannel,
} from "./discordImportRecord";
import { type RetryOptions, withRateLimitRetry } from "./withRateLimitRetry";

/** How far an import has got. */
export interface DiscordImportProgress {
    /** Whether the server itself is being created, before any channel. */
    creatingServer: boolean;
    /** Channels finished so far. */
    done: number;
    total: number;
    /** The channel being created now. */
    channel?: string;
    /** When the homeserver will take requests again, while it has asked to slow down. */
    waitingUntil?: number;
    /** The new server's Space, once it exists: an import that stops after this can be continued. */
    spaceId?: string;
}

/** The server an import made. */
export interface DiscordImportResult {
    spaceId: string;
    /** The first text channel, to open once the import is done. */
    firstTextChannelId?: string;
}

/** What the person chose on the import's preview. */
export interface DiscordImportOptions {
    name: string;
    audience: ServerAudience;
}

/** The power level an announcement or read-only channel needs to post: moderators. */
const MODERATOR_LEVEL = 50;

/**
 * Create a server from a planned Discord import: the Space, holding the template's categories and the import's
 * record from the start, then each channel in order. Discord's own categories replace Aether's built-in ones.
 * @param onProgress - Told about every step, and about waits for the homeserver's rate limits.
 * @param signal - Stops the import between requests. What was created stays, and {@link continueDiscordImport}
 *     finishes it.
 * @throws when the homeserver refuses something, or the signal's reason once it aborts.
 */
export async function startDiscordImport(
    client: MatrixClient,
    plan: DiscordImportPlan,
    { name, audience }: DiscordImportOptions,
    onProgress: (progress: DiscordImportProgress) => void,
    signal?: AbortSignal,
): Promise<DiscordImportResult> {
    const isPublic = audience === "community";
    const categoryIds = new Map(plan.categories.map((category) => [category.key, newCategoryId()]));
    const record = makeDiscordImportRecord(plan, audience, categoryIds);
    const roles = makeDiscordImportRolesRecord(plan);
    const progress: DiscordImportProgress = { creatingServer: true, done: 0, total: record.channels.length };
    onProgress(progress);

    // Everything the Space holds from the start goes in its creation, which the homeserver does not rate limit the
    // way it limits separate events. A fresh list each attempt, as createRoom adds to it.
    const initialState = (): { type: string; state_key: string; content: Record<string, unknown> }[] => [
        ...plan.categories.map((category) => ({
            type: SPACE_CATEGORY_EVENT_TYPE,
            state_key: categoryIds.get(category.key)!,
            content: { v: SPACE_LAYOUT_VERSION, name: category.name, order: category.rank },
        })),
        ...[BUILTIN_TEXT_CATEGORY, BUILTIN_VOICE_CATEGORY].map((id) => ({
            type: SPACE_CATEGORY_DELETED_EVENT_TYPE,
            state_key: id,
            content: { v: SPACE_LAYOUT_VERSION },
        })),
        { type: DISCORD_IMPORT_EVENT_TYPE, state_key: "", content: { ...record } },
        { type: DISCORD_IMPORT_EVENT_TYPE, state_key: DISCORD_IMPORT_ROLES_STATE_KEY, content: { ...roles } },
    ];
    const spaceId = await withRateLimitRetry(
        () =>
            createSpace(
                client,
                name,
                isPublic,
                undefined,
                plan.description,
                undefined,
                { initial_state: initialState() },
                { andView: false },
            ),
        retryOptions(progress, onProgress, signal),
    );
    if (!spaceId) throw new Error("The server was not created");
    progress.spaceId = spaceId;
    const space = await waitForRoom(client, spaceId, (room) => room.isSpaceRoom());
    if (!space) throw new Error("The new server did not arrive from the homeserver");

    return importChannels(client, space, record, progress, onProgress, signal);
}

/**
 * Finish an import that stopped part way, from the record in the server's Space: create the channels still missing,
 * and add and place the ones created but not yet added. Safe to run on a finished import, which it leaves as it is.
 * @throws when the Space has no import record, when the homeserver refuses something, or the signal's reason.
 */
export async function continueDiscordImport(
    client: MatrixClient,
    space: Room,
    onProgress: (progress: DiscordImportProgress) => void,
    signal?: AbortSignal,
): Promise<DiscordImportResult> {
    const record = readDiscordImportRecord(space);
    if (!record) throw new Error("This server has no Discord import to continue");
    const progress: DiscordImportProgress = {
        creatingServer: false,
        done: 0,
        total: record.channels.length,
        spaceId: space.roomId,
    };
    return importChannels(client, space, record, progress, onProgress, signal);
}

function retryOptions(
    progress: DiscordImportProgress,
    onProgress: (progress: DiscordImportProgress) => void,
    signal: AbortSignal | undefined,
    retryConnectionErrors = false,
): RetryOptions {
    return {
        signal,
        retryConnectionErrors,
        onWait: (until) => {
            progress.waitingUntil = until;
            onProgress({ ...progress });
        },
    };
}

/** Where other Matrix clients list a channel in the Space: by its place in the whole import. */
const childOrder = (index: number): string => String(index).padStart(4, "0");

async function importChannels(
    client: MatrixClient,
    space: Room,
    record: DiscordImportRecord,
    progress: DiscordImportProgress,
    onProgress: (progress: DiscordImportProgress) => void,
    signal: AbortSignal | undefined,
): Promise<DiscordImportResult> {
    const existing = findImportedChannels(client.getRooms(), space.roomId);
    const categoryIds = new Map(record.categories.map((category) => [category.key, category.id]));
    const via = [client.getDomain()!];
    let firstTextChannelId: string | undefined;
    progress.creatingServer = false;

    for (const [index, channel] of record.channels.entries()) {
        signal?.throwIfAborted();
        progress.done = index;
        progress.channel = channel.name;
        onProgress({ ...progress });

        const roomId =
            existing.get(channel.key) ??
            (await withRateLimitRetry(
                () => createChannel(client, space, record, channel),
                retryOptions(progress, onProgress, signal),
            ));
        const retry = retryOptions(progress, onProgress, signal, true);

        const child = space.currentState.getStateEvents(EventType.SpaceChild, roomId)?.getContent();
        if (!Array.isArray(child?.via) || child.via.length === 0) {
            const content = {
                via,
                suggested: !channel.private,
                order: childOrder(index),
                [SPACE_CHILD_JOINABLE_FIELD]: !channel.private,
            };
            await withRateLimitRetry(
                () => client.sendStateEvent(space.roomId, EventType.SpaceChild, content, roomId),
                retry,
            );
        }
        if (!space.currentState.getStateEvents(SPACE_CHANNEL_EVENT_TYPE, roomId)) {
            // A category missing from the record puts the channel at the top, as the layout does.
            const category = channel.category === null ? null : (categoryIds.get(channel.category) ?? null);
            const content = { v: SPACE_LAYOUT_VERSION, category, order: channel.order };
            await withRateLimitRetry(
                () => client.sendStateEvent(space.roomId, SPACE_CHANNEL_EVENT_TYPE, content, roomId),
                retry,
            );
        }
        if (!firstTextChannelId && channel.kind === "text") firstTextChannelId = roomId;
    }

    progress.done = record.channels.length;
    progress.channel = undefined;
    onProgress({ ...progress });
    if (record.status !== "done") {
        // Keep whatever else the record holds, such as fields a newer client added.
        const current = space.currentState.getStateEvents(DISCORD_IMPORT_EVENT_TYPE, "")?.getContent() ?? record;
        await withRateLimitRetry(
            () => client.sendStateEvent(space.roomId, DISCORD_IMPORT_EVENT_TYPE, { ...current, status: "done" }, ""),
            retryOptions(progress, onProgress, signal, true),
        );
    }
    return { spaceId: space.roomId, firstTextChannelId };
}

/**
 * Create one channel's room the way a hand-made one of the same server is created (see createServer): public in a
 * community server, open to the server's members in a friends server, and invite only when Discord hid it from
 * everyone. Its creation event carries the import's mark, so a continued import finds it.
 */
async function createChannel(
    client: MatrixClient,
    space: Room,
    record: DiscordImportRecord,
    channel: RecordedChannel,
): Promise<string> {
    const isPublic = record.audience === "community";
    const isOpen = isPublic && !channel.private;
    const roomId = await createRoom(client, {
        parentSpace: space,
        linkToParentSpace: false,
        suggested: !channel.private,
        spinner: false,
        inlineErrors: true,
        andView: false,
        name: channel.name,
        topic: channel.topic,
        roomType: channel.kind === "voice" ? RoomType.UnstableCall : undefined,
        joinRule: channel.private ? JoinRule.Invite : isPublic ? undefined : JoinRule.Restricted,
        encryption: !isOpen && privateShouldBeEncrypted(client),
        historyVisibility: isOpen ? undefined : HistoryVisibility.Shared,
        eventsDefault: channel.read_only ? MODERATOR_LEVEL : undefined,
        createOpts: {
            preset: isOpen ? Preset.PublicChat : Preset.PrivateChat,
            creation_content: { [DISCORD_IMPORT_CHANNEL_FIELD]: { space: space.roomId, channel: channel.key } },
        },
    });
    if (!roomId) throw new Error(`The channel ${channel.key} was not created`);
    return roomId;
}
