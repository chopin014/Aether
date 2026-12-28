/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
    TypedEventEmitter,
    RoomEvent,
    RoomStateEvent,
    EventType,
    type MatrixClient,
    type IMyDevice,
    type Room,
    type RoomMember,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership, type Membership } from "matrix-js-sdk/src/types";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { secureRandomString } from "matrix-js-sdk/src/randomstring";
import { CallType } from "matrix-js-sdk/src/webrtc/call";
import { type IWidgetApiRequest, type ClientWidgetApi } from "matrix-widget-api";
import {
    type MatrixRTCSession,
    MatrixRTCSessionEvent,
    MatrixRTCSessionManagerEvents,
    type Transport,
    type SessionMembershipData,
} from "matrix-js-sdk/src/matrixrtc";

// oxlint-disable-next-line no-restricted-imports
import type EventEmitter from "events";
import type { IApp } from "../stores/WidgetStore";
import SettingsStore from "../settings/SettingsStore";
import { timeout } from "../utils/promise";
import WidgetUtils from "../utils/WidgetUtils";
import { WidgetType } from "../widgets/WidgetType";
import { ElementWidgetActions } from "../stores/widgets/ElementWidgetActions";
import WidgetStore from "../stores/WidgetStore";
import { WidgetMessagingStore, WidgetMessagingStoreEvent } from "../stores/widgets/WidgetMessagingStore";
import ActiveWidgetStore, { ActiveWidgetStoreEvent } from "../stores/ActiveWidgetStore";
import { getCurrentLanguage } from "../languageHandler";
import { Anonymity, PosthogAnalytics } from "../PosthogAnalytics";
import { isVideoRoom } from "../utils/video-rooms";
import { FontWatcher } from "../settings/watchers/FontWatcher";
import { type JitsiCallMemberContent, JitsiCallMemberEventType } from "../call-types";
import SdkConfig, { DEFAULTS } from "../SdkConfig.ts";
import DMRoomMap from "../utils/DMRoomMap.ts";
import { type WidgetMessaging, WidgetMessagingEvent } from "../stores/widgets/WidgetMessaging.ts";
import { BugReportEndpointURLLocal } from "../IConfigOptions.ts";
import { DesktopVoicePipeline } from "../audio/desktop/DesktopVoicePipeline";
import { getScreenSharePolicyLimits } from "../audio/desktop/ScreenShareQuality";
import { type CallConnectionStats, emptyCallConnectionStats, isCallConnectionStats } from "./CallConnectionStats";
// From the component package's `api` entry point, which carries the types and enums without the
// component: `BackgroundStyle` is needed as a value here, on the widget path, where the component
// itself must not be loaded.
import {
    BackgroundStyle,
    type ConfigOptions,
    type DeviceMuteState,
    type DeviceMuteRequest,
    type ElementCallConfiguration,
    type ElementCallHandle,
    type ScreenShareState,
    type VoiceState,
    type UserIntent,
} from "@element-hq/element-call-component/api";

import { playDesktopVoiceSound } from "../audio/DesktopVoiceSounds";
import { joinElementCallEarly } from "../components/views/voip/ElementCallLoader";
import { afterNextPaint } from "../utils/afterNextPaint";
import { VoiceStatePublisher } from "./VoiceStatePublisher";
import { CallMemberLoader } from "./CallMemberLoader";
import { DmCallRinger, DmCallRingerEvent, type DmRingState } from "./DmCallRinger";
import type { SoundboardTransport } from "../audio/soundboard/SoundboardTransport";
import type { RemotePlayTransport } from "../activities/remote-play/RemotePlayTransport";
import { StreamWatching } from "../utils/call/StreamWatching";

export type { CallConnectionStats } from "./CallConnectionStats";

const TIMEOUT_MS = 16000;
/** How long a membership of this device must outlive its call here before it counts as left over. */
export const OWN_LEFTOVER_GRACE_MS = 2500;
const logger = rootLogger.getChild("models/Call");

// Waits until an event is emitted satisfying the given predicate
const waitForEvent = async (
    emitter: EventEmitter,
    event: string,
    pred: (...args: any[]) => boolean = () => true,
    customTimeout?: number | false,
): Promise<void> => {
    let listener: (...args: any[]) => void;
    const wait = new Promise<void>((resolve) => {
        listener = (...args) => {
            if (pred(...args)) resolve();
        };
        emitter.on(event, listener);
    });

    if (customTimeout !== false) {
        const timedOut = (await timeout(wait, false, customTimeout ?? TIMEOUT_MS)) === false;
        if (timedOut) throw new Error("Timed out");
    } else {
        await wait;
    }
    emitter.off(event, listener!);
};

export enum ConnectionState {
    Disconnected = "disconnected",
    Connected = "connected",
    Disconnecting = "disconnecting",
}

export const isConnected = (state: ConnectionState): boolean =>
    state === ConnectionState.Connected || state === ConnectionState.Disconnecting;

export enum CallEvent {
    ConnectionState = "connection_state",
    Participants = "participants",
    Close = "close",
    Destroy = "destroy",
    CallTypeChanged = "call_type_changed",
    DeviceMute = "device_mute",
    SpeakingUsers = "speaking_users",
    SoundboardUsers = "soundboard_users",
    ScreenShare = "screen_share",
    /** Whether this device shares its computer for people in the call to play and use changed. */
    ComputerShare = "computer_share",
    VoiceStates = "voice_states",
    ConnectionStats = "connection_stats",
    ComponentRestart = "component_restart",
    SoundboardTransport = "soundboard_transport",
    RemotePlayTransport = "remote_play_transport",
    JoinRequested = "join_requested",
    OutgoingRing = "outgoing_ring",
    /** Whether {@link Call.participantsKnown} changed. */
    ParticipantsKnown = "participants_known",
}

interface CallEventHandlerMap {
    [CallEvent.ConnectionState]: (state: ConnectionState, prevState: ConnectionState) => void;
    [CallEvent.Participants]: (
        participants: Map<RoomMember, Set<string>>,
        prevParticipants: Map<RoomMember, Set<string>>,
    ) => void;
    [CallEvent.Close]: () => void;
    [CallEvent.Destroy]: () => void;
    [CallEvent.CallTypeChanged]: (callType: CallType) => void;
    [CallEvent.DeviceMute]: (state: DeviceMuteState) => void;
    [CallEvent.SpeakingUsers]: (userIds: ReadonlySet<string>) => void;
    [CallEvent.SoundboardUsers]: () => void;
    [CallEvent.ScreenShare]: (state: ScreenShareState) => void;
    [CallEvent.ComputerShare]: (sharing: boolean) => void;
    [CallEvent.VoiceStates]: (states: ReadonlyMap<string, VoiceState>) => void;
    [CallEvent.ConnectionStats]: (stats: CallConnectionStats) => void;
    [CallEvent.ComponentRestart]: () => void;
    [CallEvent.SoundboardTransport]: () => void;
    [CallEvent.RemotePlayTransport]: () => void;
    [CallEvent.JoinRequested]: (requested: boolean) => void;
    [CallEvent.OutgoingRing]: (state: DmRingState) => void;
    [CallEvent.ParticipantsKnown]: (known: boolean) => void;
}

const NO_VOICE_STATES: ReadonlyMap<string, VoiceState> = new Map();

/** Screen sharing as reported before Element Call says otherwise, and after it unmounts. */
export const NO_SCREEN_SHARE: ScreenShareState = Object.freeze({
    available: false,
    sharing: false,
    remoteSharerIds: [],
    remoteSharerIdentities: [],
});

/**
 * A group call accessed through a widget.
 */
export abstract class Call extends TypedEventEmitter<CallEvent, CallEventHandlerMap> {
    protected readonly widgetUid: string;
    protected readonly room: Room;
    /** Whether destroy() has been called, after which an in-flight start() must not add listeners. */
    protected destroyed = false;

    private _callType: CallType;
    public get callType(): CallType {
        return this._callType;
    }

    protected set callType(callType: CallType) {
        const prevCallType = this._callType;
        this._callType = callType;
        if (callType !== prevCallType) this.emit(CallEvent.CallTypeChanged, callType);
    }

    /**
     * The time after which device member state should be considered expired.
     */
    public abstract readonly STUCK_DEVICE_TIMEOUT_MS: number;

    private _widgetApi: ClientWidgetApi | null = null;
    /**
     * The widget API interface to the widget, or null if disconnected.
     */
    protected get widgetApi(): ClientWidgetApi | null {
        return this._widgetApi;
    }
    private set widgetApi(value: ClientWidgetApi | null) {
        this._widgetApi = value;
    }

    public get roomId(): string {
        return this.widget.roomId;
    }

    private _connectionState = ConnectionState.Disconnected;
    public get connectionState(): ConnectionState {
        return this._connectionState;
    }
    protected set connectionState(value: ConnectionState) {
        const prevValue = this._connectionState;
        this._connectionState = value;
        if (value === ConnectionState.Disconnected) {
            this.speakingUserIds = new Set();
            this.soundboardPlaybacks.clear();
            this.emit(CallEvent.SoundboardUsers);
        }
        this.emit(CallEvent.ConnectionState, value, prevValue);
    }

    public get connected(): boolean {
        return isConnected(this.connectionState);
    }

    /**
     * Whether {@link participants} lists everyone this client can learn of from the room as it is: false while
     * some of them are still being worked out or fetched, when an empty call may still turn out to have people in it.
     * A fetch that failed is tried again meanwhile; once its tries give up, this turns true and lists who is known.
     */
    public get participantsKnown(): boolean {
        return true;
    }

    private _participants = new Map<RoomMember, Set<string>>();
    /**
     * The participants in the call, as a map from members to device IDs.
     */
    public get participants(): Map<RoomMember, Set<string>> {
        return this._participants;
    }
    protected set participants(value: Map<RoomMember, Set<string>>) {
        const prevValue = this._participants;
        this._participants = value;
        const userIds = new Set([...value.keys()].map((member) => member.userId));
        this.speakingUserIds = new Set([...this.speakingUserIds].filter((userId) => userIds.has(userId)));
        this.emit(CallEvent.Participants, value, prevValue);
    }

    private readonly soundboardPlaybacks = new Map<symbol, string>();

    /** Users with soundboard audio currently playing on this client. */
    public get soundboardUserIds(): ReadonlySet<string> {
        return new Set(this.soundboardPlaybacks.values());
    }

    /** Track one playback independently, including overlapping sounds from the same user. */
    public beginSoundboardPlayback = (userId: string): (() => void) => {
        if (!this.connected || this.destroyed) return () => {};
        const token = Symbol();
        this.soundboardPlaybacks.set(token, userId);
        this.emit(CallEvent.SoundboardUsers);
        return () => {
            if (this.soundboardPlaybacks.delete(token)) this.emit(CallEvent.SoundboardUsers);
        };
    };

    private _speakingUserIds: ReadonlySet<string> = new Set();

    /** Matrix users whose unmuted microphone activity is reported by the media connection. */
    public get speakingUserIds(): ReadonlySet<string> {
        return this._speakingUserIds;
    }

    protected set speakingUserIds(value: ReadonlySet<string>) {
        if (
            value.size === this._speakingUserIds.size &&
            [...value].every((userId) => this._speakingUserIds.has(userId))
        ) {
            return;
        }
        this._speakingUserIds = value;
        this.emit(CallEvent.SpeakingUsers, value);
    }

    private _presented = false;
    /**
     * Whether the call widget is currently being presented in the user interface.
     */
    public get presented(): boolean {
        return this._presented;
    }
    public set presented(value: boolean) {
        this._presented = value;
    }

    /**
     * Whether the call should float over the app while it is off screen. A call whose controls live
     * elsewhere may only float when there is something to watch; it emits {@link CallEvent.ScreenShare}
     * when that changes.
     */
    public get floatsOffScreen(): boolean {
        return true;
    }

    /**
     * Who in the call is muted or deafened on all of their devices, by user ID, when the call can tell; it
     * emits {@link CallEvent.VoiceStates} when that changes.
     */
    public get voiceStates(): ReadonlyMap<string, VoiceState> {
        return NO_VOICE_STATES;
    }

    /**
     * Whether screen sharing is possible, whether we are sharing, and who else is, when the call can tell; it emits
     * {@link CallEvent.ScreenShare} when that changes.
     */
    public get screenShare(): ScreenShareState {
        return NO_SCREEN_SHARE;
    }

    /**
     * When a device's current membership in the call began, as a server timestamp, when the call can tell. Anything
     * the device said about itself before then belongs to an earlier visit, or to a client that crashed.
     *
     * @param userId - Whose device it is.
     * @param deviceId - The device.
     * @returns The timestamp, or undefined when the device is not in the call or the call cannot tell.
     */
    public deviceJoinedAt(_userId: string, _deviceId: string): number | undefined {
        return undefined;
    }

    protected constructor(
        /**
         * The widget used to access this call.
         */
        public readonly widget: IApp,
        protected readonly client: MatrixClient,
        initialCallType: CallType,
    ) {
        super();
        this.widgetUid = WidgetUtils.getWidgetUid(this.widget);
        this.room = this.client.getRoom(this.roomId)!;
        WidgetMessagingStore.instance.on(WidgetMessagingStoreEvent.StopMessaging, this.onStopMessaging);
        this._callType = initialCallType;
    }

    /**
     * Gets the call associated with the given room, if any.
     * @param {Room} room The room.
     * @returns {Call | null} The call.
     */
    public static get(room: Room): Call | null {
        const elementCall = ElementCall.get(room);
        if (elementCall || SdkConfig.get("element_call").use_exclusively) return elementCall;
        return JitsiCall.get(room);
    }

    /**
     * Performs a routine check of the call's associated room state, cleaning up
     * any data left over from an unclean disconnection.
     */
    public abstract clean(): Promise<void>;

    /**
     * Contacts the widget to disconnect from the call.
     */
    protected abstract performDisconnection(): Promise<void>;

    /**
     * Starts the communication between the widget and the call.
     * The widget associated with the call must be active for this to succeed.
     * Only call this if the call state is: ConnectionState.Disconnected.
     * @param _params Widget generation parameters are unused in this abstract class.
     * @returns The ClientWidgetApi for this call, or null if the call is not accessed through a widget.
     */
    public async start(_params?: WidgetGenerationParameters): Promise<ClientWidgetApi | null> {
        const messagingStore = WidgetMessagingStore.instance;
        const startTime = performance.now();
        let messaging: WidgetMessaging | undefined = messagingStore.getMessagingForUid(this.widgetUid);
        // The widget might still be initializing, so wait for it in an async
        // event loop. We need the messaging to be both present and started
        // (have a connected widget API), so register listeners for both cases.
        // oxlint-disable-next-line no-unmodified-loop-condition
        while (!messaging?.widgetApi) {
            if (messaging) logger.debug(`Messaging present but not yet started for ${this.widgetUid}`);
            else logger.debug(`No messaging yet for ${this.widgetUid}`);
            const recheck = Promise.withResolvers<void>();
            const currentMessaging = messaging;

            // Maybe the messaging is present but not yet started. In this case,
            // check again for a widget API as soon as it starts.
            const onStart = (): void => recheck.resolve();
            currentMessaging?.on(WidgetMessagingEvent.Start, onStart);

            // Maybe the messaging is not present at all. It's also entirely
            // possible (as shown in React strict mode) that the messaging could
            // be abandoned and replaced by an entirely new messaging object
            // while we were waiting for the original one to start. We need to
            // react to store updates in either case.
            const onStoreMessaging = (uid: string, m: WidgetMessaging): void => {
                if (uid === this.widgetUid) {
                    messagingStore.off(WidgetMessagingStoreEvent.StoreMessaging, onStoreMessaging);
                    messaging = m; // Check the new messaging object on the next iteration of the loop
                    recheck.resolve();
                }
            };
            messagingStore.on(WidgetMessagingStoreEvent.StoreMessaging, onStoreMessaging);

            // Race both of the above recheck signals against a timeout.
            const timeout = setTimeout(
                () => recheck.reject(new Error(`Widget for call in ${this.roomId} not started; timed out`)),
                TIMEOUT_MS - (performance.now() - startTime),
            );

            try {
                await recheck.promise;
            } finally {
                currentMessaging?.off(WidgetMessagingEvent.Start, onStart);
                messagingStore.off(WidgetMessagingStoreEvent.StoreMessaging, onStoreMessaging);
                clearTimeout(timeout);
            }
        }

        logger.debug(`Widget ${this.widgetUid} now ready`);
        return (this.widgetApi = messaging.widgetApi);
    }

    protected setConnected(): void {
        this.room.on(RoomEvent.MyMembership, this.onMyMembership);
        window.addEventListener("beforeunload", this.beforeUnload);
        this.connectionState = ConnectionState.Connected;
    }

    /**
     * Manually marks the call as disconnected.
     */
    protected setDisconnected(): void {
        this.room.off(RoomEvent.MyMembership, this.onMyMembership);
        window.removeEventListener("beforeunload", this.beforeUnload);
        this.connectionState = ConnectionState.Disconnected;
    }

    /**
     * Disconnects the user from the call.
     */
    public async disconnect(): Promise<void> {
        if (!this.connected) throw new Error("Not connected");

        this.connectionState = ConnectionState.Disconnecting;
        await this.performDisconnection();
        this.setDisconnected();
        this.close();
    }

    /**
     * Stops further communication with the widget and tells the UI to close.
     */
    protected close(): void {
        this.widgetApi = null;
        this.speakingUserIds = new Set();
        this.emit(CallEvent.Close);
    }

    /**
     * Stops all internal timers and tasks to prepare for garbage collection.
     */
    public destroy(): void {
        this.destroyed = true;
        if (this.connected) {
            this.setDisconnected();
            this.close();
        }
        WidgetMessagingStore.instance.off(WidgetMessagingStoreEvent.StopMessaging, this.onStopMessaging);
        this.emit(CallEvent.Destroy);
    }

    private readonly onMyMembership = async (_room: Room, membership: Membership): Promise<void> => {
        if (membership !== KnownMembership.Join) this.setDisconnected();
    };

    private readonly onStopMessaging = (uid: string): void => {
        if (uid === this.widgetUid && this.connected) {
            logger.debug("The widget died; treating this as a user hangup");
            this.setDisconnected();
            this.close();
        }
    };

    private beforeUnload = (): void => {
        if (!SettingsStore.getValue("feature_desktop_shell")) {
            this.setDisconnected();
            this.close();
            return;
        }
        // Keep the persisted recovery marker: unloading cannot wait for a server-confirmed leave.
        // The next startup must still know which membership to clean if shutdown was interrupted.
        this.room.off(RoomEvent.MyMembership, this.onMyMembership);
        window.removeEventListener("beforeunload", this.beforeUnload);
        this.close();
    };
}

/** @knipignore - exported for tests */
export type { JitsiCallMemberContent };

/**
 * A group call using Jitsi as a backend.
 */
export class JitsiCall extends Call {
    public static readonly MEMBER_EVENT_TYPE = JitsiCallMemberEventType;
    public readonly STUCK_DEVICE_TIMEOUT_MS = 1000 * 60 * 60; // 1 hour

    private resendDevicesTimer: number | null = null;
    private participantsExpirationTimer: number | null = null;

    private constructor(widget: IApp, client: MatrixClient) {
        super(widget, client, CallType.Video);

        this.room.on(RoomStateEvent.Update, this.onRoomState);
        this.on(CallEvent.ConnectionState, this.onConnectionState);
        this.updateParticipants();
    }

    public static get(room: Room): JitsiCall | null {
        // Only supported in video rooms
        if (room.isElementVideoRoom()) {
            const apps = WidgetStore.instance.getApps(room.roomId);
            // The isVideoChannel field differentiates rich Jitsi calls from bare Jitsi widgets
            const jitsiWidget = apps.find((app) => WidgetType.JITSI.matches(app.type) && app.data?.isVideoChannel);
            if (jitsiWidget) return new JitsiCall(jitsiWidget, room.client);
        }

        return null;
    }

    public static async create(room: Room): Promise<void> {
        await WidgetUtils.addJitsiWidget(room.client, room.roomId, CallType.Video, "Group call", true, room.name);
    }

    private updateParticipants(): void {
        if (this.participantsExpirationTimer !== null) {
            clearTimeout(this.participantsExpirationTimer);
            this.participantsExpirationTimer = null;
        }

        const participants = new Map<RoomMember, Set<string>>();
        const now = Date.now();
        let allExpireAt = Infinity;

        for (const e of this.room.currentState.getStateEvents(JitsiCall.MEMBER_EVENT_TYPE)) {
            const member = this.room.getMember(e.getStateKey()!);
            const content = e.getContent<JitsiCallMemberContent>();
            const expiresAt = typeof content.expires_ts === "number" ? content.expires_ts : -Infinity;
            let devices =
                expiresAt > now && Array.isArray(content.devices)
                    ? content.devices.filter((d) => typeof d === "string")
                    : [];

            // Apply local echo for the disconnected case
            if (!this.connected && member?.userId === this.client.getUserId()) {
                devices = devices.filter((d) => d !== this.client.getDeviceId());
            }
            // Must have a connected device and still be joined to the room
            if (devices.length > 0 && member?.membership === KnownMembership.Join) {
                participants.set(member, new Set(devices));
                if (expiresAt < allExpireAt) allExpireAt = expiresAt;
            }
        }

        // Apply local echo for the connected case
        if (this.connected) {
            const localMember = this.room.getMember(this.client.getUserId()!)!;
            let devices = participants.get(localMember);
            if (devices === undefined) {
                devices = new Set();
                participants.set(localMember, devices);
            }

            devices.add(this.client.getDeviceId()!);
        }

        this.participants = participants;
        if (allExpireAt < Infinity) {
            this.participantsExpirationTimer = window.setTimeout(() => this.updateParticipants(), allExpireAt - now);
        }
    }

    /**
     * Updates our member state with the devices returned by the given function.
     * @param fn A function from the current devices to the new devices. If it
     *     returns null, the update is skipped.
     */
    private async updateDevices(fn: (devices: string[]) => string[] | null): Promise<void> {
        if (this.room.getMyMembership() !== KnownMembership.Join) return;

        const event = this.room.currentState.getStateEvents(JitsiCall.MEMBER_EVENT_TYPE, this.client.getUserId()!);
        const content = event?.getContent<JitsiCallMemberContent>();
        const expiresAt = typeof content?.expires_ts === "number" ? content.expires_ts : -Infinity;
        const devices = expiresAt > Date.now() && Array.isArray(content?.devices) ? content.devices : [];
        const newDevices = fn(devices);

        if (newDevices !== null) {
            const newContent: JitsiCallMemberContent = {
                devices: newDevices,
                expires_ts: Date.now() + this.STUCK_DEVICE_TIMEOUT_MS,
            };

            await this.client.sendStateEvent(
                this.roomId,
                JitsiCall.MEMBER_EVENT_TYPE,
                newContent,
                this.client.getUserId()!,
            );
        }
    }

    public async clean(): Promise<void> {
        const now = Date.now();
        const { devices: myDevices } = await this.client.getDevices();
        const deviceMap = new Map<string, IMyDevice>(myDevices.map((d) => [d.device_id, d]));

        // Clean up our member state by filtering out logged out devices,
        // inactive devices, and our own device (if we're disconnected)
        await this.updateDevices((devices) => {
            const newDevices = devices.filter((d) => {
                const device = deviceMap.get(d);
                return (
                    device?.last_seen_ts !== undefined &&
                    !(d === this.client.getDeviceId() && !this.connected) &&
                    now - device.last_seen_ts < this.STUCK_DEVICE_TIMEOUT_MS
                );
            });

            // Skip the update if the devices are unchanged
            return newDevices.length === devices.length ? null : newDevices;
        });
    }

    private async addOurDevice(): Promise<void> {
        await this.updateDevices((devices) => Array.from(new Set(devices).add(this.client.getDeviceId()!)));
    }

    private async removeOurDevice(): Promise<void> {
        await this.updateDevices((devices) => {
            const devicesSet = new Set(devices);
            devicesSet.delete(this.client.getDeviceId()!);
            return Array.from(devicesSet);
        });
    }

    public async start(): Promise<ClientWidgetApi> {
        const widgetApi = (await super.start())!;
        if (this.destroyed) return widgetApi;
        widgetApi.on(`action:${ElementWidgetActions.JoinCall}`, this.onJoin);
        widgetApi.on(`action:${ElementWidgetActions.HangupCall}`, this.onHangup);
        ActiveWidgetStore.instance.on(ActiveWidgetStoreEvent.Dock, this.onDock);
        ActiveWidgetStore.instance.on(ActiveWidgetStoreEvent.Undock, this.onUndock);
        return widgetApi;
    }

    protected async performDisconnection(): Promise<void> {
        const response = waitForEvent(
            this.widgetApi!,
            `action:${ElementWidgetActions.HangupCall}`,
            (ev: CustomEvent<IWidgetApiRequest>) => {
                ev.preventDefault();
                this.widgetApi!.transport.reply(ev.detail, {}); // ack
                return true;
            },
        );
        const request = this.widgetApi!.transport.send(ElementWidgetActions.HangupCall, {});
        try {
            await Promise.all([request, response]);
        } catch (e) {
            throw new Error(`Failed to hangup call in room ${this.roomId}: ${e}`);
        }
    }

    public close(): void {
        this.widgetApi!.off(`action:${ElementWidgetActions.JoinCall}`, this.onJoin);
        this.widgetApi!.off(`action:${ElementWidgetActions.HangupCall}`, this.onHangup);
        ActiveWidgetStore.instance.off(ActiveWidgetStoreEvent.Dock, this.onDock);
        ActiveWidgetStore.instance.off(ActiveWidgetStoreEvent.Undock, this.onUndock);
        super.close();
    }

    public destroy(): void {
        this.room.off(RoomStateEvent.Update, this.onRoomState);
        this.off(CallEvent.ConnectionState, this.onConnectionState);
        if (this.participantsExpirationTimer !== null) {
            clearTimeout(this.participantsExpirationTimer);
            this.participantsExpirationTimer = null;
        }
        if (this.resendDevicesTimer !== null) {
            clearInterval(this.resendDevicesTimer);
            this.resendDevicesTimer = null;
        }

        super.destroy();
    }

    private readonly onRoomState = (): void => this.updateParticipants();

    private readonly onConnectionState = async (state: ConnectionState, prevState: ConnectionState): Promise<void> => {
        if (state === ConnectionState.Connected && !isConnected(prevState)) {
            this.updateParticipants(); // Local echo

            // Tell others that we're connected, by adding our device to room state
            await this.addOurDevice();
            // Re-add this device every so often so our video member event doesn't become stale
            this.resendDevicesTimer = window.setInterval(
                async (): Promise<void> => {
                    logger.debug(`Resending video member event for ${this.roomId}`);
                    await this.addOurDevice();
                },
                (this.STUCK_DEVICE_TIMEOUT_MS * 3) / 4,
            );
        } else if (state === ConnectionState.Disconnected && isConnected(prevState)) {
            this.updateParticipants(); // Local echo

            if (this.resendDevicesTimer !== null) {
                clearInterval(this.resendDevicesTimer);
                this.resendDevicesTimer = null;
            }
            // Tell others that we're disconnected, by removing our device from room state
            await this.removeOurDevice();
        }
    };

    private readonly onDock = async (): Promise<void> => {
        // The widget is no longer a PiP, so let's restore the default layout
        await this.widgetApi!.transport.send(ElementWidgetActions.TileLayout, {});
    };

    private readonly onUndock = async (): Promise<void> => {
        // The widget has become a PiP, so let's switch Jitsi to spotlight mode
        // to only show the active speaker and economize on space
        await this.widgetApi!.transport.send(ElementWidgetActions.SpotlightLayout, {});
    };

    private readonly onJoin = (ev: CustomEvent<IWidgetApiRequest>): void => {
        ev.preventDefault();
        this.widgetApi!.transport.reply(ev.detail, {}); // ack
        this.setConnected();
    };

    private readonly onHangup = async (ev: CustomEvent<IWidgetApiRequest>): Promise<void> => {
        // If we're already in the middle of a client-initiated disconnection,
        // ignore the event
        if (this.connectionState === ConnectionState.Disconnecting) return;

        ev.preventDefault();
        this.widgetApi!.transport.reply(ev.detail, {}); // ack
        this.setDisconnected();
        if (!isVideoRoom(this.room)) this.close();
    };
}

export enum ElementCallIntent {
    StartCall = "start_call",
    JoinExisting = "join_existing",
    StartCallVoice = "start_call_voice",
    JoinExistingVoice = "join_existing_voice",
    StartCallDM = "start_call_dm",
    StartCallDMVoice = "start_call_dm_voice",
    JoinExistingDM = "join_existing_dm",
    JoinExistingDMVoice = "join_existing_dm_voice",
}

/**
 * Parameters to be passed during widget creation.
 * These parameters are hints only, and may not be accepted by the implementation.
 */
export interface WidgetGenerationParameters {
    /**
     * Skip showing the lobby screen of a call.
     */
    skipLobby?: boolean;
    /**
     * Does the user intent to start a voice call?
     */
    voiceOnly?: boolean;
    /**
     * Whether the user joins by answering the call's ring. Nobody is rung back then, not even when the caller has
     * just hung up.
     */
    answering?: boolean;
}

/**
 * A group call using MSC3401 and Element Call as a backend.
 * (somewhat cheekily named)
 */
export class ElementCall extends Call {
    public readonly STUCK_DEVICE_TIMEOUT_MS = 1000 * 60 * 60; // 1 hour

    private terminationTimer?: number;

    public get presented(): boolean {
        return super.presented;
    }
    public set presented(value: boolean) {
        super.presented = value;
        this.checkDestroy();
    }

    public widgetGenerationParameters: WidgetGenerationParameters = {};

    /**
     * Whether Element Call is rendered as an in-process React component (`feature_element_call_react`)
     * rather than as a widget in an iframe. The widget still exists as the call's identity in either case.
     */
    public static get usesReactComponent(): boolean {
        return SettingsStore.getValue("feature_element_call_react");
    }

    /**
     * Resolves once the React component has told us it is ready (`HostBridge.contentLoaded`). Reset
     * whenever the call is closed, so that a later `start()` waits for a fresh component.
     */
    private ready = Promise.withResolvers<void>();

    /**
     * The mounted React component, for what Element Web asks of it (to hang up); null while none is
     * mounted. The counterpart of `widgetApi` on the iframe embedding, registered by the host bridge.
     */
    private componentHandle: ElementCallHandle | null = null;
    private _soundboardTransport: SoundboardTransport | null = null;

    /** Real-time playback signaling supplied by the mounted call engine. */
    public get soundboardTransport(): SoundboardTransport | null {
        return this._soundboardTransport;
    }

    /** Bind or release the call engine's data channel independently of Matrix timeline sends. */
    public handleSoundboardTransport(transport: SoundboardTransport | null): void {
        if (this.destroyed || this._soundboardTransport === transport) return;
        this._soundboardTransport = transport;
        this.emit(CallEvent.SoundboardTransport);
    }

    private _remotePlayTransport: RemotePlayTransport | null = null;

    /** Remote play's controller packets and announcements, supplied by the mounted call engine while connected. */
    public get remotePlayTransport(): RemotePlayTransport | null {
        return this._remotePlayTransport;
    }

    public handleRemotePlayTransport(transport: RemotePlayTransport | null): void {
        if (this.destroyed || this._remotePlayTransport === transport) return;
        this._remotePlayTransport = transport;
        this.emit(CallEvent.RemotePlayTransport);
    }
    private stopFollowingVoiceSettings?: () => void;
    private _connectionStats = emptyCallConnectionStats("disconnected");
    /**
     * The join cue is held until our media connection is up, as Discord's is. Our audio is encrypted from the join on
     * and others decrypt it once our membership reaches them, which on a distant homeserver can be a moment later.
     */
    private joinCuePending = false;
    /**
     * Whether media has connected since the call was last joined. Until it has, the component's "disconnected"
     * only means its call session has not started yet, not that a connection was lost.
     */
    private mediaConnectedSinceJoin = false;

    /** Real media transport health, separately from joining the Matrix call. */
    public get connectionStats(): CallConnectionStats {
        return this._connectionStats;
    }

    /** Receives validated media measurements from the embedded call, without changing call membership. */
    public handleConnectionStats(stats: unknown): void {
        if (!isCallConnectionStats(stats)) return;
        // The component notifies us that we joined before its call session starts, and reports that session as
        // disconnected meanwhile. Keep showing the join as in progress rather than briefly reporting a lost call.
        const joining = this.connected && !this.mediaConnectedSinceJoin && stats.state === "disconnected";
        this.setConnectionStats(joining ? emptyCallConnectionStats("connecting") : stats);
    }

    private setConnectionStats(stats: CallConnectionStats): void {
        if (this.destroyed) return;
        if (stats.state === "connected") this.mediaConnectedSinceJoin = true;
        const previous = this._connectionStats;
        if (
            previous.state === stats.state &&
            previous.quality === stats.quality &&
            previous.rttMs === stats.rttMs &&
            previous.averageRttMs === stats.averageRttMs &&
            previous.outboundPacketLossPercent === stats.outboundPacketLossPercent &&
            previous.history.length === stats.history.length &&
            previous.history.every((value, index) => value === stats.history[index])
        ) {
            return;
        }
        this._connectionStats = { ...stats, history: [...stats.history] };
        this.emit(CallEvent.ConnectionStats, this._connectionStats);
        // A join being abandoned is still acknowledged by the media layer; that is no moment for a join sound.
        const leaving = this.localLeavePending || this.connectionState !== ConnectionState.Connected;
        if (this.joinCuePending && stats.state === "connected" && !leaving) {
            this.joinCuePending = false;
            void playDesktopVoiceSound("join");
        }
    }

    /**
     * Registers (or, with null, forgets) the mounted React component's handle. Stable, so that it can be
     * the component's `ref` directly: React then only clears it when the component actually unmounts, not
     * when a tile that shows the call is replaced by another.
     */
    public readonly setComponentHandle = (handle: ElementCallHandle | null): void => {
        if (handle !== this.componentHandle) {
            this.mediaConnectedSinceJoin = false;
            this.setConnectionStats(emptyCallConnectionStats(handle ? "connecting" : "disconnected"));
        }
        this.componentHandle = handle;
        // The desktop shell's voice settings follow the component for as long as it is mounted.
        this.stopFollowingVoiceSettings?.();
        this.stopFollowingVoiceSettings = handle ? DesktopVoicePipeline.instance.attach(handle) : undefined;
        if (!handle) {
            this.speakingUserIds = new Set();
            this.handleScreenShare(NO_SCREEN_SHARE);
            this.handleVoiceStates([]);
        }
    };

    /**
     * What the React component is rendered with, see {@link computeCallOptions}: decided once per call,
     * like the widget URL is, since Element Call reconnects on any change to them. Reset when the call is
     * closed, so that the next call in the room (say, joining one that has since started) decides afresh.
     */
    private frozenComponentOptions: { intent?: UserIntent; config: ElementCallConfiguration } | null = null;
    private componentNeedsRestart = false;
    private _componentGeneration = 0;

    /** Changes only when an explicit start must replace a retained post-call lobby. */
    public get componentGeneration(): number {
        return this._componentGeneration;
    }

    public get componentOptions(): { intent?: UserIntent; config: ElementCallConfiguration } {
        this.frozenComponentOptions ??= this.getCallOptions();
        return this.frozenComponentOptions;
    }

    /**
     * The intent-related decisions for a call in a room: what the user asked for, plus the lobby
     * behaviour Element Web wants to force. Feeds {@link computeCallOptions}.
     */
    private static getRoomIntent(
        client: MatrixClient,
        roomId: string,
        { voiceOnly, skipLobby: askedToSkipLobby }: WidgetGenerationParameters,
    ): { intent?: ElementCallIntent; returnToLobby?: boolean; skipLobby?: boolean } {
        const room = client.getRoom(roomId);
        if (!room) {
            // If the room isn't known then skip setting an intent.
            return {};
        } else if (isVideoRoom(room)) {
            return {
                // Video rooms already exist, so just treat as if we're joining a group call.
                intent:
                    voiceOnly || (room.isCallRoom() && SettingsStore.getValue("feature_desktop_shell"))
                        ? ElementCallIntent.JoinExistingVoice
                        : ElementCallIntent.JoinExisting,
                // Video rooms should always return to lobby.
                returnToLobby: true,
                // Selecting a desktop voice channel is the explicit action to join it, unless the user asked to
                // see their camera in the lobby first. Joining to do something there, such as to watch someone's
                // stream, still joins straight away.
                skipLobby:
                    room.isCallRoom() &&
                    SettingsStore.getValue("feature_desktop_shell") &&
                    (askedToSkipLobby === true || !SettingsStore.getValue("desktopAlwaysPreviewVideo")),
            };
        }

        const isDM = !!DMRoomMap.shared().getUserIdForRoomId(room.roomId);
        const hasCallStarted = client.matrixRTC.getRoomSession(room).memberships.length > 0;
        if (isDM) {
            if (hasCallStarted) {
                return { intent: voiceOnly ? ElementCallIntent.JoinExistingDMVoice : ElementCallIntent.JoinExistingDM };
            }
            return { intent: voiceOnly ? ElementCallIntent.StartCallDMVoice : ElementCallIntent.StartCallDM };
        }
        if (hasCallStarted) {
            return { intent: voiceOnly ? ElementCallIntent.JoinExistingVoice : ElementCallIntent.JoinExisting };
        }
        return { intent: voiceOnly ? ElementCallIntent.StartCallVoice : ElementCallIntent.StartCall };
    }

    /**
     * What to run Element Call with for a call in a room: the user's intent and Element Web's overrides
     * on top of the defaults that intent implies. This is the single place the decisions are made for
     * both embeddings: `generateWidgetUrl` serialises the result into URL parameters, and
     * `WrappedElementCallComponent` passes it to the React component as props.
     */
    private static computeCallOptions(
        client: MatrixClient,
        roomId: string,
        opts: WidgetGenerationParameters,
    ): { intent?: UserIntent; config: ElementCallConfiguration } {
        const { intent, returnToLobby, skipLobby } = ElementCall.getRoomIntent(client, roomId, opts);
        const config: ElementCallConfiguration = {
            // on EW we do not want the gradient EC background.
            background: BackgroundStyle.Solid,
            allowIceFallback: !!SettingsStore.getValue("fallbackICEServerAllowed"),
            echoCancellation: SettingsStore.getValue("webrtc_audio_echoCancellation"),
            noiseSuppression: SettingsStore.getValue("webrtc_audio_noiseSuppression"),
        };
        if (returnToLobby !== undefined) config.returnToLobby = returnToLobby;
        // Joining a voice channel announces nothing, as on Discord: Element Call would otherwise post a notification
        // mentioning the whole room each time someone starts its call. Conversations still ring.
        if (SettingsStore.getValue("feature_desktop_shell") && client.getRoom(roomId)?.isCallRoom()) {
            config.sendNotificationType = undefined;
        }
        if (ElementCall.ringsFromHost(client, roomId)) {
            // Aether rings the other people itself (see DmCallRinger), so Element Call neither rings nor waits for
            // an answer. As on Discord, nobody is taken out of a conversation call because the others left it or did
            // not answer: they stay until they hang up.
            config.sendNotificationType = undefined;
            config.waitForCallPickup = false;
            config.autoLeaveWhenOthersLeft = false;
        }
        // The room's rule (e.g. video rooms never skip the lobby) wins over what the caller asked for.
        const effectiveSkipLobby = skipLobby ?? opts.skipLobby;
        if (typeof effectiveSkipLobby === "boolean") config.skipLobby = effectiveSkipLobby;
        // Conversation calls join without a lobby, as Element Call's intents for them do. Saying so here makes every
        // way in (the header, the timeline's Join, answering) a join that Aether follows and rings from.
        if (ElementCall.ringsFromHost(client, roomId)) config.skipLobby = true;
        // Element Web's intents use the same string values as Element Call's UserIntent.
        return { intent: intent as string as UserIntent | undefined, config };
    }

    /**
     * The language and fonts Element Web is showing, for the widget URL. The React component has no say
     * in these (it is bundled with English only and inherits the host page's fonts), so they are not part
     * of {@link computeCallOptions}.
     */
    private static getTextParameters(): { lang: string; fontScale: number; fonts: string[] } {
        const fonts = SettingsStore.getValue("useSystemFont")
            ? SettingsStore.getValue("systemFont")
                  .split(",")
                  .map((font) => {
                      // Strip whitespace and quotes
                      font = font.trim();
                      if (font.startsWith('"') && font.endsWith('"')) font = font.slice(1, -1);
                      return font;
                  })
            : [];
        return {
            lang: getCurrentLanguage().replace("_", "-"),
            fontScale: FontWatcher.getRootFontSize() / FontWatcher.getBrowserDefaultFontSize(),
            fonts,
        };
    }

    /**
     * What to render Element Call's React component with for this call, see {@link computeCallOptions}.
     */
    public getCallOptions(): { intent?: UserIntent; config: ElementCallConfiguration } {
        return ElementCall.computeCallOptions(this.client, this.roomId, this.widgetGenerationParameters);
    }

    /**
     * Deployment-wide configuration for Element Call's React component (`initializeElementCall`): the
     * React-component counterpart of `appendAnalyticsParams` and the `rageshakeSubmitUrl` URL param,
     * with the same consent gating.
     *
     * @param transports - The MatrixRTC transports Element Web knows about
     *   (`CallStore.getConfiguredRTCTransports()`). The component itself only looks at the
     *   `/rtc/transports` endpoint, not at `.well-known`'s `org.matrix.msc4143.rtc_foci`, so the first
     *   LiveKit transport is passed along as its configured `livekit_service_url`.
     */
    public static getConfigOptions(transports: Transport[] = []): ConfigOptions {
        const options: ConfigOptions = {
            // Bound stale memberships after a crash on homeservers without delayed events.
            matrix_rtc_session: { membership_event_expiry_ms: 5 * 60_000 },
        };
        const mediaQuality = SdkConfig.get("element_call")?.media_quality;
        if (mediaQuality) {
            const limits = getScreenSharePolicyLimits();
            options.media_quality = {
                screen_share: {
                    max_resolution: limits.maxResolutionHeight ?? undefined,
                    max_framerate: limits.maxFrameRate ?? undefined,
                    max_bitrate: limits.maxBitrate ?? undefined,
                },
            };
        }

        const livekitTransport = transports.find(
            (t): t is Transport & { livekit_service_url: string } =>
                t.type === "livekit" && typeof t.livekit_service_url === "string",
        );
        if (livekitTransport) {
            options.livekit = { livekit_service_url: livekitTransport.livekit_service_url };
        }

        const rageshakeSubmitUrl = SdkConfig.get("bug_report_endpoint_url");
        if (rageshakeSubmitUrl && rageshakeSubmitUrl !== BugReportEndpointURLLocal) {
            options.rageshake = { submit_url: rageshakeSubmitUrl };
        }

        const posthogConfig = SdkConfig.get("posthog");
        if (
            posthogConfig?.project_api_key &&
            posthogConfig?.api_host &&
            PosthogAnalytics.instance.getAnonymity() !== Anonymity.Disabled
        ) {
            options.posthog = { api_key: posthogConfig.project_api_key, api_host: posthogConfig.api_host };
            // We gate passing sentry behind analytics consent as EC shares data automatically without user-consent,
            // unlike EW where data is shared upon an intentional user action (rageshake).
            const sentryConfig = SdkConfig.get("sentry");
            if (sentryConfig?.dsn) {
                options.sentry = { DSN: sentryConfig.dsn, environment: sentryConfig.environment ?? "" };
            }
        }
        return options;
    }

    /**
     * Calculate the correct analytics parameters for an Element Call room. Paarameters
     * will be applied to the `params` instance.
     *
     * @param params Existing URL parameters
     * @param client The current client.
     */
    private static appendAnalyticsParams(params: URLSearchParams, client: MatrixClient): void {
        const posthogConfig = SdkConfig.get("posthog");
        if (
            !posthogConfig?.project_api_key ||
            !posthogConfig?.api_host ||
            PosthogAnalytics.instance.getAnonymity() === Anonymity.Disabled
        ) {
            return;
        }

        const accountAnalyticsData = client.getAccountData(PosthogAnalytics.ANALYTICS_EVENT_TYPE)?.getContent();
        // The analyticsID is passed directly to element call (EC) since this codepath is only for EC and no other widget.
        // We really don't want the same analyticID's for the EC and EW posthog instances (Data on posthog should be limited/anonymized as much as possible).
        // This is prohibited in EC where a hashed version of the analyticsID is used for the actual posthog identification.
        // We can pass the raw EW analyticsID here since we need to trust EC with not sending sensitive data to posthog (EC has access to more sensible data than the analyticsID e.g. the username)
        const analyticsID: string = accountAnalyticsData?.pseudonymousAnalyticsOptIn ? accountAnalyticsData?.id : "";

        params.append("posthogUserId", analyticsID);
        params.append("posthogApiHost", posthogConfig.api_host);
        params.append("posthogApiKey", posthogConfig.project_api_key);

        // We gate passing sentry behind analytics consent as EC shares data automatically without user-consent,
        // unlike EW where data is shared upon an intentional user action (rageshake).
        const sentryConfig = SdkConfig.get("sentry");
        if (sentryConfig?.dsn) {
            params.append("sentryDsn", sentryConfig.dsn);
            params.append("sentryEnvironment", sentryConfig.environment ?? "");
        }
    }

    /**
     * Generate the correct Element Call widget URL for creating or joining a call in this room.
     * Unless `Developer.elementCallUrl` is set, the widget will use the embedded Element Call package.
     *
     * @param client
     * @param roomId
     * @param opts
     * @returns
     */
    private static generateWidgetUrl(client: MatrixClient, roomId: string, opts: WidgetGenerationParameters = {}): URL {
        const elementCallUrlOverride = SettingsStore.getValue("Developer.elementCallUrl");
        const url = elementCallUrlOverride
            ? new URL(elementCallUrlOverride)
            : // this strips hash fragment from baseUrl. The bundled copy is addressed by directory rather
              // than by its `index.html`: it references its chunks relatively, and a static host that
              // strips `.html` (Netlify, and the `serve` our Playwright suite runs against) would redirect
              // to the extensionless path, against which those chunks resolve a directory too high.
              new URL("./widgets/element-call/", window.location.href);

        const { intent, config } = ElementCall.computeCallOptions(client, roomId, opts);
        const { lang, fontScale, fonts } = ElementCall.getTextParameters();

        // Splice together the Element Call URL for this call
        // Parameters can be found in https://github.com/element-hq/element-call/blob/livekit/src/UrlParams.ts.
        const params = new URLSearchParams({
            userId: client.getUserId()!,
            deviceId: client.getDeviceId()!,
            roomId: roomId,
            baseUrl: client.baseUrl,
            lang,
            fontScale: fontScale.toString(),
            // The React component is given the theme as a live prop instead.
            theme: "$org.matrix.msc2873.client_theme",
            background: config.background!,
        });

        if (intent !== undefined) params.append("intent", intent);
        if (config.returnToLobby !== undefined) params.append("returnToLobby", config.returnToLobby.toString());
        if (config.skipLobby !== undefined) params.append("skipLobby", config.skipLobby.toString());

        const rageshakeSubmitUrl = SdkConfig.get("bug_report_endpoint_url");
        if (rageshakeSubmitUrl && rageshakeSubmitUrl !== BugReportEndpointURLLocal) {
            params.append("rageshakeSubmitUrl", rageshakeSubmitUrl);
        }

        if (config.allowIceFallback) {
            params.append("allowIceFallback", "true");
        }

        // the defaults are true, so only set if false
        if (!config.echoCancellation) params.append("echoCancellation", "false");
        if (!config.noiseSuppression) params.append("noiseSuppression", "false");

        // Set custom fonts
        fonts.forEach((font) => params.append("font", font));
        this.appendAnalyticsParams(params, client);

        const replacedUrl = params.toString().replace(/%24/g, "$");
        url.hash = `#?${replacedUrl}`;
        return url;
    }

    // Creates a new widget if there isn't any widget of typ Call in this room.
    private static createOrGetCallWidget(roomId: string, client: MatrixClient): IApp {
        const ecWidget = WidgetStore.instance.getApps(roomId).find((app) => WidgetType.CALL.matches(app.type));
        if (ecWidget) return ecWidget;

        // To use Element Call without touching room state, we create a virtual
        // widget (one that doesn't have a corresponding state event)
        const url = ElementCall.generateWidgetUrl(client, roomId);
        return WidgetStore.instance.addVirtualWidget(
            {
                id: secureRandomString(24), // So that it's globally unique
                creatorUserId: client.getUserId()!,
                name: SdkConfig.get("element_call").brand ?? DEFAULTS.element_call.brand,
                type: WidgetType.CALL.preferred,
                url: url.toString(),
                waitForIframeLoad: false,
            },
            roomId,
        );
    }

    private constructor(
        public session: MatrixRTCSession,
        widget: IApp,
        client: MatrixClient,
    ) {
        super(widget, client, session.getConsensusCallIntent() === "audio" ? CallType.Voice : CallType.Video);

        this.session.on(MatrixRTCSessionEvent.MembershipsChanged, this.onMembershipChanged);
        this.client.matrixRTC.on(MatrixRTCSessionManagerEvents.SessionEnded, this.checkDestroy);
        this.updateParticipants();
        this.checkOwnLeftover();
        // Someone in the call is only listed once their membership of the room is known, which sync may not have sent.
        this.memberLoader = new CallMemberLoader(
            client,
            this.room,
            () => this.session.ensureRecalculateSessionMembers(),
            this.onParticipantsKnownChanged,
        );
        this.lastParticipantsKnown = this.participantsKnown;
        this.memberLoader.check();
        if (!this.session.aetherInitialMembershipKnown) {
            void this.session.initialMembershipCalculated.finally(this.onParticipantsKnownChanged);
        }
        // Voice channels list who is in them, muted and deafened included, for people who have not joined.
        if (isVideoRoom(this.room)) this.voiceStatePublisher = new VoiceStatePublisher(this, this.room, client);
    }

    private voiceStatePublisher?: VoiceStatePublisher;
    private readonly memberLoader: CallMemberLoader;
    private lastParticipantsKnown?: boolean;

    public get participantsKnown(): boolean {
        return this.session.aetherInitialMembershipKnown && !this.memberLoader.loading;
    }

    private readonly onParticipantsKnownChanged = (): void => {
        if (this.destroyed) return;
        const known = this.participantsKnown;
        if (known === this.lastParticipantsKnown) return;
        this.lastParticipantsKnown = known;
        this.emit(CallEvent.ParticipantsKnown, known);
    };

    public static get(room: Room, voiceOnly?: boolean): ElementCall | null {
        const apps = WidgetStore.instance.getApps(room.roomId);
        const hasEcWidget = apps.some((app) => WidgetType.CALL.matches(app.type));
        const session = room.client.matrixRTC.getRoomSession(room);

        // A call is present if we
        // - have a widget: This means the create function was called.
        // - or there is a running session where we have not yet created a widget for.
        // - or this is a call room. Then we also always want to show a call.
        if (hasEcWidget || session.memberships.length !== 0 || room.isCallRoom()) {
            // create a widget for the case we are joining a running call and don't have on yet.
            const availableOrCreatedWidget = ElementCall.createOrGetCallWidget(room.roomId, room.client);
            return new ElementCall(session, availableOrCreatedWidget, room.client);
        }

        return null;
    }

    public static create(room: Room): void {
        ElementCall.createOrGetCallWidget(room.roomId, room.client);
    }

    /**
     * Whether the desktop shell rings the other people of this room's call itself, rather than Element Call: for
     * direct conversations, where joining through the React component sets {@link joinRequested}.
     */
    private static ringsFromHost(client: MatrixClient, roomId: string): boolean {
        const room = client.getRoom(roomId);
        return (
            !!room &&
            !isVideoRoom(room) &&
            SettingsStore.getValue("feature_desktop_shell") &&
            ElementCall.usesReactComponent &&
            !SettingsStore.getValue("Developer.elementCallMockComponent") &&
            !!DMRoomMap.shared()?.getUserIdForRoomId(roomId)
        );
    }

    private ringer?: DmCallRinger;
    /** Whether the current join answers the call's ring, see {@link WidgetGenerationParameters.answering}. */
    private answering = false;

    /**
     * How the ringing of the other people goes in a conversation call this device joined, or undefined where Aether
     * does not ring them itself (Element Call then reports it).
     */
    public get outgoingRing(): DmRingState | undefined {
        return this.ringer?.state;
    }

    /** Rings the people who are not in this conversation call again, after they declined or did not answer. */
    public ringAgain(): void {
        this.ringer?.ringAgain();
    }

    private static readonly NOBODY: ReadonlySet<string> = new Set();

    /**
     * People with a membership in this conversation call that never brought a media connection: most likely left
     * over from an app that closed or lost its connection. They are shown as not in the call, and rung.
     */
    public get absentUsers(): ReadonlySet<string> {
        return this.ringer?.absent ?? ElementCall.NOBODY;
    }

    /**
     * Whether someone who just left this call did so on purpose: the participation of theirs that went last said
     * farewell as it left (Aether's call farewell). Others' memberships also disappear when their connection drops and
     * comes back, which this tells apart, also after an earlier farewell of theirs. Clients that do not say farewell
     * are never reported as leaving on purpose.
     */
    public leftOnPurpose(userId: string): boolean {
        return this.session.aetherLeftOnPurpose(userId);
    }

    /**
     * Who has a membership but no media connection, and who has one, while this device's media connection is up; null
     * while it is not (see DmCallRinger.reportWaitingForMedia).
     */
    public reportWaitingForMedia(waiting: ReadonlySet<string> | null, withMedia?: ReadonlySet<string>): void {
        this.ringer?.reportWaitingForMedia(waiting, withMedia);
    }

    /** The ringing, or who is absent from the call, changed (see DmCallRinger). */
    private readonly onRingChanged = (): void => {
        this.emit(CallEvent.OutgoingRing, this.ringer?.state ?? null);
    };

    private startRinging(): void {
        if (!ElementCall.ringsFromHost(this.client, this.roomId)) return;
        if (!this.ringer) {
            this.ringer = new DmCallRinger(this.client, this.room, this.session);
            this.ringer.on(DmCallRingerEvent.State, this.onRingChanged);
            this.ringer.on(DmCallRingerEvent.Absent, this.onRingChanged);
        }
        const { config } = this.componentOptions;
        const voiceOnly = config.callIntent === "audio" || this.widgetGenerationParameters.voiceOnly;
        this.ringer.start(voiceOnly ? "audio" : "video", !this.answering);
    }

    private desktopDisconnect?: Promise<void>;
    private localLeavePending = false;
    private _joinRequested = false;
    /** Whether the leave cue has already been played for the current leave. */
    private leaveCuePlayed = false;

    /**
     * Whether the user has asked to be in this call: from the click that joins it until they leave it. The
     * sidebar, the voice channel and the stage show the call from that moment, as joining, rather than waiting
     * for Element Call to report that it joined, which takes at least a round trip to the call service.
     */
    public get joinRequested(): boolean {
        return this._joinRequested;
    }

    /** Marks the call as asked for, or no longer, and tells listeners; see {@link joinRequested}. */
    public setJoinRequested(requested: boolean): void {
        if (this._joinRequested === requested) return;
        this._joinRequested = requested;
        // Joining again is no longer leaving: the last leave would otherwise hide the call until it reports joined.
        if (requested) this.setLocalLeavePending(false);
        this.emit(CallEvent.JoinRequested, requested);
        if (requested) {
            this.startRinging();
            this.joinSessionEarly();
        } else {
            this.ringer?.stop();
        }
    }

    /**
     * A join that skips the lobby sends the user's call membership at once, rather than once Element Call has mounted
     * and fetched the call service's token: others see the user that much sooner, and Element Call's own join then
     * finds the session joined. It starts once the join is on screen: joining makes and encrypts our media key, work
     * that would otherwise hold up that frame. The mock component has no call session to join.
     */
    private joinSessionEarly(): void {
        if (!ElementCall.usesReactComponent || SettingsStore.getValue("Developer.elementCallMockComponent")) return;
        const { intent, config } = this.componentOptions;
        const stillWanted = (): boolean => this.joinRequested && !this.destroyed;
        afterNextPaint(() => {
            if (!stillWanted()) return;
            // A leftover membership being removed shares our membership's state key: the join is sent after it, so
            // the removal cannot land on top of it.
            void (this.ownLeftoverRemoval ?? Promise.resolve())
                .then(() => {
                    if (!stillWanted()) return;
                    return joinElementCallEarly(this.client, this.roomId, { intent, config, stillWanted });
                })
                .catch((error) => logger.warn("Could not join the call session early", error));
        });
    }

    /** Leaves the call session if it is still joined, as one joined early is when Element Call never took it over. */
    private leaveSession(): void {
        const room = this.client.getRoom(this.roomId);
        const session = room && this.client.matrixRTC?.getRoomSession(room);
        if (!session?.isJoined()) return;
        Promise.resolve(session.leave(1000)).catch((error) => logger.warn("Could not leave the call session", error));
    }

    /** Whether the desktop UI should already show this device as having left. */
    public get locallyLeaving(): boolean {
        return this.localLeavePending;
    }

    /** Echo an explicit leave locally while the engine and server finish disconnecting. */
    public setLocalLeavePending(pending: boolean): void {
        if (this.localLeavePending === pending) return;
        this.localLeavePending = pending;
        this.updateParticipants();
    }

    /** Dismiss desktop calls even if their media engine has already stopped or cannot acknowledge hangup. */
    public override async disconnect(): Promise<void> {
        if (!ElementCall.usesReactComponent || !SettingsStore.getValue("feature_desktop_shell")) {
            return super.disconnect();
        }
        if (this.desktopDisconnect) return this.desktopDisconnect;
        // The others hear of it first: the call's own leave reaches the session only once the engine has handled the
        // hangup, and by then its farewell may not make it out of the media room before it closes.
        this.session.aetherSayBye();
        // Leaving is local: the cue answers the click, before the rest of the app and the engine catch up.
        this.playLeaveCue();
        this.setLocalLeavePending(true);
        this.setJoinRequested(false);
        this.desktopDisconnect = (async () => {
            try {
                if (this.connected) {
                    this.connectionState = ConnectionState.Disconnecting;
                    await this.requestHangUpFromReactComponent();
                }
            } catch (error) {
                // Release the retained call even when its engine can no longer acknowledge leaving.
                logger.warn("Closing an unresponsive desktop call", error);
            } finally {
                // Element Call leaves the session it ran; one joined early without it is left here.
                this.leaveSession();
                this.setDisconnected();
                this.close();
                ActiveWidgetStore.instance.destroyPersistentWidget(this.widget.id, this.widget.roomId);
            }
        })();
        try {
            await this.desktopDisconnect;
        } finally {
            this.desktopDisconnect = undefined;
        }
    }

    public async start(widgetGenerationParameters: WidgetGenerationParameters = {}): Promise<ClientWidgetApi | null> {
        // Some parameters may only be set once the user has chosen to interact with the call, so they are
        // merged in at this point in case any of them have changed.
        const { answering, ...parameters } = widgetGenerationParameters;
        this.widgetGenerationParameters = { ...this.widgetGenerationParameters, ...parameters };
        this.answering = answering === true;

        if (ElementCall.usesReactComponent) {
            // A lobby opened earlier and left without joining keeps the options it was shown with. Asking now to join
            // without the lobby, as Watch Stream does, decides them afresh and shows the call anew.
            if (
                parameters.skipLobby === true &&
                !this.connected &&
                !this.joinRequested &&
                this.frozenComponentOptions !== null &&
                this.frozenComponentOptions.config.skipLobby !== true
            ) {
                this.frozenComponentOptions = null;
                this.componentNeedsRestart = true;
            }
            // Starting without a lobby joins straight away: show the call as joining from now on.
            if (SettingsStore.getValue("feature_desktop_shell") && this.componentOptions.config.skipLobby === true) {
                this.setJoinRequested(true);
            }
            if (this.componentNeedsRestart && this.componentHandle) {
                this.componentNeedsRestart = false;
                this.frozenComponentOptions = null;
                this._componentGeneration++;
                this.emit(CallEvent.ComponentRestart);
            } else if (this.componentNeedsRestart) {
                // Nothing is mounted, so the component mounted next reads these options; restarting that one on a
                // later start() would interrupt the join it is making.
                this.componentNeedsRestart = false;
            }
            // No iframe, no widget messaging: the React component reports readiness via the host bridge.
            await this.waitForReactComponent();
            return null;
        }

        this.widget.url = ElementCall.generateWidgetUrl(
            this.client,
            this.roomId,
            this.widgetGenerationParameters,
        ).toString();
        const widgetApi = (await super.start())!;
        if (this.destroyed) return widgetApi;
        widgetApi.on(`action:${ElementWidgetActions.JoinCall}`, this.onJoin);
        widgetApi.on(`action:${ElementWidgetActions.HangupCall}`, this.onHangup);
        widgetApi.on(`action:${ElementWidgetActions.Close}`, this.onClose);
        widgetApi.on(`action:${ElementWidgetActions.DeviceMute}`, this.onDeviceMute);
        return widgetApi;
    }

    /**
     * Waits for the mounted React component to report `contentLoaded`, with the same timeout the widget
     * path applies while waiting for widget messaging.
     */
    private async waitForReactComponent(): Promise<void> {
        let timer: number | undefined;
        const timedOut = new Promise<never>((_, reject) => {
            timer = window.setTimeout(
                () => reject(new Error(`Element Call component for call in ${this.roomId} not ready; timed out`)),
                TIMEOUT_MS,
            );
        });
        try {
            await Promise.race([this.ready.promise, timedOut]);
            logger.debug(`Element Call component for ${this.roomId} now ready`);
        } catch (e) {
            logger.debug(`Waiting for call component failed: ${e}`);
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Asks the mounted React component to leave the call and waits for it to acknowledge.
     */
    private async requestHangUpFromReactComponent(): Promise<void> {
        if (this.componentHandle === null) {
            throw new Error(`Failed to hangup call in room ${this.roomId}: no Element Call component is mounted`);
        }
        let timer: number | undefined;
        const timedOut = new Promise<never>((_, reject) => {
            timer = window.setTimeout(
                () => reject(new Error(`Failed to hangup call in room ${this.roomId}: timed out`)),
                TIMEOUT_MS,
            );
        });
        try {
            // Resolves once the component has left; rejects if nothing in it can hang up (no call running)
            await Promise.race([this.componentHandle.hangUp(), timedOut]);
        } catch (e) {
            throw new Error(`Failed to hangup call in room ${this.roomId}: ${e}`);
        } finally {
            clearTimeout(timer);
        }
    }

    protected async performDisconnection(): Promise<void> {
        if (ElementCall.usesReactComponent) return this.requestHangUpFromReactComponent();

        const response = waitForEvent(
            this.widgetApi!,
            `action:${ElementWidgetActions.HangupCall}`,
            (ev: CustomEvent<IWidgetApiRequest>) => {
                ev.preventDefault();
                this.widgetApi!.transport.reply(ev.detail, {}); // ack
                return true;
            },
        );
        const request = this.widgetApi!.transport.send(ElementWidgetActions.HangupCall, {});
        try {
            await Promise.all([request, response]);
        } catch (e) {
            throw new Error(`Failed to hangup call in room ${this.roomId}: ${e}`);
        }
    }

    public close(): void {
        if (this.widgetApi) {
            this.widgetApi.off(`action:${ElementWidgetActions.JoinCall}`, this.onJoin);
            this.widgetApi.off(`action:${ElementWidgetActions.HangupCall}`, this.onHangup);
            this.widgetApi.off(`action:${ElementWidgetActions.Close}`, this.onClose);
            this.widgetApi.off(`action:${ElementWidgetActions.DeviceMute}`, this.onDeviceMute);
        }
        // A start() still waiting on the component should learn that the call went away, rather than hang
        // until the timeout. Usually nothing is waiting, so mark the promise as handled first: an
        // unobserved rejection would otherwise surface as an unhandled promise rejection.
        this.ready.promise.catch(() => {});
        this.ready.reject(new Error(`Element Call got closed before being ready (contentLoaded)`));
        // The UI is closing, so the React component (if any) will unmount; a later start() must wait for a new one,
        // and gets its options decided afresh.
        this.ready = Promise.withResolvers<void>();
        this.frozenComponentOptions = null;
        this.componentNeedsRestart = true;
        this._deviceMuteState = undefined;
        this.handleSoundboardTransport(null);
        this.handleRemotePlayTransport(null);
        this.setConnectionStats(emptyCallConnectionStats("disconnected"));
        this.handleScreenShare(NO_SCREEN_SHARE);
        this.handleVoiceStates([]);
        this.streamWatching.reset();
        super.close();
        // A voice call in PiP has no CallView to stop presenting it on close
        // (whether the widget asked to close or its messaging just stopped),
        // so the call would linger and its timeline tile stay "in progress"
        if (this.presented) this.presented = false;
    }

    public destroy(): void {
        // close() above may re-enter here via checkDestroy while destroying
        if (this.destroyed) return;
        this.handleSoundboardTransport(null);
        this.handleRemotePlayTransport(null);
        this.setConnectionStats(emptyCallConnectionStats("disconnected"));
        this.setJoinRequested(false);
        this.destroyed = true;

        this.componentHandle = null;
        ActiveWidgetStore.instance.destroyPersistentWidget(this.widget.id, this.widget.roomId);
        WidgetStore.instance.removeVirtualWidget(this.widget.id, this.widget.roomId);
        this.session.off(MatrixRTCSessionEvent.MembershipsChanged, this.onMembershipChanged);
        this.client.matrixRTC.off(MatrixRTCSessionManagerEvents.SessionEnded, this.checkDestroy);
        this.memberLoader.dispose();
        this.voiceStatePublisher?.dispose();
        this.ringer?.off(DmCallRingerEvent.State, this.onRingChanged);
        this.ringer?.off(DmCallRingerEvent.Absent, this.onRingChanged);
        this.ringer?.dispose();
        this.ringer = undefined;
        clearTimeout(this.ownLeftoverTimer);

        clearTimeout(this.terminationTimer);
        this.terminationTimer = undefined;
        this.streamWatching.reset();

        super.destroy();
    }

    private checkDestroy = (): void => {
        // Synced memberships can be empty while the local call is still connected.
        // Only discard an empty call once we have left it and stopped viewing it.
        if (!this.connected && this.session.memberships.length === 0 && !this.presented && !this.room.isCallRoom()) {
            this.destroy();
        }
    };

    private readonly onMembershipChanged = (): void => {
        this.updateParticipants();
        this.callType = this.session.getConsensusCallIntent() === "audio" ? CallType.Voice : CallType.Video;
        this.checkOwnLeftover();
    };

    private ownLeftoverTimer?: number;
    /** The removal of a leftover membership of this device, while it is being sent. */
    private ownLeftoverRemoval?: Promise<void>;

    /** Whether this device is in the call, joining it or leaving it. */
    private get inCallHere(): boolean {
        return (
            this.joinRequested ||
            this.connectionState !== ConnectionState.Disconnected ||
            this.session.isJoined() ||
            !!this.desktopDisconnect
        );
    }

    /**
     * A membership of this very device while this device is not in the call is left over from a call that ended
     * without leaving: the app was closed, crashed or lost its connection, and the homeserver cannot end it by itself
     * (no delayed events, as on matrix.org). Others would see us in the call until it expires, a call to us would
     * find us "already in it" and not ring, and calling them would join a call with nobody in it. It is removed as
     * soon as it is seen, after a moment to let a join or leave in progress settle.
     */
    private checkOwnLeftover(): void {
        if (this.destroyed || this.ownLeftoverTimer !== undefined) return;
        if (!SettingsStore.getValue("feature_desktop_shell") || this.inCallHere) return;
        if (!this.hasOwnDeviceMembership()) return;
        this.ownLeftoverTimer = window.setTimeout(() => {
            this.ownLeftoverTimer = undefined;
            if (this.destroyed || this.inCallHere || !this.hasOwnDeviceMembership()) return;
            logger.info(`Removing this device's leftover call membership in ${this.roomId}`);
            const removal = this.clean()
                .catch((error) => logger.warn("Could not remove a leftover call membership", error))
                .finally(() => {
                    if (this.ownLeftoverRemoval === removal) this.ownLeftoverRemoval = undefined;
                });
            this.ownLeftoverRemoval = removal;
        }, OWN_LEFTOVER_GRACE_MS);
    }

    private hasOwnDeviceMembership(): boolean {
        const userId = this.client.getUserId();
        const deviceId = this.client.getDeviceId();
        return this.session.memberships.some((m) => m.userId === userId && m.deviceId === deviceId);
    }

    private updateParticipants(): void {
        const participants = new Map<RoomMember, Set<string>>();

        for (const m of this.session.memberships) {
            if (
                this.localLeavePending &&
                m.sender === this.client.getUserId() &&
                m.deviceId === this.client.getDeviceId()
            )
                continue;
            if (!m.sender) continue;
            const member = this.room.getMember(m.sender);
            if (member) {
                if (participants.has(member)) {
                    participants.get(member)?.add(m.deviceId);
                } else {
                    participants.set(member, new Set([m.deviceId]));
                }
            }
        }

        this.participants = participants;
    }

    // The control plane, shared by both embeddings. The widget action handlers below acknowledge the
    // widget request and then call these; the React component's HostBridge calls them directly.

    /** The React component has finished loading (`HostBridge.contentLoaded`). */
    public markReady(): void {
        this.ready.resolve();
    }

    /** The user has joined the call (`HostBridge.notifyJoined` / `io.element.join`). */
    public handleJoined(): void {
        this.componentNeedsRestart = false;
        this.setLocalLeavePending(false);
        // Joining and requesting persistence are separate callbacks. Keep the mounted call alive
        // before connected listeners can navigate away, even if the persistence request is delayed.
        ActiveWidgetStore.instance.setWidgetPersistence(this.widget.id, this.widget.roomId, true);
        if (!ElementCall.usesReactComponent) this.setConnectionStats(emptyCallConnectionStats("connected"));
        else if (this.connectionStats.state === "disconnected")
            this.setConnectionStats(emptyCallConnectionStats("connecting"));
        this.setConnected();
    }

    protected override setConnected(): void {
        const wasConnected = this.connected;
        super.setConnected();
        // The call owns these cues so joining from the stage works even without a mounted account dock.
        if (wasConnected || !SettingsStore.getValue("feature_desktop_shell")) return;
        // Joining is acknowledged before media flows. The embedded call reports when it does, and the cue waits for
        // that; the widget path has no such report, so it plays straight away.
        if (ElementCall.usesReactComponent && this._connectionStats.state !== "connected") this.joinCuePending = true;
        else void playDesktopVoiceSound("join");
    }

    protected override setDisconnected(): void {
        const wasConnected = this.connected;
        if (wasConnected) this.playLeaveCue();
        this.joinCuePending = false;
        this.leaveCuePlayed = false;
        this.mediaConnectedSinceJoin = false;
        this.setJoinRequested(false);
        this.setConnectionStats(emptyCallConnectionStats("disconnected"));
        super.setDisconnected();
    }

    /**
     * Plays the leave cue once per leave, and only for a call whose join cue was heard: leaving before media
     * ever connected played no join cue, so it gets no leave cue either.
     */
    private playLeaveCue(): void {
        if (this.leaveCuePlayed || !this.connected || this.joinCuePending) return;
        if (!SettingsStore.getValue("feature_desktop_shell")) return;
        this.leaveCuePlayed = true;
        void playDesktopVoiceSound("leave");
    }

    /** The user has hung up (`HostBridge.notifyHungUp` / `im.vector.hangup`). */
    public handleHangup(): void {
        // If we're already in the middle of a client-initiated disconnection, ignore the event
        if (this.connectionState === ConnectionState.Disconnecting) return;
        this.setDisconnected();
    }

    /** Element Call wants to be dismissed (`HostBridge.close` / `io.element.close`). */
    public handleClose(): void {
        this.setDisconnected(); // Just in case the widget forgot to emit a hangup action (maybe it's in an error state)
        this.close(); // User is done with the call; tell the UI to close it
    }

    private _deviceMuteState: DeviceMuteState | undefined;

    /** The latest microphone and camera state reported by Element Call. */
    public get deviceMuteState(): DeviceMuteState | undefined {
        return this._deviceMuteState;
    }

    /** Changes devices through the mounted Element Call component, preserving its media lifecycle. */
    public setDeviceMute = async (request: DeviceMuteRequest): Promise<DeviceMuteState> => {
        if (!this.componentHandle) throw new Error("Element Call component is not ready");
        const state = await this.componentHandle.setDeviceMute(request);
        this.handleDeviceMute(state);
        return state;
    };

    /**
     * Mutes call playback using Element Call's host audio controls, and tells everyone in the call that we
     * are deafened while it is muted.
     */
    public setAudioOutputEnabled = (enabled: boolean): void => {
        const controls = (window as Window & { controls?: { setAudioEnabled: (enabled: boolean) => void } }).controls;
        if (!controls) throw new Error("Element Call audio output is not ready");
        controls.setAudioEnabled(enabled);
        this.componentHandle?.setDeafened(!enabled).catch((error) => logger.warn("Could not announce deafen", error));
        this.localDeafened = !enabled;
        this.handleVoiceStates(this.reportedVoiceStates);
    };

    /** Whether this device has silenced the call, which it knows without waiting for the call to report it. */
    private localDeafened = false;
    /** The voice states as Element Call last reported them, before our own deafen is applied. */
    private reportedVoiceStates: readonly VoiceState[] = [];
    private _voiceStates: ReadonlyMap<string, VoiceState> = NO_VOICE_STATES;

    public get voiceStates(): ReadonlyMap<string, VoiceState> {
        return this._voiceStates;
    }

    /** Element Call reports who is muted or deafened (`HostBridge.notifyVoiceStates`). */
    public handleVoiceStates(reported: readonly VoiceState[]): void {
        this.reportedVoiceStates = reported;
        // Our own deafen reaches others through the call, which may not be able to announce it, so our own row
        // follows this device directly.
        const ownUserId = this.client.getUserId();
        const states = this.localDeafened
            ? reported.map((state) => (state.userId === ownUserId ? { ...state, muted: true, deafened: true } : state))
            : reported;
        const previous = this._voiceStates;
        if (
            states.length === previous.size &&
            states.every((state) => {
                const before = previous.get(state.userId);
                return before?.muted === state.muted && before.deafened === state.deafened;
            })
        ) {
            return;
        }
        this._voiceStates = new Map(states.map((state) => [state.userId, state]));
        this.emit(CallEvent.VoiceStates, this._voiceStates);
    }

    private _screenShare: ScreenShareState = NO_SCREEN_SHARE;

    /** Whether screen sharing is possible, whether we are sharing, and who else is. */
    public get screenShare(): ScreenShareState {
        return this._screenShare;
    }

    public deviceJoinedAt(userId: string, deviceId: string): number | undefined {
        return this.session.memberships.find((m) => m.sender === userId && m.deviceId === deviceId)?.createdTs();
    }

    /** Which of the call's streams the user watches; see {@link StreamWatching}. */
    public readonly streamWatching = new StreamWatching();

    /**
     * The component's controls are in the sidebar, so it only floats while someone else's screen is
     * there to watch. The widget embedding cannot report screen shares and keeps its own controls. Aether's
     * call stage never floats: a stream the user watches floats on its own instead (see `PipContainer`).
     */
    public get floatsOffScreen(): boolean {
        if (!ElementCall.usesReactComponent) return true;
        return !this.streamWatching.presented && this._screenShare.remoteSharerIds.length > 0;
    }

    private _sharingComputer = false;

    /**
     * Whether this device shares its computer for people in the call to play and use, rather than only showing its
     * screen. Remote play reports it, so every view of the call shows the same mode.
     */
    public get sharingComputer(): boolean {
        return this._sharingComputer;
    }

    public setSharingComputer(sharing: boolean): void {
        if (sharing === this._sharingComputer) return;
        this._sharingComputer = sharing;
        this.emit(CallEvent.ComputerShare, sharing);
    }

    /** Starts or stops sharing our screen, using Element Call's own screen picker. */
    public toggleScreenShare = async (): Promise<void> => {
        if (!this.componentHandle) throw new Error("Element Call component is not ready");
        await this.componentHandle.toggleScreenSharing();
    };

    /** Element Call reports a change in screen sharing (`HostBridge.notifyScreenShare`). */
    public handleScreenShare(state: ScreenShareState): void {
        const previous = this._screenShare;
        if (
            state.available === previous.available &&
            state.sharing === previous.sharing &&
            state.remoteSharerIds.length === previous.remoteSharerIds.length &&
            state.remoteSharerIds.every((userId, index) => userId === previous.remoteSharerIds[index]) &&
            state.remoteSharerIdentities.length === previous.remoteSharerIdentities.length &&
            state.remoteSharerIdentities.every((identity, index) => identity === previous.remoteSharerIdentities[index])
        ) {
            return;
        }
        this._screenShare = state;
        this.emit(CallEvent.ScreenShare, state);
    }

    /** Element Call reports its mute state (`HostBridge.notifyDeviceMute` / `io.element.device_mute`). */
    public handleDeviceMute(state?: DeviceMuteState): void {
        if (!state) return;
        this._deviceMuteState = state;
        if (!state.audio_enabled) {
            this.speakingUserIds = new Set(
                [...this.speakingUserIds].filter((userId) => userId !== this.client.getUserId()),
            );
        }
        this.emit(CallEvent.DeviceMute, state);
    }

    /** Receives real local and remote microphone activity from the embedded media component. */
    public handleSpeakingUsers = (userIds: string[]): void => {
        const members = new Set([...this.participants.keys()].map((member) => member.userId));
        this.speakingUserIds = new Set(
            this.connected && !this.destroyed
                ? userIds.filter(
                      (userId) =>
                          members.has(userId) &&
                          (userId !== this.client.getUserId() || this.deviceMuteState?.audio_enabled !== false),
                  )
                : [],
        );
    };

    private readonly onDeviceMute = (ev: CustomEvent<IWidgetApiRequest>): void => {
        ev.preventDefault();
        this.widgetApi!.transport.reply(ev.detail, {});
        const state = ev.detail.data as Partial<DeviceMuteState> | undefined;
        if (typeof state?.audio_enabled === "boolean" && typeof state.video_enabled === "boolean") {
            this.handleDeviceMute({ audio_enabled: state.audio_enabled, video_enabled: state.video_enabled });
        }
    };

    private readonly onJoin = (ev: CustomEvent<IWidgetApiRequest>): void => {
        ev.preventDefault();
        this.widgetApi!.transport.reply(ev.detail, {}); // ack
        this.handleJoined();
    };

    private readonly onHangup = async (ev: CustomEvent<IWidgetApiRequest>): Promise<void> => {
        // If we're already in the middle of a client-initiated disconnection,
        // ignore the event
        if (this.connectionState === ConnectionState.Disconnecting) return;

        ev.preventDefault();
        this.widgetApi!.transport.reply(ev.detail, {}); // ack
        this.handleHangup();
    };

    private readonly onClose = async (ev: CustomEvent<IWidgetApiRequest>): Promise<void> => {
        ev.preventDefault();
        this.widgetApi!.transport.reply(ev.detail, {}); // ack
        this.handleClose();
    };

    public async clean(): Promise<void> {
        if (!SettingsStore.getValue("feature_desktop_shell") || this.connected || this.session.isJoined()) return;
        const userId = this.client.getUserId();
        const deviceId = this.client.getDeviceId();
        if (!userId || !deviceId) return;
        const staleMemberships = this.room.currentState
            .getStateEvents(EventType.GroupCallMemberPrefix)
            .filter((event) => {
                const content = event.getContent<Partial<SessionMembershipData>>();
                return (
                    event.getSender() === userId && content.device_id === deviceId && content.application === "m.call"
                );
            });
        await Promise.all(
            staleMemberships.map((event) =>
                this.client.sendStateEvent(this.roomId, EventType.GroupCallMemberPrefix, {}, event.getStateKey()),
            ),
        );
    }
}
