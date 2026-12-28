/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach, type Mocked } from "vitest";
import React from "react";
import { screen, render, act, cleanup, waitFor } from "test-utils-rtl";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
    type MatrixClient,
    PendingEventOrdering,
    Room,
    RoomStateEvent,
    type RoomMember,
} from "matrix-js-sdk/src/matrix";
import { Widget } from "matrix-widget-api";
import {
    useMockedCalls,
    MockedCall,
    mkRoomMember,
    stubClient,
    setupAsyncStoreWithClient,
    resetAsyncStoreWithClient,
    wrapInMatrixClientContext,
    wrapInSdkContext,
    mkRoomCreateEvent,
    mockPlatformPeg,
    useMockMediaDevices,
    TestSDKContext,
} from "test-utils";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { CallStore } from "../../stores/CallStore";
import { CallEvent, ElementCall, NO_SCREEN_SHARE } from "../../models/Call";
import { StreamWatching } from "../../utils/call/StreamWatching";
import type { AetherScreenShareMediaItem } from "../views/voip/AetherCallPresentationTypes";
import { WidgetMessagingStore } from "../../stores/widgets/WidgetMessagingStore";
import { PipContainer as UnwrappedPipContainer } from "./PipContainer";
import ActiveWidgetStore from "../../stores/ActiveWidgetStore";
import DMRoomMap from "../../utils/DMRoomMap";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { RoomViewStore } from "../../stores/RoomViewStore";
import { WidgetLayoutStore } from "../../stores/widgets/WidgetLayoutStore";
import WidgetStore from "../../stores/WidgetStore";
import WidgetUtils from "../../utils/WidgetUtils";
import PersistedElement, { getPersistKey } from "../views/elements/PersistedElement";
import { WidgetType } from "../../widgets/WidgetType";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { type WidgetMessaging } from "../../stores/widgets/WidgetMessaging";

vi.mock("../../stores/OwnProfileStore", () => ({
    OwnProfileStore: {
        instance: {
            on: vi.fn(),
            isProfileInfoFetched: true,
            removeListener: vi.fn(),
            getHttpAvatarUrl: vi.fn().mockReturnValue("http://avatar_url"),
        },
    },
}));

describe("PipContainer", () => {
    useMockedCalls();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});

    let user: UserEvent;
    let sdkContext: TestSDKContext;
    let client: Mocked<MatrixClient>;
    let room: Room;
    let room2: Room;
    let alice: RoomMember;

    beforeEach(async () => {
        useMockMediaDevices();

        user = userEvent.setup();

        stubClient();
        client = vi.mocked(MatrixClientPeg.safeGet());
        client.getUserId.mockReturnValue("@alice:example.org");
        client.getSafeUserId.mockReturnValue("@alice:example.org");
        DMRoomMap.makeShared(client);

        room = new Room("!1:example.org", client, "@alice:example.org", {
            pendingEventOrdering: PendingEventOrdering.Detached,
        });
        alice = mkRoomMember(room.roomId, "@alice:example.org");

        room2 = new Room("!2:example.com", client, "@alice:example.org", {
            pendingEventOrdering: PendingEventOrdering.Detached,
        });
        client.getRoom.mockImplementation((roomId: string | undefined) => {
            if (roomId === room.roomId) return room;
            if (roomId === room2.roomId) return room2;
            return null;
        });
        client.getRooms.mockReturnValue([room, room2]);
        client.reEmitter.reEmit(room, [RoomStateEvent.Events]);

        room.currentState.setStateEvents([mkRoomCreateEvent(alice.userId, room.roomId)]);
        vi.spyOn(room, "getMember").mockImplementation((userId) => (userId === alice.userId ? alice : null));

        room2.currentState.setStateEvents([mkRoomCreateEvent(alice.userId, room2.roomId)]);

        await Promise.all(
            [CallStore.instance, WidgetMessagingStore.instance].map((store) =>
                setupAsyncStoreWithClient(store, client),
            ),
        );

        sdkContext = new TestSDKContext();
        // @ts-ignore PipContainer uses SDKContext in the constructor
        SDKContextClass.instance = sdkContext;
        sdkContext._client = client;
    });

    afterEach(async () => {
        cleanup();
        await Promise.all([CallStore.instance, WidgetMessagingStore.instance].map(resetAsyncStoreWithClient));
        client.reEmitter.stopReEmitting(room, [RoomStateEvent.Events]);
        vi.clearAllMocks();
    });

    const renderPip = () => {
        const PipContainer = wrapInMatrixClientContext(wrapInSdkContext(UnwrappedPipContainer, sdkContext));
        render(<PipContainer />);
    };

    const viewRoom = (roomId: string) => {
        defaultDispatcher.dispatch<ViewRoomPayload>(
            {
                action: Action.ViewRoom,
                room_id: roomId,
                view_call: false, // We're testing PiP functionality, so view the timeline
                metricsTrigger: undefined,
            },
            true,
        );
    };

    const withCall = async (fn: (call: MockedCall) => Promise<void>): Promise<void> => {
        MockedCall.create(room, "1");
        const call = CallStore.instance.getCall(room.roomId);
        if (!(call instanceof MockedCall)) throw new Error("Failed to create call");

        const widget = new Widget(call.widget);
        await act(async () => {
            WidgetStore.instance.addVirtualWidget(call.widget, room.roomId);
            WidgetMessagingStore.instance.storeMessaging(widget, room.roomId, {
                on: () => {},
                off: () => {},
                prepare: async () => {},
                stop: () => {},
                widgetApi: {
                    hasCapability: vi.fn(),
                    feedStateUpdate: vi.fn().mockResolvedValue(undefined),
                },
            } as unknown as WidgetMessaging);

            await call.start();
            ActiveWidgetStore.instance.setWidgetPersistence(widget.id, room.roomId, true);
        });

        try {
            await fn(call);
        } finally {
            cleanup();
            act(() => {
                call.destroy();
                ActiveWidgetStore.instance.destroyPersistentWidget(widget.id, room.roomId);
                WidgetStore.instance.removeVirtualWidget(widget.id, room.roomId);
            });
        }
    };

    const withWidget = async (fn: () => Promise<void>): Promise<void> => {
        act(() => ActiveWidgetStore.instance.setWidgetPersistence("1", room.roomId, true));
        try {
            await fn();
        } finally {
            cleanup();
            ActiveWidgetStore.instance.destroyPersistentWidget("1", room.roomId);
        }
    };

    const setUpRoomViewStore = () => {
        sdkContext._RoomViewStore = new RoomViewStore(defaultDispatcher, sdkContext);
    };

    it("hides if there's no content", () => {
        renderPip();
        expect(screen.queryByRole("complementary")).toBeNull();
    });

    it("shows an active call with back buttons", async () => {
        renderPip();

        await withCall(async (call) => {
            screen.getByRole("complementary");

            // The return button should jump to the call
            const dispatcherSpy = vi.fn();
            const dispatcherRef = defaultDispatcher.register(dispatcherSpy);
            await user.click(screen.getByRole("button", { name: "Back" }));
            expect(dispatcherSpy).toHaveBeenCalledWith({
                action: Action.ViewRoom,
                room_id: room.roomId,
                view_call: true,
                metricsTrigger: expect.any(String),
            });
            defaultDispatcher.unregister(dispatcherRef);
        });
    });

    it("floats a call only while it has something to watch", async () => {
        renderPip();

        await withCall(async (call) => {
            let floats = false;
            vi.spyOn(call, "floatsOffScreen", "get").mockImplementation(() => floats);
            act(() => {
                call.emit(CallEvent.ScreenShare, NO_SCREEN_SHARE);
            });
            expect(screen.queryByRole("complementary")).toBeNull();

            floats = true;
            act(() => {
                call.emit(CallEvent.ScreenShare, NO_SCREEN_SHARE);
            });
            screen.getByRole("complementary");
        });
    });

    describe("a stream the user watches in an Element Call off screen", () => {
        const bobShare: AetherScreenShareMediaItem = {
            id: "s-bob",
            userId: "@bob:example.org",
            identity: "@bob:example.org:BOB",
            displayName: "Bob",
            local: false,
            videoEnabled: false,
            audioEnabled: true,
            unencryptedWarning: false,
            encryptionStatus: "okay",
            video: null,
            streamAudioVolume: null,
        };

        /** Runs a test with mocked calls standing in for Element Calls, whose stage shows their streams. */
        const withElementCall = async (fn: (call: MockedCall, watching: StreamWatching) => Promise<void>) => {
            const watchings = new WeakMap<object, StreamWatching>();
            Object.defineProperty(MockedCall.prototype, "streamWatching", {
                configurable: true,
                get(this: object) {
                    if (!watchings.has(this)) watchings.set(this, new StreamWatching());
                    return watchings.get(this);
                },
            });
            Object.defineProperty(ElementCall, Symbol.hasInstance, {
                configurable: true,
                value: (value: unknown) => value instanceof MockedCall,
            });
            try {
                await withCall(async (call) => {
                    const watching = (call as unknown as ElementCall).streamWatching;
                    vi.spyOn(call, "floatsOffScreen", "get").mockReturnValue(false);
                    act(() => watching.setStreams({}, [bobShare]));
                    try {
                        await fn(call, watching);
                    } finally {
                        watching.reset();
                    }
                });
            } finally {
                delete (ElementCall as unknown as Record<symbol, unknown>)[Symbol.hasInstance];
                delete (MockedCall.prototype as unknown as Record<string, unknown>).streamWatching;
            }
        };

        it("floats only the stream, not the call, while the user watches it", async () => {
            renderPip();

            await withElementCall(async (call, watching) => {
                expect(screen.queryByTestId("stream-pip")).toBeNull();

                act(() => watching.watch("@bob:example.org:BOB"));
                expect(screen.getByTestId("stream-pip")).toBeTruthy();
                expect(screen.getByText("Bob")).toBeTruthy();
                // The call's own window does not float with it.
                expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

                act(() => watching.stopWatching("@bob:example.org:BOB"));
                expect(screen.queryByTestId("stream-pip")).toBeNull();
            });
        });

        it("closes when the user stops watching from it, and when the stream ends", async () => {
            renderPip();

            await withElementCall(async (call, watching) => {
                act(() => watching.watch("@bob:example.org:BOB"));
                await user.click(screen.getByTestId("stream-pip-stop-watching"));
                expect(screen.queryByTestId("stream-pip")).toBeNull();
                expect(watching.watchedStream).toBeNull();

                act(() => watching.watch("@bob:example.org:BOB"));
                expect(screen.getByTestId("stream-pip")).toBeTruthy();
                act(() => watching.setStreams({}, []));
                expect(screen.queryByTestId("stream-pip")).toBeNull();
            });
        });

        it("goes back to the call from the stream", async () => {
            renderPip();

            await withElementCall(async (call, watching) => {
                act(() => watching.watch("@bob:example.org:BOB"));
                const dispatcherSpy = vi.fn();
                const dispatcherRef = defaultDispatcher.register(dispatcherSpy);
                await user.click(screen.getByTestId("stream-pip-return"));
                expect(dispatcherSpy).toHaveBeenCalledWith(
                    expect.objectContaining({ action: Action.ViewRoom, room_id: room.roomId, view_call: true }),
                );
                defaultDispatcher.unregister(dispatcherRef);
            });
        });
    });

    it("mounts a call that does not float once, hidden, so it can run while its room is not open", async () => {
        renderPip();

        await withCall(async (call) => {
            vi.spyOn(call, "floatsOffScreen", "get").mockReturnValue(false);
            const persistKey = getPersistKey(WidgetUtils.getWidgetUid(call.widget));
            PersistedElement.destroyElement(persistKey);
            act(() => {
                call.emit(CallEvent.ScreenShare, NO_SCREEN_SHARE);
            });
            // Nothing floats, but the call now has the root it keeps running in, off screen.
            expect(screen.queryByRole("complementary")).toBeNull();
            await waitFor(() => expect(PersistedElement.isMounted(persistKey)).toBe(true));
        });
    });

    it("shows a persistent widget with back button when viewing the room", async () => {
        setUpRoomViewStore();
        viewRoom(room.roomId);
        const widget = WidgetStore.instance.addVirtualWidget(
            {
                id: "1",
                creatorUserId: "@alice:example.org",
                type: WidgetType.CUSTOM.preferred,
                url: "https://example.org",
                name: "Example widget",
            },
            room.roomId,
        );
        renderPip();

        await withWidget(async () => {
            screen.getByRole("complementary");

            // The return button should maximize the widget
            const moveSpy = vi.spyOn(WidgetLayoutStore.instance, "moveToContainer");
            await user.click(await screen.findByRole("button", { name: "Back" }));
            expect(moveSpy).toHaveBeenCalledWith(room, widget, "center");

            expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
        });

        WidgetStore.instance.removeVirtualWidget("1", room.roomId);
    });

    it("shows a persistent Jitsi widget with back and leave buttons when not viewing the room", async () => {
        mockPlatformPeg({ supportsJitsiScreensharing: () => true });
        setUpRoomViewStore();
        viewRoom(room2.roomId);

        renderPip();

        await withWidget(async () => {
            screen.getByRole("complementary");

            // The return button should view the room
            const dispatcherSpy = vi.fn();
            const dispatcherRef = defaultDispatcher.register(dispatcherSpy);
            await user.click(await screen.findByRole("button", { name: "Back" }));
            expect(dispatcherSpy).toHaveBeenCalledWith({
                action: Action.ViewRoom,
                room_id: room.roomId,
                metricsTrigger: expect.any(String),
            });
            defaultDispatcher.unregister(dispatcherRef);
        });

        WidgetStore.instance.removeVirtualWidget("1", room.roomId);
    });
});
