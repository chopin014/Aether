/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ClientEvent, type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { sharesJoinedRoom } from "../../presence/AetherPresenceRecipients";
import { activitiesForViewer, canSeeRecentActivity, type ActivityPrivacy } from "../presence/ActivityPrivacy";
import { type RecentActivityEntry, type UserActivity } from "../presence/UserActivity";
import { selectActivityRecipients, type ActivityRecipient } from "./activityRecipients";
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
    now?: () => number;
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
    private readonly sendTimes: number[] = [];
    private debounce?: ReturnType<typeof setTimeout>;
    private heartbeat?: ReturnType<typeof setInterval>;
    private sending?: Promise<void>;
    private resend = false;
    private started = false;

    public constructor(private readonly opts: ActivityTransportOptions) {}

    private get now(): number {
        return (this.opts.now ?? Date.now)();
    }

    public start(): void {
        if (this.started) return;
        this.started = true;
        this.opts.client.on(ClientEvent.ToDeviceEvent, this.onToDevice);
        this.heartbeat = setInterval(() => void this.send(true), ACTIVITY_HEARTBEAT_MS);
        this.update();
    }

    /** Stop listening; people who could see an activity get one last empty update so it disappears at once. */
    public async stop(): Promise<void> {
        if (!this.started) return;
        this.started = false;
        this.opts.client.off(ClientEvent.ToDeviceEvent, this.onToDevice);
        clearInterval(this.heartbeat);
        clearTimeout(this.debounce);
        await this.sending;
        await this.deliver(new Map([...this.sent.keys()].map((userId) => [userId, this.content([], undefined)])));
        this.sent.clear();
    }

    /** Local activity, privacy or the set of recipients changed; send soon. */
    public update(): void {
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
            const now = this.now;
            const privacy = this.opts.getPrivacy();
            const local = this.opts.getLocal();
            const recent = this.opts.getRecent();
            const recipients: ActivityRecipient[] = selectActivityRecipients(this.opts.client, privacy);
            const outgoing = new Map<string, ActivityWireContent>();
            const current = new Set<string>();
            for (const { userId, viewer } of recipients) {
                const activities = activitiesForViewer(privacy, viewer, local, now).map(toWire);
                const shareRecent = canSeeRecentActivity(privacy, viewer, now) && recent.length > 0;
                // Nothing to show and nothing shown before: no message. Recent activity alone is worth one message
                // (and another whenever it changes), so profiles show it while nothing is being played.
                if (activities.length === 0 && !shareRecent && !this.sent.has(userId)) continue;
                current.add(userId);
                const content = this.content(activities, shareRecent ? recent : undefined);
                const fingerprint = JSON.stringify([content.activities, content.recent]);
                if (heartbeat ? activities.length > 0 : this.sent.get(userId) !== fingerprint)
                    outgoing.set(userId, content);
            }
            // People who saw something before but are no longer recipients (sharing off, hidden, left the Space).
            for (const userId of this.sent.keys()) {
                if (!current.has(userId)) outgoing.set(userId, this.content([], undefined));
            }
            if (outgoing.size === 0) return;
            await this.waitForSendSlot();
            await this.deliver(outgoing);
            for (const [userId, content] of outgoing) {
                if (content.activities.length === 0 && !content.recent?.length) this.sent.delete(userId);
                else this.sent.set(userId, JSON.stringify([content.activities, content.recent]));
            }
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

    /** Encrypt each distinct content once for all devices of the people receiving it. */
    private async deliver(outgoing: Map<string, ActivityWireContent>): Promise<void> {
        const crypto = this.opts.client.getCrypto();
        if (!crypto || outgoing.size === 0) return;
        const groups = new Map<string, { content: ActivityWireContent; userIds: string[] }>();
        for (const [userId, content] of outgoing) {
            const key = JSON.stringify([content.activities, content.recent]);
            const group = groups.get(key) ?? { content, userIds: [] };
            group.userIds.push(userId);
            groups.set(key, group);
        }
        for (const { content, userIds } of groups.values()) {
            const deviceMap = await crypto.getUserDeviceInfo(userIds, true);
            const devices: { userId: string; deviceId: string }[] = [];
            for (const [userId, userDevices] of deviceMap) {
                for (const deviceId of [...userDevices.keys()].slice(0, MAX_DEVICES_PER_USER))
                    devices.push({ userId, deviceId });
            }
            if (devices.length === 0) continue;
            const batch = await crypto.encryptToDeviceMessages(ACTIVITY_EVENT_TYPE, devices, { ...content });
            await this.opts.client.queueToDevice(batch);
        }
    }

    private readonly onToDevice = (event: MatrixEvent): void => {
        if (event.getType() !== ACTIVITY_EVENT_TYPE) return;
        const sender = event.getSender();
        const client = this.opts.client;
        // Encrypted only, so neither a homeserver nor anyone on the path can forge or read it; strangers are ignored.
        if (!event.isEncrypted() || !sender || sender === client.getUserId()) return;
        if (client.getIgnoredUsers().includes(sender) || !sharesJoinedRoom(client, sender)) return;
        const content = parseActivityContent(event.getContent());
        if (!content) return;
        const now = this.now;
        // Trust the receive time, not the sender's clock, so a skewed clock cannot extend an activity.
        const expiresAt = now + content.ttl_ms;
        // Each message is complete: without recent activity, this person may no longer see it.
        this.remote.set(sender, {
            activities: content.activities.map((a) => ({ ...a, updatedAt: now, expiresAt })),
            recent: content.recent,
            expiresAt,
        });
        this.opts.onRemoteChange(sender);
    };
}
