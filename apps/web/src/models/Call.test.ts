/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import EventEmitter from "node:events";
import {
    RoomType,
    type Room,
    RoomEvent,
    EventType,
    MatrixEvent,
    type IMyDevice,
    type RoomMember,
    createClient,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { Widget } from "matrix-widget-api";
import {
    CallMembership,
    MatrixRTCSessionManagerEvents,
    MatrixRTCSession,
    MatrixRTCSessionEvent,
} from "matrix-js-sdk/src/matrixrtc";
// oxlint-disable-next-line no-restricted-imports -- Exercise membership renewal with the real SDK scheduler.
import { MembershipManager } from "matrix-js-sdk/src/matrixrtc/MembershipManager";
import { CallType } from "matrix-js-sdk/src/webrtc/call";
import { describe, it, expect, vi, beforeEach, afterEach, type Mocked, type MockInstance } from "vitest";
import { waitFor } from "test-utils-rtl";
import { cleanUpClientRoomAndStores, enableCalls, mockPlatformPeg, setUpClientRoomAndStores } from "test-utils";

import type { ClientWidgetApi } from "matrix-widget-api";
import {
    type JitsiCallMemberContent,
    Call,
    CallEvent,
    ConnectionState,
    JitsiCall,
    ElementCall,
    ElementCallIntent,
    NO_SCREEN_SHARE,
    OWN_LEFTOVER_GRACE_MS,
} from "./Call";
import { WidgetMessagingStore } from "../stores/widgets/WidgetMessagingStore";
import ActiveWidgetStore, { ActiveWidgetStoreEvent } from "../stores/ActiveWidgetStore";
import { ElementWidgetActions } from "../stores/widgets/ElementWidgetActions";
import SettingsStore from "../settings/SettingsStore";
import { type ElementCallHandle } from "@element-hq/element-call-component/api";
import { Anonymity, PosthogAnalytics } from "../PosthogAnalytics";
import { type SettingKey } from "../settings/Settings.tsx";
import SdkConfig from "../SdkConfig.ts";
import DMRoomMap from "../utils/DMRoomMap.ts";
import { WidgetMessagingEvent, type WidgetMessaging } from "../stores/widgets/WidgetMessaging.ts";
import { BugReportEndpointURLLocal } from "../IConfigOptions.ts";
import { DesktopVoicePipeline } from "../audio/desktop/DesktopVoicePipeline";
import { emptyCallConnectionStats } from "./CallConnectionStats";
import { playDesktopVoiceSound } from "../audio/DesktopVoiceSounds";
import { joinElementCallEarly } from "../components/views/voip/ElementCallLoader";
import { AFTER_PAINT_DEADLINE_MS } from "../utils/afterNextPaint";

vi.mock("../audio/DesktopVoiceSounds", () => ({ playDesktopVoiceSound: vi.fn() }));
vi.mock("../components/views/voip/ElementCallLoader", () => ({
    joinElementCallEarly: vi.fn().mockResolvedValue(true),
}));

const { enabledSettings } = enableCalls();

const setUpWidget = (
    call: Call,
): { widget: Widget; messaging: Mocked<WidgetMessaging>; widgetApi: Mocked<ClientWidgetApi> } => {
    call.widget.data = { ...call.widget, skipLobby: true };
    const widget = new Widget(call.widget);

    const widgetApi = new (class extends EventEmitter {
        transport = {
            send: vi.fn(),
            reply: vi.fn(),
        };
    })() as unknown as Mocked<ClientWidgetApi>;
    const messaging = new (class extends EventEmitter {
        stop = vi.fn();
        widgetApi = widgetApi;
    })() as unknown as Mocked<WidgetMessaging>;
    WidgetMessagingStore.instance.storeMessaging(widget, call.roomId, messaging);

    return { widget, messaging, widgetApi };
};

async function connect(call: Call, widgetApi: Mocked<ClientWidgetApi>, startWidget = true): Promise<void> {
    async function sessionConnect() {
        await new Promise<void>((r) => {
            setTimeout(() => r(), 400);
        });
        widgetApi.emit(`action:${ElementWidgetActions.JoinCall}`, new CustomEvent("widgetapirequest", {}));
    }
    async function runTimers() {
        vi.advanceTimersByTime(500);
        vi.advanceTimersByTime(500);
    }
    const sessionPromise = sessionConnect();
    await Promise.all([...(startWidget ? [call.start()] : []), runTimers(), sessionPromise]);
}

async function disconnect(call: Call, widgetApi: Mocked<ClientWidgetApi>): Promise<void> {
    async function sessionDisconnect() {
        await new Promise<void>((r) => {
            setTimeout(() => r(), 400);
        });
        widgetApi.emit(`action:${ElementWidgetActions.HangupCall}`, new CustomEvent("widgetapirequest", {}));
    }
    async function runTimers() {
        vi.advanceTimersByTime(500);
        vi.advanceTimersByTime(500);
    }
    const sessionPromise = sessionDisconnect();
    const promise = call.disconnect();
    const timersPromise = runTimers();
    await Promise.all([promise, timersPromise, sessionPromise]);
}

const cleanUpCallAndWidget = (call: Call, widget: Widget) => {
    call.destroy();
    vi.clearAllMocks();
    WidgetMessagingStore.instance.stopMessaging(widget, call.roomId);
};

describe("JitsiCall", () => {
    mockPlatformPeg({ supportsJitsiScreensharing: () => true });

    let client: ReturnType<typeof setUpClientRoomAndStores>["client"];
    let room: Room;
    let alice: RoomMember;
    let bob: RoomMember;
    let carol: RoomMember;

    beforeEach(() => {
        ({ client, room, alice, bob, carol } = setUpClientRoomAndStores());
        vi.spyOn(room, "getType").mockReturnValue(RoomType.ElementVideo);
    });

    afterEach(() => cleanUpClientRoomAndStores(client, room));

    describe("get", () => {
        it("finds no calls", () => {
            expect(Call.get(room)).toBeNull();
        });

        it("finds calls", async () => {
            await JitsiCall.create(room);
            expect(Call.get(room)).toBeInstanceOf(JitsiCall);
        });

        it("does not fall back to a legacy Jitsi call in Element Call exclusive mode", async () => {
            await JitsiCall.create(room);
            const config = SdkConfig.get();
            SdkConfig.add({ element_call: { use_exclusively: true } });
            try {
                expect(Call.get(room)).toBeNull();
            } finally {
                SdkConfig.put(config);
            }
        });

        it("ignores terminated calls", async () => {
            await JitsiCall.create(room);

            // Terminate the call
            const [event] = room.currentState.getStateEvents("im.vector.modular.widgets");
            await client.sendStateEvent(room.roomId, "im.vector.modular.widgets", {}, event.getStateKey()!);

            expect(Call.get(room)).toBeNull();
        });
    });

    describe("instance in a video room", () => {
        let call: JitsiCall;
        let widget: Widget;
        let messaging: Mocked<WidgetMessaging>;
        let widgetApi: Mocked<ClientWidgetApi>;

        beforeEach(async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            vi.setSystemTime(0);

            await JitsiCall.create(room);
            const maybeCall = JitsiCall.get(room);
            if (maybeCall === null) throw new Error("Failed to create call");
            call = maybeCall;

            ({ widget, messaging, widgetApi } = setUpWidget(call));

            vi.mocked(widgetApi.transport).send.mockImplementation(async (action, data): Promise<any> => {
                if (action === ElementWidgetActions.JoinCall) {
                    widgetApi.emit(
                        `action:${ElementWidgetActions.JoinCall}`,
                        new CustomEvent("widgetapirequest", { detail: { data } }),
                    );
                } else if (action === ElementWidgetActions.HangupCall) {
                    widgetApi.emit(
                        `action:${ElementWidgetActions.HangupCall}`,
                        new CustomEvent("widgetapirequest", { detail: { data } }),
                    );
                }
                return {};
            });
        });

        afterEach(() => cleanUpCallAndWidget(call, widget));

        it("connects", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
        });

        it("waits for messaging when starting", async () => {
            // Temporarily remove the messaging to simulate connecting while the
            // widget is still initializing
            WidgetMessagingStore.instance.stopMessaging(widget, room.roomId);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);

            const startup = call.start();
            WidgetMessagingStore.instance.storeMessaging(widget, room.roomId, messaging);
            await startup;
            await connect(call, widgetApi, false);
            expect(call.connectionState).toBe(ConnectionState.Connected);
        });

        it("fails to disconnect if the widget returns an error", async () => {
            await connect(call, widgetApi);
            vi.mocked(widgetApi.transport).send.mockRejectedValue(new Error("never!"));
            await expect(call.disconnect()).rejects.toBeDefined();
        });

        it("handles remote disconnection", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);

            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);

            const callback = vi.fn();

            call.on(CallEvent.ConnectionState, callback);

            widgetApi.emit(`action:${ElementWidgetActions.HangupCall}`, new CustomEvent("widgetapirequest", {}));
            await waitFor(() => {
                expect(callback).toHaveBeenNthCalledWith(1, ConnectionState.Disconnected, ConnectionState.Connected);
            });
            // in video rooms we expect the call to immediately reconnect
            call.off(CallEvent.ConnectionState, callback);
        });

        it("disconnects", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            await call.disconnect();
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
        });

        it("disconnects when we leave the room", async () => {
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            room.emit(RoomEvent.MyMembership, room, KnownMembership.Leave);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
        });

        it("reconnects after disconnect in video rooms", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            await call.disconnect();
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
        });

        it("remains connected if we stay in the room", async () => {
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            room.emit(RoomEvent.MyMembership, room, KnownMembership.Join);
            expect(call.connectionState).toBe(ConnectionState.Connected);
        });

        it("tracks participants in room state", async () => {
            expect(call.participants).toEqual(new Map());

            // A participant with multiple devices (should only show up once)
            await client.sendStateEvent(
                room.roomId,
                JitsiCall.MEMBER_EVENT_TYPE,
                { devices: ["bobweb", "bobdesktop"], expires_ts: 1000 * 60 * 10 },
                bob.userId,
            );
            // A participant with an expired device (should not show up)
            await client.sendStateEvent(
                room.roomId,
                JitsiCall.MEMBER_EVENT_TYPE,
                { devices: ["carolandroid"], expires_ts: -1000 * 60 },
                carol.userId,
            );

            // Now, stub out client.sendStateEvent so we can test our local echo
            client.sendStateEvent.mockReset();
            await connect(call, widgetApi);
            expect(call.participants).toEqual(
                new Map([
                    [alice, new Set(["alices_device"])],
                    [bob, new Set(["bobweb", "bobdesktop"])],
                ]),
            );

            await call.disconnect();
            expect(call.participants).toEqual(new Map([[bob, new Set(["bobweb", "bobdesktop"])]]));
        });

        it("updates room state when connecting and disconnecting", async () => {
            await connect(call, widgetApi);
            const now1 = Date.now();
            await waitFor(
                () =>
                    expect(
                        room.currentState.getStateEvents(JitsiCall.MEMBER_EVENT_TYPE, alice.userId)?.getContent(),
                    ).toEqual({
                        devices: [client.getDeviceId()],
                        expires_ts: now1 + call.STUCK_DEVICE_TIMEOUT_MS,
                    }),
                { interval: 5 },
            );

            const now2 = Date.now();
            await call.disconnect();
            await waitFor(
                () =>
                    expect(
                        room.currentState.getStateEvents(JitsiCall.MEMBER_EVENT_TYPE, alice.userId)?.getContent(),
                    ).toEqual({
                        devices: [],
                        expires_ts: now2 + call.STUCK_DEVICE_TIMEOUT_MS,
                    }),
                { interval: 5 },
            );
        });

        it("repeatedly updates room state while connected", async () => {
            await connect(call, widgetApi);
            await waitFor(
                () =>
                    expect(client.sendStateEvent).toHaveBeenLastCalledWith(
                        room.roomId,
                        JitsiCall.MEMBER_EVENT_TYPE,
                        { devices: [client.getDeviceId()], expires_ts: expect.any(Number) },
                        alice.userId,
                    ),
                { interval: 5 },
            );

            client.sendStateEvent.mockClear();
            vi.advanceTimersByTime(call.STUCK_DEVICE_TIMEOUT_MS);
            await waitFor(
                () =>
                    expect(client.sendStateEvent).toHaveBeenLastCalledWith(
                        room.roomId,
                        JitsiCall.MEMBER_EVENT_TYPE,
                        { devices: [client.getDeviceId()], expires_ts: expect.any(Number) },
                        alice.userId,
                    ),
                { interval: 5 },
            );
        });

        it("emits events when connection state changes", async () => {
            const onConnectionState = vi.fn();
            call.on(CallEvent.ConnectionState, onConnectionState);

            await connect(call, widgetApi);
            await call.disconnect();
            expect(onConnectionState.mock.calls).toEqual([
                [ConnectionState.Connected, ConnectionState.Disconnected],
                [ConnectionState.Disconnecting, ConnectionState.Connected],
                [ConnectionState.Disconnected, ConnectionState.Disconnecting],
            ]);

            call.off(CallEvent.ConnectionState, onConnectionState);
        });

        it("emits events when participants change", async () => {
            const onParticipants = vi.fn();
            call.on(CallEvent.Participants, onParticipants);

            await connect(call, widgetApi);
            await call.disconnect();
            expect(onParticipants.mock.calls).toEqual([
                [new Map([[alice, new Set(["alices_device"])]]), new Map()],
                [new Map([[alice, new Set(["alices_device"])]]), new Map([[alice, new Set(["alices_device"])]])],
                [new Map(), new Map([[alice, new Set(["alices_device"])]])],
                [new Map(), new Map()],
            ]);

            call.off(CallEvent.Participants, onParticipants);
        });

        it("switches to spotlight layout when the widget becomes a PiP", async () => {
            await connect(call, widgetApi);
            ActiveWidgetStore.instance.emit(ActiveWidgetStoreEvent.Undock);
            expect(widgetApi.transport.send).toHaveBeenCalledWith(ElementWidgetActions.SpotlightLayout, {});
            ActiveWidgetStore.instance.emit(ActiveWidgetStoreEvent.Dock);
            expect(widgetApi.transport.send).toHaveBeenCalledWith(ElementWidgetActions.TileLayout, {});
        });

        describe("clean", () => {
            const aliceWeb: IMyDevice = {
                device_id: "aliceweb",
                last_seen_ts: 0,
            };
            const aliceDesktop: IMyDevice = {
                device_id: "alicedesktop",
                last_seen_ts: 0,
            };
            const aliceDesktopOffline: IMyDevice = {
                device_id: "alicedesktopoffline",
                last_seen_ts: 1000 * 60 * 60 * -2, // 2 hours ago
            };
            const aliceDesktopNeverOnline: IMyDevice = {
                device_id: "alicedesktopneveronline",
            };

            const mkContent = (devices: IMyDevice[]): JitsiCallMemberContent => ({
                expires_ts: 1000 * 60 * 10,
                devices: devices.map((d) => d.device_id),
            });
            const expectDevices = (devices: IMyDevice[]) =>
                expect(
                    room.currentState.getStateEvents(JitsiCall.MEMBER_EVENT_TYPE, alice.userId)?.getContent(),
                ).toEqual({
                    expires_ts: expect.any(Number),
                    devices: devices.map((d) => d.device_id),
                });

            beforeEach(() => {
                client.getDeviceId.mockReturnValue(aliceWeb.device_id);
                client.getDevices.mockResolvedValue({
                    devices: [aliceWeb, aliceDesktop, aliceDesktopOffline, aliceDesktopNeverOnline],
                });
            });

            it("doesn't clean up valid devices", async () => {
                await connect(call, widgetApi);
                await client.sendStateEvent(
                    room.roomId,
                    JitsiCall.MEMBER_EVENT_TYPE,
                    mkContent([aliceWeb, aliceDesktop]),
                    alice.userId,
                );

                await call.clean();
                expectDevices([aliceWeb, aliceDesktop]);
            });

            it("cleans up our own device if we're disconnected", async () => {
                await client.sendStateEvent(
                    room.roomId,
                    JitsiCall.MEMBER_EVENT_TYPE,
                    mkContent([aliceWeb, aliceDesktop]),
                    alice.userId,
                );

                await call.clean();
                expectDevices([aliceDesktop]);
            });

            it("cleans up devices that have been offline for too long", async () => {
                await client.sendStateEvent(
                    room.roomId,
                    JitsiCall.MEMBER_EVENT_TYPE,
                    mkContent([aliceDesktop, aliceDesktopOffline]),
                    alice.userId,
                );

                await call.clean();
                expectDevices([aliceDesktop]);
            });

            it("cleans up devices that have never been online", async () => {
                await client.sendStateEvent(
                    room.roomId,
                    JitsiCall.MEMBER_EVENT_TYPE,
                    mkContent([aliceDesktop, aliceDesktopNeverOnline]),
                    alice.userId,
                );

                await call.clean();
                expectDevices([aliceDesktop]);
            });

            it("no-ops if there are no state events", async () => {
                await call.clean();
                expect(room.currentState.getStateEvents(JitsiCall.MEMBER_EVENT_TYPE, alice.userId)).toBe(null);
            });
        });
    });
});

describe("ElementCall", () => {
    let client: ReturnType<typeof setUpClientRoomAndStores>["client"];
    let room: Room;
    let alice: RoomMember;
    let roomSession: ReturnType<typeof setUpClientRoomAndStores>["roomSession"];
    function setRoomMembers(memberIds: string[]) {
        vi.spyOn(room, "getJoinedMembers").mockReturnValue(
            memberIds.map(
                (id) =>
                    ({
                        userId: id,
                    }) as RoomMember,
            ),
        );
    }

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        ({ client, room, alice, roomSession } = setUpClientRoomAndStores());
    });

    afterEach(() => {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
        SdkConfig.reset();
        cleanUpClientRoomAndStores(client, room);
    });

    describe("get", () => {
        let getUserIdForRoomIdSpy: MockInstance;

        beforeEach(() => {
            getUserIdForRoomIdSpy = vi.spyOn(DMRoomMap.shared(), "getUserIdForRoomId");
        });

        afterEach(() => {
            Call.get(room)?.destroy();
            getUserIdForRoomIdSpy.mockRestore();
        });

        it("finds no calls", () => {
            expect(Call.get(room)).toBeNull();
        });

        it("finds calls", async () => {
            ElementCall.create(room);
            expect(Call.get(room)).toBeInstanceOf(ElementCall);
        });

        it("should use element call URL from developer settings if present", async () => {
            const originalGetValue = SettingsStore.getValue;
            SettingsStore.getValue = (name: SettingKey, roomId: string | null = null, excludeDefault = false): any => {
                if (name === "Developer.elementCallUrl") {
                    return "https://call.element.dev";
                }
                return excludeDefault
                    ? originalGetValue(name, roomId, excludeDefault)
                    : originalGetValue(name, roomId, excludeDefault);
            };
            await ElementCall.create(room);
            const call = ElementCall.get(room);
            expect(call?.widget.url.startsWith("https://call.element.dev/")).toBeTruthy();
            SettingsStore.getValue = originalGetValue;
        });

        it("finds ongoing calls that are created by the session manager", async () => {
            // There is an existing session created by another user in this room.
            roomSession.memberships.push({} as CallMembership);
            const call = Call.get(room);
            expect(call).toBeInstanceOf(ElementCall);
        });

        it("passes font settings through widget URL", async () => {
            const originalGetValue = SettingsStore.getValue;
            SettingsStore.getValue = (name: SettingKey, roomId: string | null = null, excludeDefault = false): any => {
                switch (name) {
                    case "fontSizeDelta":
                        return 4;
                    case "useSystemFont":
                        return true;
                    case "systemFont":
                        return "OpenDyslexic, DejaVu Sans";
                    default:
                        return excludeDefault
                            ? originalGetValue(name, roomId, excludeDefault)
                            : originalGetValue(name, roomId, excludeDefault);
                }
            };
            document.documentElement.style.fontSize = "12px";

            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("fontScale")).toBe("1.5");
            expect(urlParams.getAll("font")).toEqual(["OpenDyslexic", "DejaVu Sans"]);

            SettingsStore.getValue = originalGetValue;
        });

        describe("Echo cancellation & Noise Suppression", () => {
            it("passes echo cancellation settings through widget URL if needed", async () => {
                const originalGetValue = SettingsStore.getValue;
                SettingsStore.getValue = (
                    name: SettingKey,
                    roomId: string | null = null,
                    excludeDefault = false,
                ): any => {
                    switch (name) {
                        case "webrtc_audio_echoCancellation":
                            return false;
                    }
                };
                ElementCall.create(room);
                const call = Call.get(room);
                if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

                const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
                expect(urlParams.get("echoCancellation")).toBe("false");

                SettingsStore.getValue = originalGetValue;
            });

            it("does not pass echo cancellation settings through widget URL if not needed", async () => {
                const originalGetValue = SettingsStore.getValue;
                SettingsStore.getValue = (
                    name: SettingKey,
                    roomId: string | null = null,
                    excludeDefault = false,
                ): any => {
                    switch (name) {
                        case "webrtc_audio_echoCancellation":
                            return true;
                    }
                };
                ElementCall.create(room);
                const call = Call.get(room);
                if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

                const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
                expect(urlParams.get("echoCancellation")).toBeNull();

                SettingsStore.getValue = originalGetValue;
            });

            it("passes noise suppression settings through widget URL if needed", async () => {
                const originalGetValue = SettingsStore.getValue;
                SettingsStore.getValue = (
                    name: SettingKey,
                    roomId: string | null = null,
                    excludeDefault = false,
                ): any => {
                    switch (name) {
                        case "webrtc_audio_noiseSuppression":
                            return false;
                    }
                };
                ElementCall.create(room);
                const call = Call.get(room);
                if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

                const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
                expect(urlParams.get("noiseSuppression")).toBe("false");

                SettingsStore.getValue = originalGetValue;
            });

            it("does not pass noise suppression settings through widget URL if not needed", async () => {
                const originalGetValue = SettingsStore.getValue;
                SettingsStore.getValue = (
                    name: SettingKey,
                    roomId: string | null = null,
                    excludeDefault = false,
                ): any => {
                    switch (name) {
                        case "webrtc_audio_noiseSuppression":
                            return true;
                    }
                };
                ElementCall.create(room);
                const call = Call.get(room);
                if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

                const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
                expect(urlParams.get("noiseSuppression")).toBeNull();

                SettingsStore.getValue = originalGetValue;
            });
        });

        it("passes ICE fallback preference through widget URL", async () => {
            // Test with the preference set to false
            ElementCall.create(room);
            const call1 = Call.get(room);
            if (!(call1 instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams1 = new URLSearchParams(new URL(call1.widget.url).hash.slice(1));
            expect(urlParams1.has("allowIceFallback")).toBe(false);
            call1.destroy();

            // Now test with the preference set to true
            const originalGetValue = SettingsStore.getValue;
            SettingsStore.getValue = (name: SettingKey, roomId: string | null = null, excludeDefault = false): any => {
                switch (name) {
                    case "fallbackICEServerAllowed":
                        return true;
                    default:
                        return excludeDefault
                            ? originalGetValue(name, roomId, excludeDefault)
                            : originalGetValue(name, roomId, excludeDefault);
                }
            };

            ElementCall.create(room);
            const call2 = Call.get(room);
            if (!(call2 instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams2 = new URLSearchParams(new URL(call2.widget.url).hash.slice(1));
            expect(urlParams2.has("allowIceFallback")).toBe(true);

            SettingsStore.getValue = originalGetValue;
        });

        it.each([
            [undefined, null],
            [BugReportEndpointURLLocal, null],
            ["other-value", "other-value"],
        ])("passes rageshake URL through widget URL", async (configSetting, expectedValue) => {
            // Test with the preference set to false
            SdkConfig.put({
                bug_report_endpoint_url: configSetting,
            });
            ElementCall.create(room);
            const call1 = Call.get(room);
            if (!(call1 instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams1 = new URLSearchParams(new URL(call1.widget.url).hash.slice(1));
            expect(urlParams1.get("rageshakeSubmitUrl")).toBe(expectedValue);
            call1.destroy();
        });

        it("passes analyticsID and posthog params through widget URL", async () => {
            SdkConfig.put({
                posthog: {
                    api_host: "https://posthog",
                    project_api_key: "DEADBEEF",
                },
            });
            vi.spyOn(PosthogAnalytics.instance, "getAnonymity").mockReturnValue(Anonymity.Pseudonymous);
            client.getAccountData.mockImplementation((eventType: string) => {
                if (eventType === PosthogAnalytics.ANALYTICS_EVENT_TYPE) {
                    return new MatrixEvent({ content: { id: "123456789987654321", pseudonymousAnalyticsOptIn: true } });
                }
                return undefined;
            });
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("posthogUserId")).toBe("123456789987654321");
            expect(urlParams.get("posthogApiHost")).toBe("https://posthog");
            expect(urlParams.get("posthogApiKey")).toBe("DEADBEEF");
        });

        it("does not pass analyticsID if `pseudonymousAnalyticsOptIn` set to false", async () => {
            client.getAccountData.mockImplementation((eventType: string) => {
                if (eventType === PosthogAnalytics.ANALYTICS_EVENT_TYPE) {
                    return new MatrixEvent({
                        content: { id: "123456789987654321", pseudonymousAnalyticsOptIn: false },
                    });
                }
                return undefined;
            });
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("analyticsID")).toBeFalsy();
        });

        it("passes empty analyticsID if the id is not in the account data", async () => {
            client.getAccountData.mockImplementation((eventType: string) => {
                if (eventType === PosthogAnalytics.ANALYTICS_EVENT_TYPE) {
                    return new MatrixEvent({ content: {} });
                }
                return undefined;
            });
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("analyticsID")).toBeFalsy();
        });

        it("requests correct intent in DMs", async () => {
            getUserIdForRoomIdSpy.mockImplementation((roomId: string) =>
                room.roomId === roomId ? "any-user" : undefined,
            );
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("intent")).toBe(ElementCallIntent.StartCallDM);
        });

        it("requests correct intent when answering DMs", async () => {
            roomSession.memberships = [{} as CallMembership]; // Remote party is already there
            getUserIdForRoomIdSpy.mockImplementation((roomId: string) =>
                room.roomId === roomId ? "any-user" : undefined,
            );
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("intent")).toBe(ElementCallIntent.JoinExistingDM);
        });

        it("requests correct intent when creating a non-DM call", async () => {
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("intent")).toBe(ElementCallIntent.StartCall);
        });

        it("requests correct intent when joining a non-DM call", async () => {
            roomSession.memberships = [{} as CallMembership]; // Remote party is already there
            ElementCall.create(room);
            const call = Call.get(room);
            if (!(call instanceof ElementCall)) throw new Error("Failed to create call");

            const urlParams = new URLSearchParams(new URL(call.widget.url).hash.slice(1));
            expect(urlParams.get("intent")).toBe(ElementCallIntent.JoinExisting);
        });
    });

    describe("instance in a non-video room", () => {
        let call: ElementCall;
        let widget: Widget;
        let messaging: Mocked<WidgetMessaging>;
        let widgetApi: Mocked<ClientWidgetApi>;

        beforeEach(async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            vi.setSystemTime(0);

            ElementCall.create(room);
            const maybeCall = ElementCall.get(room);
            if (maybeCall === null) throw new Error("Failed to create call");
            call = maybeCall;

            ({ widget, messaging, widgetApi } = setUpWidget(call));
        });

        afterEach(() => cleanUpCallAndWidget(call, widget));

        // TODO refactor initial device configuration to use the EW settings.
        // Add tests for passing EW device configuration to the widget.

        it("waits for messaging when starting (widget API available immediately)", async () => {
            // Temporarily remove the messaging to simulate connecting while the
            // widget is still initializing
            WidgetMessagingStore.instance.stopMessaging(widget, room.roomId);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);

            const startup = call.start({});
            WidgetMessagingStore.instance.storeMessaging(widget, room.roomId, messaging);
            await startup;
            await connect(call, widgetApi, false);
            expect(call.connectionState).toBe(ConnectionState.Connected);
        });

        it("waits for messaging when starting (widget API started asynchronously)", async () => {
            // Temporarily remove the messaging to simulate connecting while the
            // widget is still initializing
            WidgetMessagingStore.instance.stopMessaging(widget, room.roomId);
            // Also remove the widget API from said messaging until later
            let storedWidgetApi: Mocked<ClientWidgetApi> | null = null;
            Object.defineProperty(messaging, "widgetApi", {
                get() {
                    return storedWidgetApi;
                },
            });
            expect(call.connectionState).toBe(ConnectionState.Disconnected);

            const startup = call.start({});
            WidgetMessagingStore.instance.storeMessaging(widget, room.roomId, messaging);
            // Yield the event loop to the Call.start promise, then simulate the
            // widget API being started asynchronously
            await Promise.resolve();
            storedWidgetApi = widgetApi;
            messaging.emit(WidgetMessagingEvent.Start, storedWidgetApi);
            await startup;
            await connect(call, widgetApi, false);
            expect(call.connectionState).toBe(ConnectionState.Connected);
        });

        it("waits for messaging when starting (even if messaging is replaced during startup)", async () => {
            const firstMessaging = messaging;
            // Entirely remove the widget API from this first messaging
            Object.defineProperty(firstMessaging, "widgetApi", {
                get() {
                    return null;
                },
            });
            expect(call.connectionState).toBe(ConnectionState.Disconnected);

            const startup = call.start({});
            // Now imagine that the messaging gets abandoned and replaced by an
            // entirely new messaging object
            ({ widget, messaging, widgetApi } = setUpWidget(call));
            WidgetMessagingStore.instance.storeMessaging(widget, room.roomId, messaging);
            await startup;
            await connect(call, widgetApi, false);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            expect(firstMessaging.listenerCount(WidgetMessagingEvent.Start)).toBe(0); // No leaks
        });

        it("fails to disconnect if the widget returns an error", async () => {
            await connect(call, widgetApi);
            vi.mocked(widgetApi.transport).send.mockRejectedValue(new Error("never!!1! >:("));
            await expect(call.disconnect()).rejects.toBeDefined();
        });

        it("handles remote disconnection", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);

            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);

            widgetApi.emit(`action:${ElementWidgetActions.HangupCall}`, new CustomEvent("widgetapirequest", {}));
            widgetApi.emit(`action:${ElementWidgetActions.Close}`, new CustomEvent("widgetapirequest", {}));
            await waitFor(() => expect(call.connectionState).toBe(ConnectionState.Disconnected), { interval: 5 });
        });

        it("stops presenting the call when the widget closes it", async () => {
            // A voice call in PiP: presented, but no CallView to un-present it
            await connect(call, widgetApi);
            call.presented = true;
            const onDestroy = vi.fn();
            call.on(CallEvent.Destroy, onDestroy);

            widgetApi.emit(`action:${ElementWidgetActions.HangupCall}`, new CustomEvent("widgetapirequest", {}));
            widgetApi.emit(`action:${ElementWidgetActions.Close}`, new CustomEvent("widgetapirequest", {}));
            await waitFor(() => expect(call.presented).toBe(false), { interval: 5 });
            expect(onDestroy).toHaveBeenCalledTimes(1);
        });

        it("stops presenting the call when its widget's messaging stops", async () => {
            // The widget drops always_on_screen before it sends close, which
            // ends its messaging first: the close action never arrives
            await connect(call, widgetApi);
            call.presented = true;
            const onDestroy = vi.fn();
            call.on(CallEvent.Destroy, onDestroy);

            WidgetMessagingStore.instance.stopMessaging(widget, room.roomId);
            await waitFor(() => expect(call.presented).toBe(false), { interval: 5 });
            expect(onDestroy).toHaveBeenCalledTimes(1);
        });

        it("disconnects", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            await disconnect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
        });

        it("disconnects when we leave the room", async () => {
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            room.emit(RoomEvent.MyMembership, room, KnownMembership.Leave);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
        });

        it("remains connected if we stay in the room", async () => {
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            room.emit(RoomEvent.MyMembership, room, KnownMembership.Join);
            expect(call.connectionState).toBe(ConnectionState.Connected);
        });

        it("disconnects if the widget dies", async () => {
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);
            WidgetMessagingStore.instance.stopMessaging(widget, room.roomId);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
        });

        it("acknowledges mute_device widget action", async () => {
            await connect(call, widgetApi);
            const preventDefault = vi.fn();
            const mockEv = {
                preventDefault,
                detail: { video_enabled: false },
            };
            widgetApi.emit(`action:${ElementWidgetActions.DeviceMute}`, mockEv);
            expect(widgetApi.transport.reply).toHaveBeenCalledWith({ video_enabled: false }, {});
            expect(preventDefault).toHaveBeenCalled();
        });

        it("emits events when connection state changes", async () => {
            // const wait = vi.spyOn(CallModule, "waitForEvent");
            const onConnectionState = vi.fn();
            call.on(CallEvent.ConnectionState, onConnectionState);

            await connect(call, widgetApi);
            await disconnect(call, widgetApi);
            expect(onConnectionState.mock.calls).toEqual([
                [ConnectionState.Connected, ConnectionState.Disconnected],
                [ConnectionState.Disconnecting, ConnectionState.Connected],
                [ConnectionState.Disconnected, ConnectionState.Disconnecting],
            ]);

            call.off(CallEvent.ConnectionState, onConnectionState);
        });

        it("emits events when participants change", async () => {
            const onParticipants = vi.fn();
            call.session.memberships = [{ sender: alice.userId, deviceId: "alices_device" } as CallMembership];
            call.on(CallEvent.Participants, onParticipants);
            call.session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);

            expect(onParticipants.mock.calls).toEqual([[new Map([[alice, new Set(["alices_device"])]]), new Map()]]);

            call.off(CallEvent.Participants, onParticipants);
        });

        it("emits events when call type changes", async () => {
            const onCallTypeChanged = vi.fn();
            call.on(CallEvent.CallTypeChanged, onCallTypeChanged);
            // Should default to video when unknown
            expect(call.callType).toBe(CallType.Video);

            // Change call type to voice
            roomSession.memberships = [
                { sender: alice.userId, deviceId: "alices_device", callIntent: "audio" },
            ] as unknown as typeof roomSession.memberships;
            roomSession.getConsensusCallIntent.mockReturnValue("audio");
            roomSession.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);

            expect(call.callType).toBe(CallType.Voice);
            expect(onCallTypeChanged.mock.calls).toEqual([[CallType.Voice]]);

            // Change call type back to video
            roomSession.memberships = [
                { sender: alice.userId, deviceId: "alices_device", callIntent: "video" },
            ] as unknown as typeof roomSession.memberships;
            roomSession.getConsensusCallIntent.mockReturnValue("video");
            roomSession.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);

            expect(call.callType).toBe(CallType.Video);
            expect(onCallTypeChanged.mock.calls).toEqual([[CallType.Voice], [CallType.Video]]);

            call.off(CallEvent.CallTypeChanged, onCallTypeChanged);
        });

        it.each([undefined, RoomType.ElementVideo, RoomType.UnstableCall])(
            "keeps a connected call alive when navigating away with no echoed memberships (%s)",
            async (roomType) => {
                vi.spyOn(room, "getType").mockReturnValue(roomType);
                call.presented = true;
                await connect(call, widgetApi);
                ActiveWidgetStore.instance.setWidgetPersistence(call.widget.id, room.roomId, true);
                const onDestroy = vi.fn();
                call.on(CallEvent.Destroy, onDestroy);
                expect(call.session.memberships).toHaveLength(0);

                call.presented = false;

                expect(onDestroy).not.toHaveBeenCalled();
                expect(call.connected).toBe(true);
                expect(ActiveWidgetStore.instance.getWidgetPersistence(call.widget.id, room.roomId)).toBe(true);
            },
        );

        it("keeps a connected off-screen call alive when the session manager reports an empty session", async () => {
            await connect(call, widgetApi);
            const onDestroy = vi.fn();
            call.on(CallEvent.Destroy, onDestroy);

            client.matrixRTC.emit(MatrixRTCSessionManagerEvents.SessionEnded, room.roomId, call.session);

            expect(onDestroy).not.toHaveBeenCalled();
            expect(call.connected).toBe(true);
        });

        it("still destroys an empty lobby when navigating away", () => {
            call.presented = true;
            const onDestroy = vi.fn();
            call.on(CallEvent.Destroy, onDestroy);

            call.presented = false;

            expect(onDestroy).toHaveBeenCalledOnce();
        });

        it("ends the call immediately if the session ended", async () => {
            await connect(call, widgetApi);
            const onDestroy = vi.fn();
            call.on(CallEvent.Destroy, onDestroy);
            await disconnect(call, widgetApi);
            // this will be called automatically
            // disconnect -> widget sends state event -> session manager notices no-one left
            client.matrixRTC.emit(
                MatrixRTCSessionManagerEvents.SessionEnded,
                room.roomId,
                {} as unknown as MatrixRTCSession,
            );
            expect(onDestroy).toHaveBeenCalled();
            call.off(CallEvent.Destroy, onDestroy);
        });

        it("clears widget persistence when destroyed", async () => {
            const destroyPersistentWidgetSpy = vi.spyOn(ActiveWidgetStore.instance, "destroyPersistentWidget");
            call.destroy();
            expect(destroyPersistentWidgetSpy).toHaveBeenCalled();
        });
    });

    describe("instance in a video room", () => {
        let call: ElementCall;
        let widget: Widget;
        let widgetApi: Mocked<ClientWidgetApi>;

        beforeEach(async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            vi.setSystemTime(0);

            vi.spyOn(room, "getType").mockReturnValue(RoomType.UnstableCall);

            ElementCall.create(room);
            const maybeCall = ElementCall.get(room);
            if (maybeCall === null) throw new Error("Failed to create call");
            call = maybeCall;

            ({ widget, widgetApi } = setUpWidget(call));
        });

        afterEach(() => cleanUpCallAndWidget(call, widget));

        it("doesn't end the call when the last participant leaves", async () => {
            await connect(call, widgetApi);
            const onDestroy = vi.fn();
            call.on(CallEvent.Destroy, onDestroy);
            await disconnect(call, widgetApi);
            expect(onDestroy).not.toHaveBeenCalled();
            call.off(CallEvent.Destroy, onDestroy);
        });

        it("handles remote disconnection and reconnect right after", async () => {
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            await connect(call, widgetApi);
            expect(call.connectionState).toBe(ConnectionState.Connected);

            widgetApi.emit(`action:${ElementWidgetActions.HangupCall}`, new CustomEvent("widgetapirequest", {}));
            // We should now be able to reconnect without manually starting the widget
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            await connect(call, widgetApi, false);
            await waitFor(() => expect(call.connectionState).toBe(ConnectionState.Connected), { interval: 5 });
        });
    });
    describe("create call", () => {
        beforeEach(async () => {
            setRoomMembers(["@user:example.com", "@user2:example.com", "@user4:example.com"]);
        });
        it("don't sent notify event if there are existing room call members", async () => {
            vi.spyOn(MatrixRTCSession, "sessionMembershipsForSlot").mockResolvedValue([
                { application: "m.call", callId: "" } as unknown as Mocked<CallMembership>,
            ]);
            const sendEventSpy = vi.spyOn(room.client, "sendEvent");
            ElementCall.create(room);
            expect(sendEventSpy).not.toHaveBeenCalled();
        });
    });
});

describe("ElementCall with the React component embedding", () => {
    let client: ReturnType<typeof setUpClientRoomAndStores>["client"];
    let room: Room;
    let call: ElementCall;

    beforeEach(() => {
        enabledSettings.add("feature_element_call_react");
        ({ client, room } = setUpClientRoomAndStores());
        ElementCall.create(room);
        const maybeCall = Call.get(room);
        if (!(maybeCall instanceof ElementCall)) throw new Error("Failed to create call");
        call = maybeCall;
    });

    afterEach(() => {
        call.destroy();
        enabledSettings.delete("feature_element_call_react");
        cleanUpClientRoomAndStores(client, room);
        vi.useRealTimers();
    });

    it("clears the soundboard transport when closing and refuses registration after destruction", () => {
        const transport = { send: vi.fn(), subscribe: vi.fn() };
        const changed = vi.fn();
        call.on(CallEvent.SoundboardTransport, changed);
        call.handleSoundboardTransport(transport);
        call.handleSoundboardTransport(transport);
        expect(call.soundboardTransport).toBe(transport);
        expect(changed).toHaveBeenCalledOnce();
        call.close();
        expect(call.soundboardTransport).toBeNull();
        expect(changed).toHaveBeenCalledTimes(2);
        call.destroy();
        call.handleSoundboardTransport(transport);
        expect(call.soundboardTransport).toBeNull();
        expect(changed).toHaveBeenCalledTimes(2);
    });

    it("clears the remote play transport when closing and refuses it after destruction", () => {
        const transport = {
            localIdentity: "me",
            connected: true,
            sendInput: vi.fn(),
            sendOffer: vi.fn(),
            subscribe: vi.fn(),
            remoteIdentities: vi.fn(),
        };
        const changed = vi.fn();
        call.on(CallEvent.RemotePlayTransport, changed);
        call.handleRemotePlayTransport(transport);
        call.handleRemotePlayTransport(transport);
        expect(call.remotePlayTransport).toBe(transport);
        expect(changed).toHaveBeenCalledOnce();
        call.close();
        expect(call.remotePlayTransport).toBeNull();
        expect(changed).toHaveBeenCalledTimes(2);
        call.destroy();
        call.handleRemotePlayTransport(transport);
        expect(call.remotePlayTransport).toBeNull();
    });

    /** Runs with the real Element Call component selected, which the test setup otherwise swaps for its mock. */
    function withRealComponent(): () => void {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
            name === "Developer.elementCallMockComponent" ? false : getValue(name, ...args),
        );
        return () => vi.mocked(SettingsStore.getValue).mockImplementation(getValue);
    }

    it("sends the membership of a join that skips the lobby at once, while the user still wants the call", async () => {
        enabledSettings.add("feature_desktop_shell");
        const restore = withRealComponent();
        try {
            vi.mocked(joinElementCallEarly).mockClear();
            vi.useFakeTimers();
            call.setJoinRequested(true);
            // Once the join is on screen.
            expect(joinElementCallEarly).not.toHaveBeenCalled();
            vi.advanceTimersByTime(AFTER_PAINT_DEADLINE_MS);
            await vi.waitFor(() => expect(joinElementCallEarly).toHaveBeenCalled());
            expect(joinElementCallEarly).toHaveBeenCalledExactlyOnceWith(client, room.roomId, {
                intent: call.componentOptions.intent,
                config: call.componentOptions.config,
                stillWanted: expect.any(Function),
            });
            const { stillWanted } = vi.mocked(joinElementCallEarly).mock.calls[0]![2];
            expect(stillWanted()).toBe(true);
            call.setJoinRequested(false);
            expect(stillWanted()).toBe(false);
        } finally {
            restore();
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("joins no call session early for the mock component", () => {
        enabledSettings.add("feature_desktop_shell");
        try {
            vi.mocked(joinElementCallEarly).mockClear();
            vi.useFakeTimers();
            call.setJoinRequested(true);
            vi.advanceTimersByTime(AFTER_PAINT_DEADLINE_MS);
            expect(joinElementCallEarly).not.toHaveBeenCalled();
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("says farewell to the call as the user leaves, before the engine handles the hangup", async () => {
        enabledSettings.add("feature_desktop_shell");
        try {
            call.setJoinRequested(true);
            const disconnecting = call.disconnect();
            expect(call.session.aetherSayBye).toHaveBeenCalledOnce();
            expect(call.locallyLeaving).toBe(true);
            await disconnecting;
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("tells someone who said farewell as they left apart from someone whose connection dropped", () => {
        vi.spyOn(call.session, "aetherLeftOnPurpose").mockImplementation((userId) => userId === "@alice:example.org");
        expect(call.leftOnPurpose("@alice:example.org")).toBe(true);
        expect(call.leftOnPurpose("@bob:example.org")).toBe(false);
    });

    it("leaves a call session joined early when the user leaves before Element Call took it over", async () => {
        enabledSettings.add("feature_desktop_shell");
        const session = client.matrixRTC.getRoomSession(room);
        vi.mocked(session.isJoined).mockReturnValue(true);
        try {
            call.setJoinRequested(true);
            await call.disconnect();
            expect(session.leave).toHaveBeenCalledOnce();
        } finally {
            vi.mocked(session.isJoined).mockReturnValue(false);
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("cleans stale memberships only for this user's device while it is not in the call", async () => {
        enabledSettings.add("feature_desktop_shell");
        const session = client.matrixRTC.getRoomSession(room);
        session.isJoined = vi.fn().mockReturnValue(false);
        const member = (key: string, user: string, device: string, application = "m.call"): MatrixEvent =>
            new MatrixEvent({
                type: EventType.GroupCallMemberPrefix,
                room_id: room.roomId,
                state_key: key,
                sender: user,
                event_id: `$${key}`,
                content: { application, device_id: device, call_id: "", expires: 14_400_000, foci_preferred: [] },
            });
        room.currentState.setStateEvents([
            member("stale", client.getUserId()!, client.getDeviceId()!),
            member("other-device", client.getUserId()!, "another-device"),
            member("other-user", "@bob:example.org", client.getDeviceId()!),
            member("other-app", client.getUserId()!, client.getDeviceId()!, "other-app"),
        ]);
        client.sendStateEvent.mockClear();
        try {
            await call.clean();
            expect(client.sendStateEvent).toHaveBeenCalledOnce();
            expect(client.sendStateEvent).toHaveBeenCalledWith(
                room.roomId,
                EventType.GroupCallMemberPrefix,
                {},
                "stale",
            );
            client.sendStateEvent.mockClear();
            vi.mocked(session.isJoined).mockReturnValue(true);
            await call.clean();
            expect(client.sendStateEvent).not.toHaveBeenCalled();
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("rings a direct conversation itself, and keeps the user in it when the others leave or do not answer", () => {
        enabledSettings.add("feature_desktop_shell");
        const restore = withRealComponent();
        const dm = vi.spyOn(DMRoomMap.shared(), "getUserIdForRoomId").mockReturnValue("@bob:example.org");
        try {
            const { config } = call.getCallOptions();
            // Every way into the call, such as the timeline's Join that says nothing about the lobby, skips it.
            call.widgetGenerationParameters = {};
            expect(config).toMatchObject({ waitForCallPickup: false, autoLeaveWhenOthersLeft: false });
            expect(call.getCallOptions().config.skipLobby).toBe(true);
            expect("sendNotificationType" in config && config.sendNotificationType === undefined).toBe(true);

            expect(call.outgoingRing).toBeUndefined();
            call.setJoinRequested(true);
            // Nobody else is in this room, so there is nobody to ring, but the call follows its ringing.
            expect(call.outgoingRing).toBeNull();
            expect(call.absentUsers.size).toBe(0);
            call.reportWaitingForMedia(new Set());
            call.ringAgain();
            call.setJoinRequested(false);
            expect(call.outgoingRing).toBeNull();
        } finally {
            dm.mockRestore();
            restore();
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("leaves ringing to Element Call outside direct conversations", () => {
        enabledSettings.add("feature_desktop_shell");
        const restore = withRealComponent();
        try {
            call.setJoinRequested(true);
            expect(call.outgoingRing).toBeUndefined();
            expect(call.absentUsers.size).toBe(0);
            expect("waitForCallPickup" in call.getCallOptions().config).toBe(false);
        } finally {
            call.setJoinRequested(false);
            restore();
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("removes a membership of this device left over from a call it is no longer in", async () => {
        enabledSettings.add("feature_desktop_shell");
        vi.useFakeTimers();
        const session = call.session;
        const leftover = new MatrixEvent({
            type: EventType.GroupCallMemberPrefix,
            room_id: room.roomId,
            state_key: "leftover",
            sender: client.getUserId()!,
            event_id: "$leftover",
            content: { application: "m.call", device_id: client.getDeviceId()!, call_id: "", foci_preferred: [] },
        });
        room.currentState.setStateEvents([leftover]);
        const showMemberships = (): void => {
            session.memberships = [
                { userId: client.getUserId()!, deviceId: client.getDeviceId()!, sender: client.getUserId()! },
            ] as typeof session.memberships;
            session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], session.memberships);
        };
        client.sendStateEvent.mockClear();
        try {
            // While joining, our membership is the join's own.
            call.setJoinRequested(true);
            showMemberships();
            vi.advanceTimersByTime(OWN_LEFTOVER_GRACE_MS);
            expect(client.sendStateEvent).not.toHaveBeenCalled();

            call.setJoinRequested(false);
            showMemberships();
            vi.advanceTimersByTime(OWN_LEFTOVER_GRACE_MS - 1);
            expect(client.sendStateEvent).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);
            await vi.waitFor(() =>
                expect(client.sendStateEvent).toHaveBeenCalledWith(
                    room.roomId,
                    EventType.GroupCallMemberPrefix,
                    {},
                    "leftover",
                ),
            );
        } finally {
            session.memberships = [];
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("preserves the recovery marker when unloading before a server-confirmed hangup", () => {
        enabledSettings.add("feature_desktop_shell");
        call.handleJoined();
        const connection = vi.fn();
        call.on(CallEvent.ConnectionState, connection);
        try {
            window.dispatchEvent(new Event("beforeunload"));
            expect(connection).not.toHaveBeenCalled();
        } finally {
            call.off(CallEvent.ConnectionState, connection);
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("starts once the component reports ready, without widget messaging", async () => {
        const started = call.start({ skipLobby: true });
        call.markReady();
        await expect(started).resolves.toBeNull();
        expect(call.widgetGenerationParameters).toEqual({ skipLobby: true });
    });

    it("changes microphone state through the component handle and publishes its actual reply", async () => {
        const state = { audio_enabled: false, video_enabled: false };
        const setDeviceMute = vi.fn(async () => state);
        call.setComponentHandle({ setDeviceMute } as unknown as ElementCallHandle);
        const changed = vi.fn();
        call.on(CallEvent.DeviceMute, changed);
        await expect(call.setDeviceMute({ audio_enabled: false })).resolves.toEqual(state);
        expect(setDeviceMute).toHaveBeenCalledWith({ audio_enabled: false });
        expect(call.deviceMuteState).toEqual(state);
        expect(changed).toHaveBeenCalledWith(state);
    });

    it("hands the component to the voice pipeline and stops following it on unmount", () => {
        const attach = vi.spyOn(DesktopVoicePipeline.instance, "attach");
        const detach = vi.fn();
        attach.mockReturnValue(detach);
        const handle = { configureMedia: vi.fn() } as unknown as ElementCallHandle;
        call.setComponentHandle(handle);
        expect(attach).toHaveBeenCalledWith(handle);
        call.setComponentHandle(null);
        expect(detach).toHaveBeenCalledOnce();
        attach.mockRestore();
    });

    it("sends nothing to a component outside the desktop shell", () => {
        const configureMedia = vi.fn();
        call.setComponentHandle({ configureMedia } as unknown as ElementCallHandle);
        expect(configureMedia).not.toHaveBeenCalled();
    });

    it("reports a missing component rather than pretending to mute", async () => {
        await expect(call.setDeviceMute({ audio_enabled: false })).rejects.toThrow("not ready");
        expect(call.deviceMuteState).toBeUndefined();
    });

    describe("connection statistics", () => {
        const measured = {
            ...emptyCallConnectionStats("connected"),
            quality: "good" as const,
            rttMs: 17,
            averageRttMs: 17,
            outboundPacketLossPercent: 0,
            history: [17],
        };

        it("distinguishes joining the Matrix call from connecting the media transport", () => {
            call.setComponentHandle({} as ElementCallHandle);
            call.handleJoined();
            expect(call.connectionState).toBe(ConnectionState.Connected);
            expect(call.connectionStats).toEqual(emptyCallConnectionStats("connecting"));
            call.handleConnectionStats(measured);
            expect(call.connectionStats).toEqual(measured);
        });

        it("keeps a join in progress while the component's call session has not started", () => {
            const states: string[] = [];
            call.on(CallEvent.ConnectionStats, (stats) => states.push(stats.state));
            call.setComponentHandle({} as ElementCallHandle);
            // Before joining, the component reports its idle session as disconnected.
            call.handleConnectionStats(emptyCallConnectionStats("disconnected"));
            call.handleJoined();
            call.handleConnectionStats(emptyCallConnectionStats("disconnected"));
            expect(call.connectionStats).toEqual(emptyCallConnectionStats("connecting"));
            call.handleConnectionStats(measured);
            expect(states).toEqual(["connecting", "disconnected", "connecting", "connected"]);
            // Once media has connected, a disconnected report is a real loss of the connection.
            call.handleConnectionStats(emptyCallConnectionStats("disconnected"));
            expect(call.connectionStats).toEqual(emptyCallConnectionStats("disconnected"));
        });

        it("treats a new join after hanging up as connecting again", () => {
            call.setComponentHandle({} as ElementCallHandle);
            call.handleJoined();
            call.handleConnectionStats(measured);
            call.handleHangup();
            call.handleJoined();
            call.handleConnectionStats(emptyCallConnectionStats("disconnected"));
            expect(call.connectionStats).toEqual(emptyCallConnectionStats("connecting"));
        });

        it("validates reports, copies history and only publishes changes", () => {
            const changed = vi.fn();
            call.on(CallEvent.ConnectionStats, changed);
            call.handleConnectionStats({ ...measured, rttMs: Number.NaN });
            expect(changed).not.toHaveBeenCalled();
            const history = [17];
            call.handleConnectionStats({ ...measured, history });
            history.push(999);
            expect(call.connectionStats.history).toEqual([17]);
            call.handleConnectionStats(measured);
            expect(changed).toHaveBeenCalledTimes(1);
        });

        it.each(["unmount", "hangup", "close"])("clears measurements on %s", (reason) => {
            call.setComponentHandle({} as ElementCallHandle);
            call.handleConnectionStats(measured);
            if (reason === "unmount") call.setComponentHandle(null);
            else if (reason === "hangup") call.handleHangup();
            else call.handleClose();
            expect(call.connectionStats).toEqual(emptyCallConnectionStats("disconnected"));
        });
    });

    describe("speaking activity", () => {
        const aliceId = "@alice:example.org";
        const bobId = "@bob:example.org";

        beforeEach(() => {
            call.session.memberships = [
                { sender: aliceId, deviceId: "alice1" },
                { sender: aliceId, deviceId: "alice2" },
                { sender: bobId, deviceId: "bob1" },
            ] as CallMembership[];
            call.session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);
        });

        it("tracks overlapping soundboard clips independently and clears them on hangup", () => {
            call.handleJoined();
            const first = call.beginSoundboardPlayback(aliceId);
            const second = call.beginSoundboardPlayback(aliceId);
            const remote = call.beginSoundboardPlayback(bobId);
            expect(call.soundboardUserIds).toEqual(new Set([aliceId, bobId]));
            first();
            first();
            expect(call.soundboardUserIds).toEqual(new Set([aliceId, bobId]));
            second();
            expect(call.soundboardUserIds).toEqual(new Set([bobId]));
            call.handleHangup();
            expect(call.soundboardUserIds.size).toBe(0);
            remote();
            call.beginSoundboardPlayback(aliceId);
            expect(call.soundboardUserIds.size).toBe(0);
        });

        it("reports distinct local and remote speakers only while connected", () => {
            call.handleSpeakingUsers([aliceId]);
            expect(call.speakingUserIds.size).toBe(0);
            call.handleJoined();
            const changed = vi.fn();
            call.on(CallEvent.SpeakingUsers, changed);
            call.handleSpeakingUsers([aliceId, bobId, aliceId, "@unknown:example.org"]);
            expect(call.speakingUserIds).toEqual(new Set([aliceId, bobId]));
            expect(changed).toHaveBeenCalledTimes(1);
            call.handleSpeakingUsers([bobId, aliceId]);
            expect(changed).toHaveBeenCalledTimes(1);
            call.handleSpeakingUsers([]);
            expect(call.speakingUserIds.size).toBe(0);
            expect(changed).toHaveBeenLastCalledWith(new Set());
        });

        it("clears local speech on mute and ignores late activity for the muted microphone", () => {
            call.handleJoined();
            call.handleSpeakingUsers([aliceId, bobId]);
            call.handleDeviceMute({ audio_enabled: false, video_enabled: false });
            expect(call.speakingUserIds).toEqual(new Set([bobId]));
            call.handleSpeakingUsers([aliceId, bobId]);
            expect(call.speakingUserIds).toEqual(new Set([bobId]));
            call.handleDeviceMute({ audio_enabled: true, video_enabled: false });
            call.handleSpeakingUsers([aliceId]);
            expect(call.speakingUserIds).toEqual(new Set([aliceId]));
        });

        it("keeps a user speaking until their final participating device leaves", () => {
            call.handleJoined();
            call.handleSpeakingUsers([aliceId, bobId]);
            call.session.memberships = call.session.memberships.filter((member) => member.deviceId !== "alice1");
            call.session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);
            expect(call.speakingUserIds).toEqual(new Set([aliceId, bobId]));
            call.session.memberships = call.session.memberships.filter((member) => member.sender !== aliceId);
            call.session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);
            expect(call.speakingUserIds).toEqual(new Set([bobId]));
        });

        it.each(["hangup", "unmount", "close"])("clears speaking activity on %s", (reason) => {
            call.handleJoined();
            call.handleSpeakingUsers([aliceId, bobId]);
            if (reason === "hangup") call.handleHangup();
            else if (reason === "unmount") call.setComponentHandle(null);
            else call.handleClose();
            expect(call.speakingUserIds.size).toBe(0);
        });
    });

    it("says when each device's current membership began", () => {
        call.session.memberships = [
            { sender: "@alice:example.org", deviceId: "PHONE", createdTs: () => 1_000 },
            { sender: "@alice:example.org", deviceId: "LAPTOP", createdTs: () => 2_000 },
            // Someone else's membership claiming Alice's device does not count.
            { sender: "@mallory:example.org", deviceId: "DESK", createdTs: () => 3_000 },
        ] as unknown as typeof call.session.memberships;
        expect(call.deviceJoinedAt("@alice:example.org", "LAPTOP")).toBe(2_000);
        expect(call.deviceJoinedAt("@alice:example.org", "DESK")).toBeUndefined();
        expect(call.deviceJoinedAt("@bob:example.org", "PHONE")).toBeUndefined();
    });

    describe("screen sharing", () => {
        const sharing = {
            available: true,
            sharing: false,
            remoteSharerIds: ["@alice:example.org"],
            remoteSharerIdentities: ["@alice:example.org:ALICE"],
        };

        it("publishes each change in screen sharing once", () => {
            const changed = vi.fn();
            call.on(CallEvent.ScreenShare, changed);
            expect(call.screenShare).toEqual(NO_SCREEN_SHARE);
            call.handleScreenShare(sharing);
            call.handleScreenShare({ ...sharing, remoteSharerIds: ["@alice:example.org"] });
            expect(changed).toHaveBeenCalledExactlyOnceWith(sharing);
            call.handleScreenShare({ ...sharing, sharing: true });
            expect(changed).toHaveBeenCalledTimes(2);
            expect(call.screenShare.sharing).toBe(true);
        });

        it("publishes a share moving to another of the same person's devices", () => {
            const changed = vi.fn();
            call.handleScreenShare(sharing);
            call.on(CallEvent.ScreenShare, changed);
            call.handleScreenShare({ ...sharing, remoteSharerIdentities: ["@alice:example.org:PHONE"] });
            expect(changed).toHaveBeenCalledOnce();
        });

        it("floats only while someone else is sharing a screen", () => {
            expect(call.floatsOffScreen).toBe(false);
            call.handleScreenShare({ ...sharing, remoteSharerIds: [], sharing: true });
            expect(call.floatsOffScreen).toBe(false);
            call.handleScreenShare(sharing);
            expect(call.floatsOffScreen).toBe(true);
            // A stage that shows the call's streams lets a watched stream float on its own instead.
            const stage = {};
            call.streamWatching.setStreams(stage, []);
            expect(call.floatsOffScreen).toBe(false);
            call.streamWatching.stopReporting(stage);
            expect(call.floatsOffScreen).toBe(true);
            enabledSettings.delete("feature_element_call_react");
            call.handleScreenShare(NO_SCREEN_SHARE);
            expect(call.floatsOffScreen).toBe(true);
        });

        it("forgets which streams the user watched when the call closes", () => {
            const stage = {};
            const share = {
                id: "s-alice",
                userId: "@alice:example.org",
                identity: "@alice:example.org:ALICE",
                displayName: "Alice",
                local: false,
                videoEnabled: true,
                audioEnabled: true,
                unencryptedWarning: false,
                encryptionStatus: "okay" as const,
                video: null,
                streamAudioVolume: null,
            };
            call.streamWatching.setStreams(stage, [share]);
            call.streamWatching.watch("@alice:example.org:ALICE");
            expect(call.streamWatching.watchedStream).toBe(share);
            call.handleClose();
            expect(call.streamWatching.watchedStream).toBeNull();
            expect(call.streamWatching.presented).toBe(false);
        });

        it("toggles our screen share through the component handle", async () => {
            const toggleScreenSharing = vi.fn(async () => {});
            call.setComponentHandle({ toggleScreenSharing } as unknown as ElementCallHandle);
            await call.toggleScreenShare();
            expect(toggleScreenSharing).toHaveBeenCalledOnce();
        });

        it("reports a missing component rather than pretending to share", async () => {
            await expect(call.toggleScreenShare()).rejects.toThrow("not ready");
        });

        it.each(["unmount", "close"])("forgets screen sharing on %s", (reason) => {
            call.setComponentHandle({} as ElementCallHandle);
            call.handleScreenShare(sharing);
            if (reason === "unmount") call.setComponentHandle(null);
            else call.handleClose();
            expect(call.screenShare).toEqual(NO_SCREEN_SHARE);
        });
    });

    it("mutes playback through Element Call's host audio API and announces the deafen", () => {
        const setAudioEnabled = vi.fn();
        const setDeafened = vi.fn(async () => {});
        vi.stubGlobal("controls", { setAudioEnabled });
        call.setComponentHandle({ setDeafened } as unknown as ElementCallHandle);
        try {
            call.setAudioOutputEnabled(false);
            expect(setAudioEnabled).toHaveBeenLastCalledWith(false);
            expect(setDeafened).toHaveBeenLastCalledWith(true);
            call.setAudioOutputEnabled(true);
            expect(setAudioEnabled).toHaveBeenLastCalledWith(true);
            expect(setDeafened).toHaveBeenLastCalledWith(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    describe("voice states", () => {
        const alice = { userId: "@alice:example.org", muted: true, deafened: false };

        it("publishes each change in who is muted or deafened once", () => {
            const changed = vi.fn();
            call.on(CallEvent.VoiceStates, changed);
            expect(call.voiceStates.size).toBe(0);
            call.handleVoiceStates([alice]);
            call.handleVoiceStates([{ ...alice }]);
            expect(changed).toHaveBeenCalledTimes(1);
            expect(call.voiceStates.get(alice.userId)).toEqual(alice);
            call.handleVoiceStates([{ ...alice, deafened: true }]);
            expect(changed).toHaveBeenCalledTimes(2);
            expect(call.voiceStates.get(alice.userId)?.deafened).toBe(true);
        });

        it("shows our own deafen at once, whatever the call reports", () => {
            vi.stubGlobal("controls", { setAudioEnabled: vi.fn() });
            const ownUserId = client.getUserId()!;
            const own = { userId: ownUserId, muted: false, deafened: false };
            const bob = { userId: "@bob:example.org", muted: true, deafened: false };
            try {
                call.handleVoiceStates([bob, own]);
                call.setAudioOutputEnabled(false);
                expect(call.voiceStates.get(ownUserId)).toEqual({ ...own, muted: true, deafened: true });
                expect(call.voiceStates.get(bob.userId)).toEqual(bob);

                // A later report from the call keeps our own deafen
                call.handleVoiceStates([{ ...bob, muted: false }, own]);
                expect(call.voiceStates.get(ownUserId)?.deafened).toBe(true);

                call.setAudioOutputEnabled(true);
                expect(call.voiceStates.get(ownUserId)).toEqual(own);
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it.each(["unmount", "close"])("forgets voice states on %s", (reason) => {
            call.setComponentHandle({} as ElementCallHandle);
            call.handleVoiceStates([alice]);
            if (reason === "unmount") call.setComponentHandle(null);
            else call.handleClose();
            expect(call.voiceStates.size).toBe(0);
        });
    });

    it("times out if the component never reports ready", async () => {
        vi.useFakeTimers();
        const started = call.start({});
        await Promise.all([
            expect(started).rejects.toThrow("not ready; timed out"),
            vi.advanceTimersByTimeAsync(16000),
        ]);
    });

    const mediaConnected = (): void =>
        call.handleConnectionStats({
            state: "connected",
            quality: "good",
            rttMs: 20,
            averageRttMs: 20,
            outboundPacketLossPercent: 0,
            history: [20],
        });

    it("plays join and leave once from stage lifecycle callbacks without a mounted dock", () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            call.handleJoined();
            call.handleJoined();
            mediaConnected();
            expect(playDesktopVoiceSound).toHaveBeenCalledExactlyOnceWith("join");
            call.setLocalLeavePending(true);
            expect(playDesktopVoiceSound).toHaveBeenCalledTimes(1);
            call.handleHangup();
            call.handleClose();
            expect(vi.mocked(playDesktopVoiceSound).mock.calls).toEqual([["join"], ["leave"]]);
            call.handleJoined();
            mediaConnected();
            expect(vi.mocked(playDesktopVoiceSound).mock.calls).toEqual([["join"], ["leave"], ["join"]]);
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("plays the leave cue as the user leaves, before the engine acknowledges it, and only once", async () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            call.handleJoined();
            mediaConnected();
            const leaving = call.disconnect();
            // No await: the cue answers the click, ahead of the engine's teardown.
            expect(vi.mocked(playDesktopVoiceSound).mock.calls).toEqual([["join"], ["leave"]]);
            await leaving;
            call.handleHangup();
            expect(vi.mocked(playDesktopVoiceSound).mock.calls).toEqual([["join"], ["leave"]]);
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("shows the call as asked for from a start that skips the lobby until the user leaves", async () => {
        enabledSettings.add("feature_desktop_shell");
        const requested = vi.fn();
        call.on(CallEvent.JoinRequested, requested);
        try {
            const started = call.start({ skipLobby: true });
            expect(call.joinRequested).toBe(true);
            expect(requested).toHaveBeenCalledExactlyOnceWith(true);
            call.markReady();
            await started;
            call.handleJoined();
            expect(call.joinRequested).toBe(true);
            call.handleHangup();
            expect(call.joinRequested).toBe(false);
            expect(requested).toHaveBeenLastCalledWith(false);
        } finally {
            call.off(CallEvent.JoinRequested, requested);
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("is no longer leaving once asked for again", () => {
        // The same call is reused for the next join: the last leave must not hide it while it joins.
        call.setLocalLeavePending(true);
        expect(call.locallyLeaving).toBe(true);
        call.setJoinRequested(true);
        expect(call.locallyLeaving).toBe(false);
    });

    it("does not show a call opened in its lobby as asked for", async () => {
        enabledSettings.add("feature_desktop_shell");
        try {
            const started = call.start({ skipLobby: false });
            expect(call.joinRequested).toBe(false);
            call.markReady();
            await started;
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("waits for media to connect before the join cue, and does not replay it on reconnects", () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            call.handleJoined();
            expect(playDesktopVoiceSound).not.toHaveBeenCalled();
            mediaConnected();
            expect(playDesktopVoiceSound).toHaveBeenCalledExactlyOnceWith("join");
            call.handleConnectionStats({ ...call.connectionStats, state: "reconnecting" });
            mediaConnected();
            expect(playDesktopVoiceSound).toHaveBeenCalledTimes(1);
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("plays no join cue when media connects while the join is being abandoned", () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            call.handleJoined();
            call.setLocalLeavePending(true);
            mediaConnected();
            call.handleHangup();
            call.handleClose();
            expect(playDesktopVoiceSound).not.toHaveBeenCalled();
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("plays no cues for a join abandoned before media connected", () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            call.handleJoined();
            call.handleHangup();
            call.handleClose();
            mediaConnected();
            expect(playDesktopVoiceSound).not.toHaveBeenCalled();
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("does not play lifecycle cues for a lobby that was never joined", () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            call.handleHangup();
            call.handleClose();
            expect(playDesktopVoiceSound).not.toHaveBeenCalled();
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("plays one leave cue when the dock requests a disconnect and the engine echoes hangup", async () => {
        enabledSettings.add("feature_desktop_shell");
        vi.mocked(playDesktopVoiceSound).mockClear();
        try {
            vi.spyOn(DesktopVoicePipeline.instance, "attach").mockReturnValue(() => {});
            call.setComponentHandle({ hangUp: vi.fn(async () => call.handleHangup()) } as unknown as ElementCallHandle);
            call.handleJoined();
            mediaConnected();
            await call.disconnect();
            call.handleHangup();
            call.handleClose();
            expect(vi.mocked(playDesktopVoiceSound).mock.calls).toEqual([["join"], ["leave"]]);
        } finally {
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("keeps lifecycle cues disabled outside the desktop shell", () => {
        vi.mocked(playDesktopVoiceSound).mockClear();
        call.handleJoined();
        call.handleHangup();
        expect(playDesktopVoiceSound).not.toHaveBeenCalled();
    });

    it("tracks the connection state through the control plane", () => {
        const onClose = vi.fn();
        call.on(CallEvent.Close, onClose);

        call.handleJoined();
        expect(call.connectionState).toBe(ConnectionState.Connected);
        call.handleHangup();
        expect(call.connectionState).toBe(ConnectionState.Disconnected);
        expect(onClose).not.toHaveBeenCalled();

        call.handleJoined();
        call.handleClose();
        expect(call.connectionState).toBe(ConnectionState.Disconnected);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("waits for a fresh component after closing", async () => {
        call.markReady();
        await call.start({});
        call.handleClose();

        vi.useFakeTimers();
        const restarted = call.start({});
        await Promise.all([
            expect(restarted).rejects.toThrow("not ready; timed out"),
            vi.advanceTimersByTimeAsync(16000),
        ]);
    });

    it("hides only this device immediately while the server and engine finish leaving", async () => {
        const alice = room.getMember(client.getUserId()!)!;
        const bob = room.getMember("@bob:example.org")!;
        const memberships = [
            { sender: alice.userId, deviceId: client.getDeviceId()! },
            { sender: bob.userId, deviceId: client.getDeviceId()! },
        ] as CallMembership[];
        call.session.memberships = memberships;
        call.session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);
        call.handleJoined();
        const hangup = Promise.withResolvers<void>();
        call.setComponentHandle({ hangUp: () => hangup.promise } as unknown as ElementCallHandle);
        enabledSettings.add("feature_desktop_shell");
        try {
            const leaving = call.disconnect();
            expect(call.locallyLeaving).toBe(true);
            expect(call.connectionState).toBe(ConnectionState.Disconnecting);
            expect(call.participants.has(alice)).toBe(false);
            expect(call.participants.has(bob)).toBe(true);
            expect(call.session.memberships).toBe(memberships);
            call.session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], []);
            expect(call.participants.has(alice)).toBe(false);

            hangup.resolve();
            await leaving;
            expect(call.participants.has(alice)).toBe(false);
            call.handleJoined();
            expect(call.locallyLeaving).toBe(false);
            expect(call.participants.has(alice)).toBe(true);
        } finally {
            hangup.resolve();
            enabledSettings.delete("feature_desktop_shell");
        }
    });

    it("preserves another device's membership when locally leaving and supports rollback", () => {
        const alice = room.getMember(client.getUserId()!)!;
        call.session.memberships = [
            { sender: alice.userId, deviceId: client.getDeviceId()! },
            { sender: alice.userId, deviceId: "other-device" },
        ] as CallMembership[];
        call.setLocalLeavePending(true);
        expect(call.participants.get(alice)).toEqual(new Set(["other-device"]));
        const changed = vi.fn();
        call.on(CallEvent.Participants, changed);
        call.setLocalLeavePending(true);
        expect(changed).not.toHaveBeenCalled();
        call.setLocalLeavePending(false);
        expect(call.participants.get(alice)).toEqual(new Set([client.getDeviceId(), "other-device"]));
    });

    it("disconnects by asking the component to hang up and waiting for its reply", async () => {
        call.handleJoined();
        const hangUp = vi.fn(async () => {
            call.handleHangup(); // as the component would, before acknowledging
        });
        call.setComponentHandle({ hangUp } as unknown as ElementCallHandle);
        const onClose = vi.fn();
        call.on(CallEvent.Close, onClose);

        await call.disconnect();
        expect(hangUp).toHaveBeenCalledTimes(1);
        expect(call.connectionState).toBe(ConnectionState.Disconnected);
        expect(onClose).toHaveBeenCalled();
    });

    it.each(["already stopped", "missing component", "failed hangup"])(
        "dismisses the desktop call and its persistent controls after %s",
        async (failure) => {
            const close = vi.fn();
            call.on(CallEvent.Close, close);
            const release = vi.spyOn(ActiveWidgetStore.instance, "destroyPersistentWidget");
            ActiveWidgetStore.instance.setWidgetPersistence(call.widget.id, call.widget.roomId, true);
            if (failure !== "already stopped") call.handleJoined();
            if (failure === "failed hangup")
                call.setComponentHandle({
                    hangUp: vi.fn().mockRejectedValue(new Error("Engine stopped")),
                    configureMedia: vi.fn().mockResolvedValue(undefined),
                } as unknown as ElementCallHandle);
            enabledSettings.add("feature_desktop_shell");
            try {
                await call.disconnect();
                expect(call.connectionState).toBe(ConnectionState.Disconnected);
                expect(close).toHaveBeenCalledOnce();
                expect(release).toHaveBeenCalledWith(call.widget.id, call.widget.roomId);
                expect(ActiveWidgetStore.instance.getWidgetPersistence(call.widget.id, call.widget.roomId)).toBe(false);
            } finally {
                enabledSettings.delete("feature_desktop_shell");
                call.off(CallEvent.Close, close);
                release.mockRestore();
            }
        },
    );

    it("cleans up a timed-out desktop hangup and shares concurrent leave requests", async () => {
        const hangUp = vi.fn(() => new Promise<void>(() => {}));
        call.setComponentHandle({ hangUp } as unknown as ElementCallHandle);
        call.handleJoined();
        enabledSettings.add("feature_desktop_shell");
        vi.useFakeTimers();
        const close = vi.fn();
        call.on(CallEvent.Close, close);
        try {
            const first = call.disconnect();
            const second = call.disconnect();
            expect(hangUp).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(16_000);
            await Promise.all([first, second]);
            expect(call.connectionState).toBe(ConnectionState.Disconnected);
            expect(close).toHaveBeenCalledOnce();
        } finally {
            enabledSettings.delete("feature_desktop_shell");
            call.off(CallEvent.Close, close);
            vi.useRealTimers();
        }
    });

    it("fails to disconnect when no component is listening", async () => {
        call.handleJoined();
        await expect(call.disconnect()).rejects.toThrow("no Element Call component is mounted");
    });

    it("fails to disconnect when the component cannot hang up", async () => {
        call.handleJoined();
        call.setComponentHandle({
            hangUp: async () => {
                throw new Error("Nothing in Element Call can hang up right now");
            },
        } as unknown as ElementCallHandle);
        await expect(call.disconnect()).rejects.toThrow("Nothing in Element Call can hang up right now");
    });

    describe("getCallOptions", () => {
        it("derives the intent and Element Web's overrides for a group call", () => {
            call.widgetGenerationParameters = { skipLobby: true };
            const { intent, config } = call.getCallOptions();
            expect(intent).toBe(ElementCallIntent.StartCall);
            expect(config).toMatchObject({
                skipLobby: true,
                background: "solid",
            });
            expect(config.returnToLobby).toBeUndefined();
        });

        it("announces no voice channel call in the desktop shell, but leaves other rooms' calls as they were", () => {
            const original = call.getCallOptions().config;
            expect("sendNotificationType" in original).toBe(false);
            enabledSettings.add("feature_desktop_shell");
            const isCallRoom = vi.spyOn(room, "isCallRoom").mockReturnValue(true);
            try {
                const { config } = call.getCallOptions();
                expect("sendNotificationType" in config).toBe(true);
                expect(config.sendNotificationType).toBeUndefined();
                isCallRoom.mockReturnValue(false);
                expect("sendNotificationType" in call.getCallOptions().config).toBe(false);
            } finally {
                isCallRoom.mockRestore();
                enabledSettings.delete("feature_desktop_shell");
            }
        });

        it("decides the component's options once per call, until the call is closed", () => {
            call.widgetGenerationParameters = { skipLobby: true };
            const options = call.componentOptions;
            expect(options.config.skipLobby).toBe(true);

            // What the options are computed from may change under a running call; the component must not see it
            call.widgetGenerationParameters = { skipLobby: false };
            expect(call.componentOptions).toBe(options);

            call.close();
            expect(call.componentOptions).not.toBe(options);
            expect(call.componentOptions.config.skipLobby).toBe(false);
        });

        it("uses the voice intent and leaves the lobby decision to Element Call by default", () => {
            call.widgetGenerationParameters = { voiceOnly: true };
            const { intent, config } = call.getCallOptions();
            expect(intent).toBe(ElementCallIntent.StartCallVoice);
            expect(config.skipLobby).toBeUndefined();
        });

        it("always returns to the lobby and never skips it in video rooms", () => {
            vi.spyOn(room, "isElementVideoRoom").mockReturnValue(true);
            call.widgetGenerationParameters = { skipLobby: true };
            const { intent, config } = call.getCallOptions();
            expect(intent).toBe(ElementCallIntent.JoinExisting);
            expect(config).toMatchObject({ returnToLobby: true, skipLobby: false });
        });

        it("joins desktop voice channels immediately with voice-only media", () => {
            vi.spyOn(room, "isCallRoom").mockReturnValue(true);
            enabledSettings.add("feature_desktop_shell");
            try {
                const { intent, config } = call.getCallOptions();
                expect(intent).toBe(ElementCallIntent.JoinExistingVoice);
                expect(config).toMatchObject({ returnToLobby: true, skipLobby: true });
            } finally {
                enabledSettings.delete("feature_desktop_shell");
            }
        });

        it("shows the lobby of a desktop voice channel when the user always previews video", () => {
            vi.spyOn(room, "isCallRoom").mockReturnValue(true);
            enabledSettings.add("feature_desktop_shell");
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                name === "desktopAlwaysPreviewVideo" ? (true as never) : getValue(name, ...args),
            );
            try {
                expect(call.getCallOptions().config).toMatchObject({ returnToLobby: true, skipLobby: false });
            } finally {
                vi.mocked(SettingsStore.getValue).mockImplementation(getValue);
                enabledSettings.delete("feature_desktop_shell");
            }
        });

        it("joins a desktop voice channel without its lobby when asked to, even when the user always previews video", () => {
            vi.spyOn(room, "isCallRoom").mockReturnValue(true);
            enabledSettings.add("feature_desktop_shell");
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                name === "desktopAlwaysPreviewVideo" ? (true as never) : getValue(name, ...args),
            );
            try {
                // As Watch Stream does: the call starts asking to skip its lobby.
                call.widgetGenerationParameters = { skipLobby: true };
                expect(call.componentOptions.config).toMatchObject({ returnToLobby: true, skipLobby: true });
            } finally {
                vi.mocked(SettingsStore.getValue).mockImplementation(getValue);
                enabledSettings.delete("feature_desktop_shell");
            }
        });

        /** A mounted call component; the desktop shell's voice settings are left out of these tests. */
        const lobbyHandle = (): ElementCallHandle => {
            vi.spyOn(DesktopVoicePipeline.instance, "attach").mockReturnValue(() => {});
            return {} as ElementCallHandle;
        };

        it.each([
            ["left", false],
            ["still shown", true],
        ])(
            "joins without the lobby when asked to after the lobby was opened and %s without joining",
            async (_, lobbyShown) => {
                vi.spyOn(room, "isCallRoom").mockReturnValue(true);
                enabledSettings.add("feature_desktop_shell");
                const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
                vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                    name === "desktopAlwaysPreviewVideo" ? (true as never) : getValue(name, ...args),
                );
                const restarted = vi.fn();
                call.on(CallEvent.ComponentRestart, restarted);
                try {
                    // The user opens the channel's lobby to see their camera first.
                    const opened = call.start({});
                    expect(call.componentOptions.config.skipLobby).toBe(false);
                    call.setComponentHandle(lobbyHandle());
                    call.markReady();
                    await opened;
                    // They go elsewhere without joining: the lobby unmounts, the call stays.
                    if (!lobbyShown) call.setComponentHandle(null);
                    const generation = call.componentGeneration;

                    // Watch Stream asks to join straight away.
                    const joined = call.start({ skipLobby: true });
                    expect(call.componentOptions.config.skipLobby).toBe(true);
                    expect(call.joinRequested).toBe(true);
                    // A lobby still shown is replaced by the call, as no new one would be mounted.
                    expect(restarted).toHaveBeenCalledTimes(lobbyShown ? 1 : 0);
                    expect(call.componentGeneration).toBe(lobbyShown ? generation + 1 : generation);
                    call.markReady();
                    await joined;
                } finally {
                    call.off(CallEvent.ComponentRestart, restarted);
                    call.setJoinRequested(false);
                    vi.mocked(SettingsStore.getValue).mockImplementation(getValue);
                    enabledSettings.delete("feature_desktop_shell");
                }
            },
        );

        it("does not restart the call it mounted when Watch Stream is asked for again while joining", async () => {
            vi.spyOn(room, "isCallRoom").mockReturnValue(true);
            enabledSettings.add("feature_desktop_shell");
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                name === "desktopAlwaysPreviewVideo" ? (true as never) : getValue(name, ...args),
            );
            const restarted = vi.fn();
            call.on(CallEvent.ComponentRestart, restarted);
            try {
                // A lobby opened and left without joining.
                const opened = call.start({});
                call.setComponentHandle(lobbyHandle());
                call.markReady();
                await opened;
                call.setComponentHandle(null);

                // Watch Stream: with nothing mounted, the call that mounts next reads the new options.
                const joined = call.start({ skipLobby: true });
                call.setComponentHandle(lobbyHandle());
                call.markReady();
                await joined;

                // Asked again before that call has joined: it is already joining, so it must not restart.
                const again = call.start({ skipLobby: true });
                call.markReady();
                await again;
                expect(restarted).not.toHaveBeenCalled();
                expect(call.componentOptions.config.skipLobby).toBe(true);
            } finally {
                call.off(CallEvent.ComponentRestart, restarted);
                call.setJoinRequested(false);
                vi.mocked(SettingsStore.getValue).mockImplementation(getValue);
                enabledSettings.delete("feature_desktop_shell");
            }
        });

        it("keeps the options of a call being joined from its lobby when asked to skip the lobby", async () => {
            vi.spyOn(room, "isCallRoom").mockReturnValue(true);
            enabledSettings.add("feature_desktop_shell");
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                name === "desktopAlwaysPreviewVideo" ? (true as never) : getValue(name, ...args),
            );
            const restarted = vi.fn();
            call.on(CallEvent.ComponentRestart, restarted);
            try {
                const opened = call.start({});
                call.setComponentHandle(lobbyHandle());
                call.markReady();
                await opened;
                // The user pressed Join in the lobby; restarting the call now would interrupt that join.
                call.setJoinRequested(true);
                const again = call.start({ skipLobby: true });
                expect(call.componentOptions.config.skipLobby).toBe(false);
                expect(restarted).not.toHaveBeenCalled();
                await again;
            } finally {
                call.off(CallEvent.ComponentRestart, restarted);
                call.setJoinRequested(false);
                vi.mocked(SettingsStore.getValue).mockImplementation(getValue);
                enabledSettings.delete("feature_desktop_shell");
            }
        });

        it("detects DMs and voice calls like the widget URL does", () => {
            vi.spyOn(DMRoomMap.shared(), "getUserIdForRoomId").mockReturnValue("@bob:example.org");
            call.widgetGenerationParameters = { voiceOnly: true };
            expect(call.getCallOptions().intent).toBe(ElementCallIntent.StartCallDMVoice);
            call.widgetGenerationParameters = {};
            expect(call.getCallOptions().intent).toBe(ElementCallIntent.StartCallDM);
        });
    });

    describe("getConfigOptions", () => {
        afterEach(() => SdkConfig.reset());

        it("sets a five-minute expiry without overriding delayed leave timings", () => {
            expect(ElementCall.getConfigOptions().matrix_rtc_session).toEqual({
                membership_event_expiry_ms: 300_000,
            });
        });

        it.each([0, 24])("expires abandoned memberships within five minutes after %i renewals", async (renewals) => {
            vi.useFakeTimers();
            const userId = client.getUserId()!;
            const rtcClient = createClient({
                baseUrl: "https://example.org",
                userId,
                deviceId: "alices_device",
            });
            // matrix.org does not support delayed events, so expiry is the only crash cleanup available.
            vi.spyOn(rtcClient, "doesServerSupportUnstableFeature").mockResolvedValue(false);
            let membership: CallMembership | undefined;
            const sendStateEvent = vi
                .spyOn(rtcClient, "sendStateEvent")
                .mockImplementation(async (_, type, content) => {
                    const eventId = `$membership-${Date.now()}`;
                    if (Object.keys(content).length > 0) {
                        membership = await CallMembership.parseFromEvent(
                            new MatrixEvent({
                                event_id: eventId,
                                type,
                                sender: userId,
                                origin_server_ts: Date.now(),
                                content,
                            }),
                        );
                        await manager.onRTCSessionMemberUpdate([membership]);
                    }
                    return { event_id: eventId };
                });
            const manager = new MembershipManager(
                {
                    membershipEventExpiryMs:
                        ElementCall.getConfigOptions().matrix_rtc_session!.membership_event_expiry_ms,
                },
                room,
                rtcClient,
                { application: "m.call", id: "ROOM" },
            );
            const onError = vi.fn();
            manager.join([], onError);
            try {
                await vi.advanceTimersByTimeAsync(0);
                expect(membership).toBeDefined();
                for (let i = 0; i < renewals; i++) {
                    await vi.advanceTimersByTimeAsync(300_000);
                    expect(membership!.isExpired()).toBe(false);
                }
                expect(sendStateEvent).toHaveBeenCalledTimes(renewals + 1);
                expect(membership!.getAbsoluteExpiry()! - Date.now()).toBeLessThanOrEqual(300_000);

                // Advance the observer's clock without running a crashed client's renewal timers.
                vi.setSystemTime(Date.now() + 299_999);
                expect(membership!.isExpired()).toBe(false);
                vi.setSystemTime(Date.now() + 1);
                expect(membership!.isExpired()).toBe(true);
                expect(sendStateEvent).toHaveBeenCalledTimes(renewals + 1);
                expect(onError).not.toHaveBeenCalled();
            } finally {
                const leaving = manager.leave();
                await vi.advanceTimersByTimeAsync(0);
                await leaving;
            }
            expect(sendStateEvent).toHaveBeenLastCalledWith(
                room.roomId,
                EventType.GroupCallMemberPrefix,
                {},
                expect.any(String),
            );
        });

        it("forwards deployment screen-share limits to the embedded call engine", () => {
            SdkConfig.put({
                element_call: {
                    media_quality: {
                        screen_share: { max_resolution: 540, max_framerate: 15, max_bitrate: 900_000 },
                    },
                },
            });
            expect(ElementCall.getConfigOptions().media_quality).toEqual({
                screen_share: {
                    max_resolution: 540,
                    max_framerate: 15,
                    max_bitrate: 900_000,
                },
            });
        });

        it("passes the first LiveKit transport Element Web discovered as the configured service URL", () => {
            const options = ElementCall.getConfigOptions([
                { type: "something_else", url: "https://ignored.example.org" },
                { type: "livekit", livekit_service_url: "https://livekit-jwt.example.org" },
                { type: "livekit", livekit_service_url: "https://second.example.org" },
            ]);
            expect(options.livekit).toEqual({ livekit_service_url: "https://livekit-jwt.example.org" });
        });

        it("leaves the transport to the component when none is known", () => {
            expect(ElementCall.getConfigOptions([]).livekit).toBeUndefined();
            expect(ElementCall.getConfigOptions().livekit).toBeUndefined();
        });
    });
});
