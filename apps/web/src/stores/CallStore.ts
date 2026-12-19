/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";
import { type MatrixRTCSession, MatrixRTCSessionManagerEvents, type Transport } from "matrix-js-sdk/src/matrixrtc";
import { ClientEvent, type EmptyObject, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import defaultDispatcher from "../dispatcher/dispatcher";
import { UPDATE_EVENT } from "./AsyncStore";
import { AsyncStoreWithClient } from "./AsyncStoreWithClient";
import WidgetStore from "./WidgetStore";
import SettingsStore from "../settings/SettingsStore";
import { SettingLevel } from "../settings/SettingLevel";
import { Call, CallEvent, ConnectionState, ElementCall } from "../models/Call";
import SdkConfig from "../SdkConfig.ts";
import { SlidingSyncManager } from "../SlidingSyncManager";
import { DesktopCallHandoff } from "../models/DesktopCallHandoff";
import { VoiceMoveFollower } from "../models/VoiceMoveFollower";
import { Action } from "../dispatcher/actions";
import { type FollowVoiceMovePayload } from "../dispatcher/payloads/FollowVoiceMovePayload";
import { ServerVoiceMuteEnforcer } from "../models/ServerVoiceMuteEnforcer";
import { CallMemberResolver } from "../utils/call/CallMemberResolver";
import ToastStore from "./ToastStore";
import { GenericToast } from "@element-hq/web-shared-components";
import { _t } from "../languageHandler";

export enum CallStoreEvent {
    // Signals a change in the call associated with a given room
    Call = "call",
    // Signals a change in the active calls
    // Parameters:
    // - Set<Call> The set of calls the user is currently connected to
    // - Set<Call> The set of calls the user was connected to before this event
    ConnectedCalls = "connected_calls",
    // Signals a change in the calls the user has asked to join and that have not connected yet.
    JoiningCalls = "joining_calls",
    // Signals a change in the configured RTC transports.
    TransportsUpdated = "transports_updated",
}

export class CallStore extends AsyncStoreWithClient<EmptyObject> {
    private static _instance: CallStore;
    public static get instance(): CallStore {
        if (!this._instance) {
            this._instance = new CallStore();
            void this._instance.start();
        }
        return this._instance;
    }

    private constructor() {
        super(defaultDispatcher);
        this.setMaxListeners(100); // One for each RoomTile
    }

    protected async onAction(): Promise<void> {
        // nothing to do
    }

    protected async onReady(): Promise<any> {
        if (!this.matrixClient) return;
        this.handoff?.dispose();
        this.handoff = SettingsStore.getValue("feature_desktop_shell")
            ? new DesktopCallHandoff(
                  this.matrixClient,
                  () => this.connectedCalls,
                  () => {
                      ToastStore.sharedInstance().addOrReplaceToast({
                          key: "desktop-call-moved",
                          priority: 40,
                          title: _t("desktop|voice_settings|call_moved_title"),
                          component: GenericToast,
                          props: {
                              description: _t("desktop|voice_settings|call_moved_description"),
                              primaryLabel: _t("action|dismiss"),
                              onPrimaryClick: () => ToastStore.sharedInstance().dismissToast("desktop-call-moved"),
                          },
                      });
                  },
              )
            : undefined;
        this.voiceMoves?.dispose();
        this.voiceMoves = SettingsStore.getValue("feature_desktop_shell")
            ? new VoiceMoveFollower(
                  this.matrixClient,
                  (roomId) => {
                      const call = this.getCall(roomId);
                      return !!call && (this._connectedCalls.has(call) || this.joiningCalls.has(call));
                  },
                  (room) =>
                      defaultDispatcher.dispatch<FollowVoiceMovePayload>({
                          action: Action.FollowVoiceMove,
                          room_id: room.roomId,
                      }),
                  async (room) => {
                      await this.getCall(room.roomId)?.disconnect();
                  },
              )
            : undefined;
        this.stopServerMutes();
        if (SettingsStore.getValue("feature_desktop_shell")) {
            const serverMutes = new ServerVoiceMuteEnforcer(this.matrixClient, () => [
                ...this.connectedCalls,
                ...this.joiningCalls,
            ]);
            this.on(CallStoreEvent.ConnectedCalls, serverMutes.update);
            this.on(CallStoreEvent.JoiningCalls, serverMutes.update);
            this.stopServerMutes = (): void => {
                this.off(CallStoreEvent.ConnectedCalls, serverMutes.update);
                this.off(CallStoreEvent.JoiningCalls, serverMutes.update);
                serverMutes.dispose();
            };
        }
        // Fetch transports, but don't await the result.
        this.matrixClient.cachedRtcTransports
            .wait()
            .catch(() => {
                if (SdkConfig.get("enable_client_well_known_lookups")) {
                    return this.matrixClient?.waitForClientWellKnown();
                }
            })
            .catch(() => {});

        // Resolve missing m.room.member events for active call participants under sliding sync $LAZY.
        CallMemberResolver.instance.start(this.matrixClient, (room) => {
            if (!this.calls.has(room.roomId)) this.updateRoom(room);
        });

        // We assume that the calls present in a room are a function of room
        // widgets and group calls, so we initialize the room map here and then
        // update it whenever those change
        for (const room of this.matrixClient.getRooms()) {
            this.updateRoom(room);
        }
        this.matrixClient.matrixRTC.on(MatrixRTCSessionManagerEvents.SessionStarted, this.onRTCSessionStart);
        WidgetStore.instance.on(UPDATE_EVENT, this.onWidgets);

        this.matrixClient.on(ClientEvent.RtcTransportsUpdated, this.onRTCTransportsUpdated);

        // If the room ID of a previously connected call is still in settings at
        // this time, that's a sign that we failed to disconnect from it
        // properly, and need to clean up after ourselves
        const uncleanlyDisconnectedRoomIds = SettingsStore.getValue("activeCallRoomIds");
        if (uncleanlyDisconnectedRoomIds.length) {
            const results = await Promise.allSettled(
                uncleanlyDisconnectedRoomIds.map(async (roomId) => {
                    logger.log(`Cleaning up call state for room ${roomId}`);
                    await this.getCall(roomId)?.clean();
                }),
            );
            const failedRoomIds = uncleanlyDisconnectedRoomIds.filter(
                (_, index) => results[index].status === "rejected",
            );
            if (failedRoomIds.length)
                logger.warn("Call membership cleanup will be retried at next startup", failedRoomIds);
            await SettingsStore.setValue("activeCallRoomIds", null, SettingLevel.DEVICE, failedRoomIds);
        }
    }

    protected async onNotReady(): Promise<any> {
        CallMemberResolver.instance.stop();
        this.handoff?.dispose();
        this.handoff = undefined;
        this.voiceMoves?.dispose();
        this.voiceMoves = undefined;
        this.stopServerMutes();
        this.stopServerMutes = (): void => {};
        for (const [call, listenerMap] of this.callListeners) {
            // It's important that we remove the listeners before destroying the
            // call, because otherwise the call's onDestroy callback would fire
            // and immediately repopulate the map
            for (const [event, listener] of listenerMap) call.off(event, listener);
            call.destroy();
        }
        this.callListeners.clear();
        this.calls.clear();
        this._connectedCalls.clear();

        this.matrixClient?.matrixRTC.off(MatrixRTCSessionManagerEvents.SessionStarted, this.onRTCSessionStart);
        this.matrixClient?.off(ClientEvent.RtcTransportsUpdated, this.onRTCTransportsUpdated);
        WidgetStore.instance.off(UPDATE_EVENT, this.onWidgets);
    }

    private _connectedCalls: Set<Call> = new Set();
    private handoff: DesktopCallHandoff | undefined;
    /** Follows moderators who move the user to another voice channel. */
    private voiceMoves: VoiceMoveFollower | undefined;
    /** Stops applying moderators' mutes to the user's calls. */
    private stopServerMutes = (): void => {};
    /**
     * The calls to which the user is currently connected.
     */
    public get connectedCalls(): Set<Call> {
        return this._connectedCalls;
    }

    private set connectedCalls(value: Set<Call>) {
        const prevValue = this._connectedCalls;
        this._connectedCalls = value;
        this.emit(CallStoreEvent.ConnectedCalls, value, prevValue);
        // With sliding sync, keep each call's room subscribed while someone reads other rooms.
        SlidingSyncManager.instance.setCallRooms([...value].map((call) => call.roomId));

        // The room IDs are persisted to settings so we can detect unclean disconnects
        void SettingsStore.setValue(
            "activeCallRoomIds",
            null,
            SettingLevel.DEVICE,
            [...value].map((call) => call.roomId),
        );
    }

    private calls = new Map<string, Call>(); // Key is room ID
    private callListeners = new Map<Call, Map<CallEvent, (...args: unknown[]) => unknown>>();

    private inUpdateRoom = false;

    private updateRoom(room: Room): void {
        // XXX: This method is guarded with the flag this.inUpdateRoom because
        // we need to block this method from calling itself recursively. That
        // could happen, for instance, if Call.get adds a new virtual widget to
        // the WidgetStore, firing a WidgetStore update that we don't actually
        // care about. Without the guard we could get duplicate Call objects
        // fighting for control over the same widget.
        if (!this.inUpdateRoom && !this.calls.has(room.roomId)) {
            this.inUpdateRoom = true;
            const call = Call.get(room);

            if (call) {
                const onConnectionState = (state: ConnectionState): void => {
                    if (state === ConnectionState.Connected) {
                        this.connectedCalls = new Set([...this.connectedCalls, call]);
                        if (this.handoff) ToastStore.sharedInstance().dismissToast("desktop-call-moved");
                        void this.handoff
                            ?.claim(call)
                            .catch((error) => logger.warn("Could not take over voice on this device", error));
                    } else if (state === ConnectionState.Disconnected) {
                        this.connectedCalls = new Set([...this.connectedCalls].filter((c) => c !== call));
                    }
                };
                const onJoinRequested = (): void => {
                    this.emit(CallStoreEvent.JoiningCalls);
                };
                const onDestroy = (): void => {
                    this.calls.delete(room.roomId);
                    for (const [event, listener] of this.callListeners.get(call)!) call.off(event, listener);
                    this.updateRoom(room);
                };

                call.on(CallEvent.ConnectionState, onConnectionState);
                call.on(CallEvent.JoinRequested, onJoinRequested);
                call.on(CallEvent.Destroy, onDestroy);

                this.calls.set(room.roomId, call);
                this.callListeners.set(
                    call,
                    new Map<CallEvent, (...args: any[]) => unknown>([
                        [CallEvent.ConnectionState, onConnectionState],
                        [CallEvent.JoinRequested, onJoinRequested],
                        [CallEvent.Destroy, onDestroy],
                    ]),
                );
            }

            this.emit(CallStoreEvent.Call, call, room.roomId);
            this.inUpdateRoom = false;
        }
    }

    /**
     * Gets the call associated with the given room, if any.
     * @param {string} roomId The room's ID.
     * @returns {Call | null} The call.
     */
    public getCall(roomId: string): Call | null {
        return this.calls.get(roomId) ?? null;
    }

    /**
     * The calls the user has asked to join that have not connected yet (see `ElementCall.joinRequested`). They are
     * shown as joining from the click, while Element Call still loads and authorises.
     */
    public get joiningCalls(): Set<Call> {
        return new Set(
            [...this.calls.values()].filter(
                (call) => call instanceof ElementCall && call.joinRequested && !this._connectedCalls.has(call),
            ),
        );
    }

    /**
     * Gets the active call associated with the given room, if any.
     * @param roomId The room's ID.
     * @returns The active call.
     */
    public getActiveCall(roomId: string): Call | null {
        const call = this.getCall(roomId);
        return call !== null && this.connectedCalls.has(call) ? call : null;
    }

    /**
     * Get all the ongoing calls
     * @returns Map from room-id to the ongoing call in that room
     */
    public getAllCalls(): Map<string, Call> {
        return this.calls;
    }

    private onWidgets = (roomId: string | null): void => {
        if (!this.matrixClient) return;
        if (roomId === null) {
            // This store happened to start before the widget store was done
            // loading all rooms, so we need to initialize each room again
            for (const room of this.matrixClient.getRooms()) {
                this.updateRoom(room);
            }
        } else {
            const room = this.matrixClient.getRoom(roomId);
            // Widget updates can arrive before the room does, empirically
            if (room !== null) this.updateRoom(room);
        }
    };

    public getConfiguredRTCTransports(): Transport[] {
        return CallStore.configuredRTCTransports(this.matrixClient);
    }

    /**
     * The MatrixRTC transports an account's homeserver offers: its transports endpoint, else its client `.well-known`
     * when those lookups are enabled. Empty for no client, or while neither is known yet.
     */
    public static configuredRTCTransports(client: MatrixClient | null | undefined): Transport[] {
        const rtcTransports = client?.cachedRtcTransports.get();
        const enableClientWellKnownLookups = SdkConfig.get("enable_client_well_known_lookups");
        if (rtcTransports || !enableClientWellKnownLookups) {
            return rtcTransports ?? [];
        }
        const wellKnown = client?.getClientWellKnown();
        const foci = wellKnown?.["org.matrix.msc4143.rtc_foci"];
        if (foci !== undefined) {
            if (Array.isArray(foci)) return foci; // Contents assumed to be valid Transports
            else logger.warn(`org.matrix.msc4143.rtc_foci is not an array in .well-known`);
        }
        return [];
    }

    private onRTCSessionStart = (roomId: string, session: MatrixRTCSession): void => {
        this.updateRoom(session.room);
    };

    private onRTCTransportsUpdated = (transports: Transport[]): void => {
        this.emit(CallStoreEvent.TransportsUpdated, transports);
    };
}
