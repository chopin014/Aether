/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    ClientEvent,
    EventType,
    type MatrixClient,
    type MatrixEvent,
    type ReceivedToDeviceMessage,
    type RoomMember,
    RoomMemberEvent,
    type SendToDeviceContentMap,
} from "matrix-js-sdk/src/matrix";
import { CryptoEvent } from "matrix-js-sdk/src/crypto-api";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { directPartners } from "../../presence/AetherPresenceRecipients";
import { activitiesForViewer, recentForViewer, type ActivityPrivacy } from "../presence/ActivityPrivacy";
import { type RecentActivityEntry, type UserActivity } from "../presence/UserActivity";
import { selectActivityRecipients, type ActivityRecipient } from "./activityRecipients";
import { encryptToReachableDevices } from "../../utils/crypto/encryptToReachableDevices";
import {
    ACTIVITY_EVENT_TYPE,
    ACTIVITY_HEARTBEAT_MS,
    ACTIVITY_TTL_MS,
    ACTIVITY_WIRE_VERSION,
    parseActivityContent,
    SEND_BURST,
    SEND_WINDOW_MS,
    toWire,
    type ActivityWireContent,
} from "./activityWire";

const logger = rootLogger.getChild("ActivityTransport");

/** Wait this long after a change before sending, so a burst of changes (game start + Rich Presence) is one update. */
const DEBOUNCE_MS = 1500;
/** Devices per person an update is encrypted for. */
const MAX_DEVICES_PER_USER = 10;
/** Devices one update is encrypted for in all, so a large audience cannot flood the homeserver. */
const MAX_DEVICES_PER_UPDATE = 1000;
/** Messages per sendToDevice request. */
const SEND_CHUNK = 100;
/** How far the sender's clock may be ahead of ours; a message older than its lifetime plus this is stale. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Where received activity is kept across a reload, per signed-in account. Logging out clears local storage. */
const CACHE_KEY_PREFIX = "aether_activity_cache:";
/** Several updates often arrive in one sync, so they are saved together. */
const SAVE_DELAY_MS = 1000;

/** What the transport needs from the rest of the activity system. */
export interface ActivityTransportOptions {
    client: MatrixClient;
    getPrivacy(): ActivityPrivacy;
    /** The account's own current activities, before privacy filtering. */
    getLocal(): UserActivity[];
    /** The account's own recent activity, before privacy filtering. */
    getRecent(): RecentActivityEntry[];
    /** Someone's received activity changed. */
    onRemoteChange(userId: string): void;
    /** Encrypt only for devices their owner has signed (the "exclude insecure devices" choice). */
    onlySignedDevices?: () => boolean;
    now?: () => number;
    /** Keeps received activity across a reload; local storage unless given. */
    storage?: Pick<Storage, "getItem" | "setItem">;
}

interface RemoteState {
    activities: UserActivity[];
    recent?: RecentActivityEntry[];
    expiresAt: number;
}

/**
 * Sends the account's activity to the people allowed to see it as encrypted to-device events, and keeps what others
 * send. Each recipient only ever receives what the privacy settings allow for them, computed per person.
 */
export class ActivityTransport {
    private readonly remote = new Map<string, RemoteState>();
    /** Fingerprint of the last content each person received; removed after they got an empty update. */
    private readonly sent = new Map<string, string>();
    /** People who see our activity and signed in on another device since: they get it again, not only on a change. */
    private readonly devicesChanged = new Set<string>();
    /** People with something to see whose devices could not be reached; a device they sign in on gets it at once. */
    private readonly undelivered = new Set<string>();
    private readonly sendTimes: number[] = [];
    private debounce?: ReturnType<typeof setTimeout>;
    private saveTimer?: ReturnType<typeof setTimeout>;
    private heartbeat?: ReturnType<typeof setInterval>;
    private sending?: Promise<void>;
    private resend = false;
    private started = false;
    /**
     * Bumped on every change that can alter what someone may receive. A send prepared under an older generation does
     * not deliver anything but clears: a slow device query must not let an update out after sharing was turned off.
     */
    private generation = 0;

    public constructor(private readonly opts: ActivityTransportOptions) {}

    private get now(): number {
        return (this.opts.now ?? Date.now)();
    }

    public start(): void {
        if (this.started) return;
        this.started = true;
        this.opts.client.on(ClientEvent.ReceivedToDeviceMessage, this.onToDevice);
        this.restore();
        // Who receives activity follows DMs and Space membership, so changes there are sent soon, not at the next
        // heartbeat: someone who left a Space or a DM gets their last (empty) update at once.
        this.opts.client.on(RoomMemberEvent.Membership, this.onMembership);
        this.opts.client.on(ClientEvent.AccountData, this.onAccountData);
        // A device signed in after the last update would otherwise wait for the next heartbeat.
        this.opts.client.on(CryptoEvent.DevicesUpdated, this.onDevicesUpdated);
        this.heartbeat = setInterval(() => void this.send(true), ACTIVITY_HEARTBEAT_MS);
        this.update();
    }

    /** Stop listening; people who could see an activity get one last empty update so it disappears at once. */
    public async stop(): Promise<void> {
        if (!this.started) return;
        this.started = false;
        this.generation++;
        this.opts.client.off(ClientEvent.ReceivedToDeviceMessage, this.onToDevice);
        this.opts.client.off(RoomMemberEvent.Membership, this.onMembership);
        this.opts.client.off(ClientEvent.AccountData, this.onAccountData);
        this.opts.client.off(CryptoEvent.DevicesUpdated, this.onDevicesUpdated);
        this.devicesChanged.clear();
        this.undelivered.clear();
        clearInterval(this.heartbeat);
        clearTimeout(this.debounce);
        // A reload stops the transport too, and should not lose what friends sent.
        if (this.saveTimer !== undefined) this.save();
        await this.sending;
        await this.deliver(
            new Map([...this.sent.keys()].map((userId) => [userId, this.content([], undefined)])),
            this.generation,
        ).catch((e) => logger.warn("Could not clear activity", e));
        this.sent.clear();
    }

    /** Local activity, privacy or the set of recipients changed; send soon. */
    public update(): void {
        this.generation++;
        this.schedule();
    }

    private schedule(): void {
        if (!this.started) return;
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => void this.send(false), DEBOUNCE_MS);
    }

    /** Someone's live activities, without expired ones. */
    public getActivities(userId: string): UserActivity[] {
        const state = this.remote.get(userId);
        if (!state || state.expiresAt <= this.now) return [];
        return state.activities;
    }

    public getRecent(userId: string): RecentActivityEntry[] | undefined {
        return this.remote.get(userId)?.recent;
    }

    public getActiveUserIds(): string[] {
        const now = this.now;
        return [...this.remote.entries()]
            .filter(([, s]) => s.expiresAt > now && s.activities.length > 0)
            .map(([id]) => id);
    }

    /** Put activity in the received store directly (sample data for trying the screens by hand). */
    public injectForTesting(userId: string, activities: UserActivity[], recent?: RecentActivityEntry[]): void {
        this.remote.set(userId, { activities, recent, expiresAt: Math.max(0, ...activities.map((a) => a.expiresAt)) });
        this.opts.onRemoteChange(userId);
    }

    private get storage(): Pick<Storage, "getItem" | "setItem"> | undefined {
        return this.opts.storage ?? globalThis.localStorage;
    }

    private get cacheKey(): string | undefined {
        const userId = this.opts.client.getUserId();
        return userId ? CACHE_KEY_PREFIX + userId : undefined;
    }

    /**
     * Bring back activity received before a reload. Friends send again only on a change or at their next heartbeat,
     * minutes away, and the messages that carried it were already handled, so without this their games disappear.
     */
    private restore(): void {
        const key = this.cacheKey;
        const storage = this.storage;
        if (!key || !storage) return;
        let saved: unknown;
        try {
            saved = JSON.parse(storage.getItem(key) ?? "{}");
        } catch (e) {
            logger.warn("Could not read saved activity", e);
            return;
        }
        if (!saved || typeof saved !== "object") return;
        const now = this.now;
        const client = this.opts.client;
        for (const [userId, value] of Object.entries(saved)) {
            const state = value as Partial<RemoteState> | null;
            if (!state || this.remote.has(userId) || client.getIgnoredUsers().includes(userId)) continue;
            if (typeof state.expiresAt !== "number" || state.expiresAt <= now || !Array.isArray(state.activities)) {
                continue;
            }
            // Never longer than one lifetime from now, whatever was saved.
            if (state.expiresAt > now + ACTIVITY_TTL_MS + MAX_CLOCK_SKEW_MS) continue;
            this.remote.set(userId, {
                activities: state.activities,
                recent: Array.isArray(state.recent) ? state.recent : undefined,
                expiresAt: state.expiresAt,
            });
            this.opts.onRemoteChange(userId);
        }
    }

    private scheduleSave(): void {
        if (this.saveTimer !== undefined) return;
        this.saveTimer = setTimeout(() => this.save(), SAVE_DELAY_MS);
    }

    private save(): void {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
        const key = this.cacheKey;
        const storage = this.storage;
        if (!key || !storage) return;
        const now = this.now;
        const live = Object.fromEntries([...this.remote].filter(([, state]) => state.expiresAt > now));
        try {
            storage.setItem(key, JSON.stringify(live));
        } catch (e) {
            logger.warn("Could not save activity", e);
        }
    }

    private content(
        activities: ReturnType<typeof toWire>[],
        recent: RecentActivityEntry[] | undefined,
    ): ActivityWireContent {
        return {
            v: ACTIVITY_WIRE_VERSION,
            ts: this.now,
            ttl_ms: ACTIVITY_TTL_MS,
            activities,
            ...(recent !== undefined ? { recent } : {}),
        };
    }

    /** Compute each recipient's content and send it to those whose content changed (or to all on a heartbeat). */
    private async send(heartbeat: boolean): Promise<void> {
        if (!this.started) return;
        if (this.sending) {
            this.resend = true;
            return;
        }
        this.sending = (async () => {
            const generation = this.generation;
            const now = this.now;
            const privacy = this.opts.getPrivacy();
            const local = this.opts.getLocal();
            const recent = this.opts.getRecent();
            const recipients: ActivityRecipient[] = selectActivityRecipients(this.opts.client, privacy);
            const refresh = new Set(this.devicesChanged);
            this.devicesChanged.clear();
            const outgoing = new Map<string, ActivityWireContent>();
            const current = new Set<string>();
            for (const { userId, viewer } of recipients) {
                const activities = activitiesForViewer(privacy, viewer, local, now).map(toWire);
                const viewerRecent = recentForViewer(privacy, viewer, recent, now);
                const shareRecent = viewerRecent.length > 0;
                // Nothing to show and nothing shown before: no message. Recent activity alone is worth one message
                // (and another whenever it changes), so profiles show it while nothing is being played.
                if (activities.length === 0 && !shareRecent && !this.sent.has(userId)) continue;
                current.add(userId);
                const content = this.content(activities, shareRecent ? viewerRecent : undefined);
                const fingerprint = JSON.stringify([content.activities, content.recent]);
                if (heartbeat ? activities.length > 0 : this.sent.get(userId) !== fingerprint || refresh.has(userId))
                    outgoing.set(userId, content);
            }
            // People who saw something before but are no longer recipients (sharing off, hidden, left the Space).
            for (const userId of this.sent.keys()) {
                if (!current.has(userId)) outgoing.set(userId, this.content([], undefined));
            }
            if (outgoing.size === 0) return;
            await this.waitForSendSlot();
            const delivered = await this.deliver(outgoing, generation);
            for (const userId of delivered) {
                const content = outgoing.get(userId)!;
                if (isEmpty(content)) this.sent.delete(userId);
                else this.sent.set(userId, JSON.stringify([content.activities, content.recent]));
            }
            for (const [userId, content] of outgoing) {
                if (delivered.has(userId) || isEmpty(content)) this.undelivered.delete(userId);
                else this.undelivered.add(userId);
            }
            // Someone whose new device could not be reached yet is tried again with the next send.
            for (const userId of refresh) {
                if (!delivered.has(userId) && this.sent.has(userId)) this.devicesChanged.add(userId);
            }
            // Something changed while this was prepared; what was held back goes out with the next send.
            if (delivered.size < outgoing.size && generation !== this.generation) this.resend = true;
        })()
            .catch((e) => logger.warn("Could not send activity", e))
            .finally(() => {
                this.sending = undefined;
                if (this.resend) {
                    this.resend = false;
                    this.update();
                }
            });
        await this.sending;
    }

    private async waitForSendSlot(): Promise<void> {
        const now = this.now;
        while (this.sendTimes.length && this.sendTimes[0] <= now - SEND_WINDOW_MS) this.sendTimes.shift();
        if (this.sendTimes.length >= SEND_BURST) {
            await new Promise((resolve) => setTimeout(resolve, this.sendTimes[0] + SEND_WINDOW_MS - now));
        }
        this.sendTimes.push(this.now);
    }

    /**
     * Encrypt each distinct content once for all devices of the people receiving it and send it straight away. Not
     * through the client's to-device queue: that queue is kept across restarts and retried later, and an activity
     * update must never arrive after a newer choice. One that fails is simply sent again with the next update.
     * Updates with content go out only while nothing has changed since they were prepared ({@link generation});
     * empty updates, which take activity away, always go out. Returns who was sent their update.
     */
    private async deliver(outgoing: Map<string, ActivityWireContent>, generation: number): Promise<Set<string>> {
        const delivered = new Set<string>();
        const crypto = this.opts.client.getCrypto();
        if (!crypto || outgoing.size === 0) return delivered;
        const groups = new Map<string, { content: ActivityWireContent; userIds: string[] }>();
        for (const [userId, content] of outgoing) {
            const key = JSON.stringify([content.activities, content.recent]);
            const group = groups.get(key) ?? { content, userIds: [] };
            group.userIds.push(userId);
            groups.set(key, group);
        }
        // Clears first: they matter most and are never held back.
        const ordered = [...groups.values()].sort((a, b) => Number(!isEmpty(a.content)) - Number(!isEmpty(b.content)));
        const onlySigned = this.opts.onlySignedDevices?.() ?? false;
        let budget = MAX_DEVICES_PER_UPDATE;
        for (const { content, userIds } of ordered) {
            const current = (): boolean => isEmpty(content) || generation === this.generation;
            if (!current() || budget <= 0) continue;
            const deviceMap = await crypto.getUserDeviceInfo(userIds, true);
            const devices: { userId: string; deviceId: string }[] = [];
            for (const [userId, userDevices] of deviceMap) {
                let taken = 0;
                for (const device of userDevices.values()) {
                    if (taken >= MAX_DEVICES_PER_USER || budget <= 0) break;
                    // Dehydrated devices only hold messages for later; live activity means nothing there.
                    if (device.dehydrated) continue;
                    if (
                        onlySigned &&
                        !(await crypto.getDeviceVerificationStatus(userId, device.deviceId))?.signedByOwner
                    )
                        continue;
                    devices.push({ userId, deviceId: device.deviceId });
                    taken++;
                    budget--;
                }
            }
            if (devices.length === 0 || !current()) continue;
            const batch = await encryptToReachableDevices(crypto, ACTIVITY_EVENT_TYPE, devices, { ...content });
            if (!current() || batch.batch.length === 0) continue;
            for (let i = 0; i < batch.batch.length; i += SEND_CHUNK) {
                const contentMap: SendToDeviceContentMap = new Map();
                for (const { userId, deviceId, payload } of batch.batch.slice(i, i + SEND_CHUNK)) {
                    const forUser = contentMap.get(userId) ?? new Map();
                    forUser.set(deviceId, payload);
                    contentMap.set(userId, forUser);
                }
                await this.opts.client.sendToDevice(batch.eventType, contentMap);
            }
            // Only people with at least one device that got it; the rest are tried again with the next update.
            for (const { userId } of batch.batch) delivered.add(userId);
        }
        return delivered;
    }

    /** A DM or Space membership changed: recipients may have changed. */
    private readonly onMembership = (event: MatrixEvent | undefined, member: RoomMember): void => {
        const room = this.opts.client.getRoom(member.roomId);
        if (!room) return;
        const own = member.userId === this.opts.client.getUserId();
        if (own || room.isSpaceRoom() || isDirectRoom(this.opts.client, member.roomId)) this.update();
    };

    private readonly onDevicesUpdated = (userIds: string[]): void => {
        const seeing = userIds.filter((userId) => this.sent.has(userId) || this.undelivered.has(userId));
        if (!seeing.length) return;
        for (const userId of seeing) this.devicesChanged.add(userId);
        // Not a change in who may see what, so a send already being prepared stays valid.
        this.schedule();
    };

    private readonly onAccountData = (event: MatrixEvent): void => {
        if (event.getType() === EventType.Direct) this.update();
    };

    private readonly onToDevice = ({ message, encryptionInfo }: ReceivedToDeviceMessage): void => {
        if (message.type !== ACTIVITY_EVENT_TYPE) return;
        const sender = message.sender;
        const client = this.opts.client;
        // Encrypted only, from the device of the user it claims to come from, so neither a homeserver nor anyone on
        // the path can forge or read it.
        if (!encryptionInfo || !sender || encryptionInfo.sender !== sender || sender === client.getUserId()) return;
        if (client.getIgnoredUsers().includes(sender) || !knowsSender(client, sender)) return;
        const content = parseActivityContent(message.content);
        if (!content) return;
        const now = this.now;
        // Trust the receive time, so a sender's fast clock cannot extend an activity, but drop updates that were held
        // up for longer than they last (a device that was offline), with some slack for clocks that differ.
        const expiresAt = Math.min(now + content.ttl_ms, content.ts + content.ttl_ms + MAX_CLOCK_SKEW_MS);
        if (expiresAt <= now) return;
        // Each message is complete: without recent activity, this person may no longer see it.
        this.remote.set(sender, {
            activities: content.activities.map((a) => ({ ...a, updatedAt: now, expiresAt })),
            recent: content.recent,
            expiresAt,
        });
        this.opts.onRemoteChange(sender);
        this.scheduleSave();
    };
}

function isEmpty(content: ActivityWireContent): boolean {
    return content.activities.length === 0 && !content.recent?.length;
}

/**
 * Whether someone may send us their activity: the people we would share ours with, a DM partner (both joined) or
 * someone in a Space we are both in. A stranger from a public room is ignored.
 */
function knowsSender(client: MatrixClient, userId: string): boolean {
    if (directPartners(client).has(userId)) return true;
    return client
        .getRooms()
        .some(
            (room) =>
                room.isSpaceRoom() &&
                room.getMyMembership() === KnownMembership.Join &&
                room.getMember(userId)?.membership === KnownMembership.Join,
        );
}

/** Whether a room is listed as a DM in the `m.direct` account data. */
function isDirectRoom(client: MatrixClient, roomId: string): boolean {
    const direct = client.getAccountData(EventType.Direct)?.getContent<Record<string, unknown>>() ?? {};
    return Object.values(direct).some((roomIds) => Array.isArray(roomIds) && roomIds.includes(roomId));
}
