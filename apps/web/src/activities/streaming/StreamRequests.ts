/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ClientEvent, type MatrixClient, type ReceivedToDeviceMessage } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import type { DesktopActivitiesApi } from "shared-types";

import { CallEvent, ElementCall } from "../../models/Call";
import { type CallStore, CallStoreEvent } from "../../stores/CallStore";
import { encryptToReachableDevices } from "../../utils/crypto/encryptToReachableDevices";
import { type StreamableGame } from "./StreamableGame";
import { streamGame } from "./streamGame";

const logger = rootLogger.getChild("StreamRequests");

/** Encrypted to-device event asking someone in the same call to stream their game. Aether's own. */
export const STREAM_REQUEST_EVENT_TYPE = "io.aether.stream_request";
/** One request per person this often, both when asking and when being asked. */
export const STREAM_REQUEST_COOLDOWN_MS = 60_000;
/** A request older (or newer) than this by the sender's clock is ignored: the moment has passed. */
const MAX_AGE_MS = 2 * 60_000;
/**
 * A request can be answered for this long after it arrived, even if another toast kept it from showing at once:
 * after that it closes as unanswered.
 */
export const STREAM_REQUEST_ANSWER_MS = 60_000;
/** Devices a request is encrypted for: only the person's devices in the call, at most this many. */
const MAX_DEVICES = 10;

/** A request shown to the player and not answered yet. */
interface OpenRequest {
    key: string;
    /** The game the request named; Stream shares only this game. */
    gameKey: string;
    /** After this the request can no longer be accepted. */
    deadline: number;
}

/** Content of a {@link STREAM_REQUEST_EVENT_TYPE} event. */
interface StreamRequestContent {
    v: 1;
    /** The call's room; the request only counts while both people are connected to it. */
    room_id: string;
    /** Sender's clock when sent (ms). */
    ts: number;
}

/** A request to show: who asks, for which game, and what the answers do. */
export interface IncomingStreamRequest {
    /** Stable for one person's request, so a repeat replaces the earlier one. */
    key: string;
    userId: string;
    displayName: string;
    game: string;
    accept: () => void;
    decline: () => void;
}

/** Whether the viewer can ask someone to stream now ("ask"), or just did ("asked"). */
export type StreamAskState = "ask" | "asked";

/** What {@link StreamRequests} needs from the rest of the app. */
export interface StreamRequestsOptions {
    client: MatrixClient;
    callStore: Pick<CallStore, "connectedCalls"> & {
        on: (event: CallStoreEvent.ConnectedCalls, listener: () => void) => unknown;
        off: (event: CallStoreEvent.ConnectedCalls, listener: () => void) => unknown;
    };
    /** The desktop host, which can share a game's window. Absent on the web, where nobody is asked. */
    desktop?: Pick<DesktopActivitiesApi, "prepareStream" | "cancelStream">;
    /**
     * The game this person may see the account play now, or undefined when there is none they may see. With
     * `gameKey`, only that game.
     */
    streamableGameFor: (userId: string, gameKey?: string) => StreamableGame | undefined;
    show: (request: IncomingStreamRequest) => void;
    hide: (key: string) => void;
    /** Encrypt only for devices their owner has signed (the "exclude insecure devices" choice). */
    onlySignedDevices?: () => boolean;
    now?: () => number;
}

function parseContent(content: unknown): StreamRequestContent | undefined {
    if (typeof content !== "object" || content === null) return undefined;
    const { v, room_id: roomId, ts } = content as Record<string, unknown>;
    if (v !== 1 || typeof roomId !== "string" || !roomId.startsWith("!") || roomId.length > 255) return undefined;
    if (typeof ts !== "number" || !Number.isFinite(ts)) return undefined;
    return { v, room_id: roomId, ts };
}

/**
 * "Ask to stream" between two people in the same call. The asker sends an encrypted to-device request to the
 * player's devices in the call; the player sees it only while both are still in that call, the player runs a game
 * the asker may see, and the player is not sharing yet. Accepting shares the game's window. Each side allows one
 * request per person a minute.
 */
export class StreamRequests {
    private readonly listeners = new Set<() => void>();
    /** When the account last asked each person. */
    private readonly asked = new Map<string, number>();
    /** When each person's request was last shown. */
    private readonly shown = new Map<string, number>();
    /** Requests waiting for an answer, by the person asking. */
    private readonly open = new Map<string, OpenRequest>();
    private readonly timers = new Set<ReturnType<typeof setTimeout>>();
    private call?: ElementCall;
    private started = false;

    public constructor(private readonly opts: StreamRequestsOptions) {}

    private get now(): number {
        return (this.opts.now ?? Date.now)();
    }

    public start(): void {
        if (this.started) return;
        this.started = true;
        this.opts.client.on(ClientEvent.ReceivedToDeviceMessage, this.onToDevice);
        this.opts.callStore.on(CallStoreEvent.ConnectedCalls, this.onCalls);
        this.onCalls();
    }

    public stop(): void {
        if (!this.started) return;
        this.started = false;
        this.opts.client.off(ClientEvent.ReceivedToDeviceMessage, this.onToDevice);
        this.opts.callStore.off(CallStoreEvent.ConnectedCalls, this.onCalls);
        this.watchCall(undefined);
        this.closeAll();
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
        this.asked.clear();
        this.shown.clear();
        this.emit();
    }

    /** Called when what {@link askState} returns may have changed. Returns the unsubscribe function. */
    public subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * Whether the account can ask this person to stream: both are in the same call and they are not sharing yet.
     * Undefined when not. Whether the person is playing anything is up to the caller, which knows what it shows.
     */
    public askState(userId: string): StreamAskState | undefined {
        const call = this.call;
        if (!this.started || !call || userId === this.opts.client.getUserId()) return undefined;
        // Someone already sharing has nothing to be asked for.
        if (!this.devicesInCall(call, userId) || call.screenShare.remoteSharerIds.includes(userId)) return undefined;
        const asked = this.asked.get(userId);
        return asked !== undefined && this.now - asked < STREAM_REQUEST_COOLDOWN_MS ? "asked" : "ask";
    }

    /** Ask someone in the call to stream. Resolves to whether the request was sent. */
    public async ask(userId: string): Promise<boolean> {
        const call = this.call;
        if (!call || this.askState(userId) !== "ask") return false;
        const askedAt = this.now;
        this.asked.set(userId, askedAt);
        this.later(STREAM_REQUEST_COOLDOWN_MS, () => {
            if (this.asked.get(userId) === askedAt) this.asked.delete(userId);
            this.emit();
        });
        this.emit();
        try {
            await this.send(call, userId, { v: 1, room_id: call.roomId, ts: askedAt });
            return true;
        } catch (e) {
            logger.warn("Could not ask to stream", e);
            // Nothing was sent, so the person may be asked again at once (unless a newer ask has taken its place).
            if (this.asked.get(userId) === askedAt) this.asked.delete(userId);
            this.emit();
            return false;
        }
    }

    private emit(): void {
        for (const listener of this.listeners) listener();
    }

    private later(ms: number, fn: () => void): void {
        const timer = setTimeout(() => {
            this.timers.delete(timer);
            fn();
        }, ms);
        this.timers.add(timer);
    }

    /** The person's devices connected to the call, or undefined when they are not in it. */
    private devicesInCall(call: ElementCall, userId: string): Set<string> | undefined {
        for (const [member, devices] of call.participants) {
            if (member.userId === userId && devices.size > 0) return devices;
        }
        return undefined;
    }

    private displayName(call: ElementCall, userId: string): string {
        for (const member of call.participants.keys()) if (member.userId === userId) return member.name;
        return userId;
    }

    private readonly onCalls = (): void => {
        const call = [...this.opts.callStore.connectedCalls].find((c): c is ElementCall => c instanceof ElementCall);
        if (call === this.call) return;
        // Requests belong to the call they were made in.
        this.closeAll();
        this.watchCall(call);
        this.emit();
    };

    private watchCall(call: ElementCall | undefined): void {
        this.call?.off(CallEvent.Participants, this.onParticipants);
        this.call?.off(CallEvent.ScreenShare, this.onScreenShare);
        this.call = call;
        call?.on(CallEvent.Participants, this.onParticipants);
        call?.on(CallEvent.ScreenShare, this.onScreenShare);
    }

    private readonly onParticipants = (): void => {
        const call = this.call;
        // Someone who left the call no longer waits for an answer.
        for (const userId of this.open.keys()) {
            if (!call || !this.devicesInCall(call, userId)) this.close(userId);
        }
        this.emit();
    };

    private readonly onScreenShare = (): void => {
        // Once something is shared, every request is answered.
        if (this.call?.screenShare.sharing) this.closeAll();
        this.emit();
    };

    private close(userId: string): void {
        const request = this.open.get(userId);
        if (request === undefined) return;
        this.open.delete(userId);
        this.opts.hide(request.key);
    }

    private closeAll(): void {
        for (const userId of this.open.keys()) this.close(userId);
    }

    private async send(call: ElementCall, userId: string, content: StreamRequestContent): Promise<void> {
        const crypto = this.opts.client.getCrypto();
        if (!crypto) throw new Error("Encryption is not available");
        const known = (await crypto.getUserDeviceInfo([userId], true)).get(userId);
        const onlySigned = this.opts.onlySignedDevices?.() ?? false;
        const devices: { userId: string; deviceId: string }[] = [];
        for (const deviceId of this.devicesInCall(call, userId) ?? []) {
            if (devices.length >= MAX_DEVICES) break;
            // Only devices the person's keys list: a call membership alone could name any device.
            const device = known?.get(deviceId);
            if (!device || device.dehydrated) continue;
            if (onlySigned && !(await crypto.getDeviceVerificationStatus(userId, deviceId))?.signedByOwner) continue;
            devices.push({ userId, deviceId });
        }
        if (devices.length === 0) throw new Error("None of their devices in the call can be reached");
        const batch = await encryptToReachableDevices(crypto, STREAM_REQUEST_EVENT_TYPE, devices, { ...content });
        if (batch.batch.length === 0) throw new Error("None of their devices in the call can be reached");
        // Looking up and encrypting takes a while: only devices still in the same call get the request.
        const current = this.started && this.call === call ? this.devicesInCall(call, userId) : undefined;
        const forUser = new Map(
            batch.batch
                .filter(({ deviceId }) => current?.has(deviceId))
                .map(({ deviceId, payload }) => [deviceId, payload]),
        );
        if (forUser.size === 0) throw new Error("They left the call");
        await this.opts.client.sendToDevice(batch.eventType, new Map([[userId, forUser]]));
    }

    private readonly onToDevice = ({ message, encryptionInfo }: ReceivedToDeviceMessage): void => {
        if (message.type !== STREAM_REQUEST_EVENT_TYPE) return;
        const sender = message.sender;
        const client = this.opts.client;
        // Encrypted only, from a device of the user it claims to come from.
        if (!encryptionInfo || !sender || encryptionInfo.sender !== sender || sender === client.getUserId()) return;
        if (client.getIgnoredUsers().includes(sender)) return;
        const content = parseContent(message.content);
        if (!content) return;
        if (Math.abs(this.now - content.ts) > MAX_AGE_MS) return;
        // The device that sent it is in this very call: another device of the same account cannot ask on its behalf.
        const call = this.call;
        const senderDevice = encryptionInfo.senderDevice;
        if (!call || call.roomId !== content.room_id || !senderDevice) return;
        if (!this.devicesInCall(call, sender)?.has(senderDevice)) return;
        if (!this.opts.onlySignedDevices?.()) {
            this.receive(call, sender);
            return;
        }
        // With "exclude insecure devices" on, requests come only from devices their owner has signed.
        void this.opts.client
            .getCrypto()
            ?.getDeviceVerificationStatus(sender, senderDevice)
            .then((status) => {
                if (status?.signedByOwner && this.call === call && this.started) this.receive(call, sender);
            })
            .catch((e) => logger.warn("Could not check the device that asked to stream", e));
    };

    /** A valid request from someone in the call: show it if there is a game they may see and nothing shared yet. */
    private receive(call: ElementCall, sender: string): void {
        const now = this.now;
        if (!this.opts.desktop || !call.screenShare.available || call.screenShare.sharing) return;
        const last = this.shown.get(sender);
        if (last !== undefined && now - last < STREAM_REQUEST_COOLDOWN_MS) return;
        // Only a game this person may already see; a hidden game is never revealed by asking about it.
        const game = this.opts.streamableGameFor(sender);
        if (!game) return;
        this.shown.set(sender, now);
        this.later(STREAM_REQUEST_COOLDOWN_MS, () => {
            if (this.shown.get(sender) === now) this.shown.delete(sender);
        });
        const key = `stream_request_${sender}`;
        const request: OpenRequest = { key, gameKey: game.key, deadline: now + STREAM_REQUEST_ANSWER_MS };
        this.open.set(sender, request);
        // A request kept from showing by other toasts still closes on time, rather than asking long after.
        this.later(STREAM_REQUEST_ANSWER_MS, () => {
            if (this.open.get(sender) === request) this.close(sender);
        });
        this.opts.show({
            key,
            userId: sender,
            displayName: this.displayName(call, sender),
            game: game.name,
            accept: () => this.accept(sender, request),
            decline: () => {
                if (this.open.get(sender) === request) this.close(sender);
            },
        });
    }

    private accept(sender: string, request: OpenRequest): void {
        if (this.open.get(sender) !== request) return;
        this.close(sender);
        const call = this.call;
        const desktop = this.opts.desktop;
        if (!call || !desktop || this.now > request.deadline) return;
        // Everything that made the request valid must still hold, also after the game's window has been prepared:
        // the game may close or be hidden from them, they may leave, or the call may end in the meantime.
        const stillWanted = (): StreamableGame | undefined =>
            this.started && this.call === call && !call.screenShare.sharing && this.devicesInCall(call, sender)
                ? this.opts.streamableGameFor(sender, request.gameKey)
                : undefined;
        const game = stillWanted();
        if (!game) return;
        void streamGame(desktop, call, game.pid, () => stillWanted()?.pid === game.pid).catch((e) =>
            logger.warn("Could not stream the game", e),
        );
    }
}
