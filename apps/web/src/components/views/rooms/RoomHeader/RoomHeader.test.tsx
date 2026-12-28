/*
Copyright (C) 2025 Element Creations Ltd
Copyright 2024, 2025 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach, type Mocked } from "vitest";

import React from "react";
import { CallType, type MatrixCall } from "matrix-js-sdk/src/webrtc/call";
import {
    EventType,
    EventTimelineSet,
    JoinRule,
    MatrixEvent,
    PendingEventOrdering,
    Room,
    RoomStateEvent,
    RoomMember,
    type MatrixClient,
    ClientEvent,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { CryptoEvent, UserVerificationStatus } from "matrix-js-sdk/src/crypto-api";
import {
    act,
    getAllByLabelText,
    getByLabelText,
    getByText,
    queryByLabelText,
    render,
    type RenderOptions,
    screen,
    waitFor,
} from "test-utils-rtl";
import userEvent from "@testing-library/user-event";
import { filterConsole, setupAsyncStoreWithClient, stubClient } from "test-utils";

import RoomHeader from "./RoomHeader";
import DMRoomMap from "../../../../utils/DMRoomMap";
import { MatrixClientPeg } from "../../../../MatrixClientPeg";
import { ScopedRoomContextProvider } from "../../../../contexts/ScopedRoomContext";
import RoomContext, { type RoomContextType } from "../../../../contexts/RoomContext";
import RightPanelStore from "../../../../stores/right-panel/RightPanelStore";
import { RightPanelPhases } from "../../../../stores/right-panel/RightPanelStorePhases";
import SettingsStore from "../../../../settings/SettingsStore";
import SdkConfig from "../../../../SdkConfig";
import dispatcher from "../../../../dispatcher/dispatcher";
import { CallStore } from "../../../../stores/CallStore";
import { type Call } from "../../../../models/Call";
import * as ShieldUtils from "../../../../utils/ShieldUtils";
import { WidgetLayoutStore } from "../../../../stores/widgets/WidgetLayoutStore";
import MatrixClientContext from "../../../../contexts/MatrixClientContext";
import { _t } from "../../../../languageHandler";
import Modal from "../../../../Modal";
import { Action } from "../../../../dispatcher/actions";
import { DesktopTopicDialog } from "../../desktop/DesktopTopicDialog";
import WidgetStore, { type IApp } from "../../../../stores/WidgetStore";
import { UIFeature } from "../../../../settings/UIFeature";
import { SettingLevel } from "../../../../settings/SettingLevel";
import { ElementCallMemberEventType } from "../../../../call-types";
import { SDKContext } from "../../../../contexts/SDKContext";
import { SDKContextClass } from "../../../../contexts/SDKContextClass.ts";
import { DesktopMessageSearchStore } from "../../../../stores/DesktopMessageSearchStore";

vi.mock("../../../../utils/ShieldUtils");
vi.mock("../../../../hooks/right-panel/useCurrentPhase", () => ({
    useCurrentPhase: () => {
        return { currentPhase: "foo", isOpen: false };
    },
}));
vi.mock("../../../../Modal");
// Passed through, and counted, to tell how often the header is drawn.
const { featureReads } = vi.hoisted(() => ({ featureReads: { askToJoin: 0 } }));
vi.mock("../../../../hooks/useSettings.ts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../../../hooks/useSettings.ts")>();
    return {
        ...actual,
        useFeatureEnabled: (name: Parameters<typeof actual.useFeatureEnabled>[0], ...rest: unknown[]) => {
            if (name === "feature_ask_to_join") featureReads.askToJoin++;
            return (actual.useFeatureEnabled as (...args: unknown[]) => boolean)(name, ...rest);
        },
    };
});

// Passed through, and counted, to tell whether the header lists the room's members.
const { memberLists } = vi.hoisted(() => ({ memberLists: { calls: 0 } }));
vi.mock("../../../../hooks/useRoomMembers.ts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../../../hooks/useRoomMembers.ts")>();
    return {
        ...actual,
        useRoomMembers: (...args: Parameters<typeof actual.useRoomMembers>) => {
            memberLists.calls++;
            return actual.useRoomMembers(...args);
        },
    };
});

describe("RoomHeader", () => {
    filterConsole(
        "[getType] Room !1:example.org does not have an m.room.create event",
        "Age for event was not available, using `now - origin_server_ts` as a fallback. If the device clock is not correct issues might occur.",
    );

    let room: Room;
    const ROOM_ID = "!1:example.org";

    let setCardSpy: Mocked<RightPanelStore["setCard"]> | undefined;

    const mockRoomViewStore = {
        isViewingCall: vi.fn().mockReturnValue(false),
        on: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
    };

    let client: MatrixClient;

    let roomContext: RoomContextType;

    function getWrapper(): RenderOptions {
        return {
            wrapper: ({ children }) => (
                <SDKContext.Provider value={SDKContextClass.instance}>
                    <MatrixClientContext.Provider value={client}>
                        <ScopedRoomContextProvider {...roomContext}>{children}</ScopedRoomContextProvider>
                    </MatrixClientContext.Provider>
                </SDKContext.Provider>
            ),
        };
    }

    beforeEach(() => {
        client = stubClient();
        room = new Room(ROOM_ID, client, "@alice:example.org", {
            pendingEventOrdering: PendingEventOrdering.Detached,
        });
        DMRoomMap.setShared({
            getUserIdForRoomId: vi.fn(),
        } as unknown as DMRoomMap);

        setCardSpy = vi.spyOn(RightPanelStore.instance, "setCard");
        vi.spyOn(ShieldUtils, "shieldStatusForRoom").mockResolvedValue(ShieldUtils.E2EStatus.Normal);

        // Mock CallStore.instance.getCall to return null by default
        // Individual tests can override this when they need a specific Call object
        vi.spyOn(CallStore.instance, "getCall").mockReturnValue(null);
        vi.spyOn(CallStore.instance, "getConfiguredRTCTransports").mockReturnValue([]);

        // Reset the mock RoomViewStore
        mockRoomViewStore.isViewingCall.mockReturnValue(false);

        // Create a stable room context for this test
        roomContext = {
            ...RoomContext,
            roomId: ROOM_ID,
            roomViewStore: mockRoomViewStore,
        } as unknown as RoomContextType;
    });

    afterEach(() => {
        vi.resetAllMocks();
        SettingsStore.reset();
    });

    it("is not drawn again when what renders it does so with the same props", async () => {
        const Parent = ({ tick }: { tick: number }): React.JSX.Element => (
            <div data-tick={tick}>
                <RoomHeader room={room} />
            </div>
        );
        const { rerender } = render(<Parent tick={0} />, getWrapper());
        // What its own hooks draw it again for, as they load, settles first.
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        const drawn = featureReads.askToJoin;
        expect(drawn).toBeGreaterThan(0);

        rerender(<Parent tick={1} />);
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

        expect(featureReads.askToJoin).toBe(drawn);
    });

    it("renders the room header", () => {
        const { container } = render(<RoomHeader room={room} />, getWrapper());
        expect(container).toHaveTextContent(ROOM_ID);
    });

    it("uses the channel symbol in the desktop header while retaining room actions", async () => {
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        const setting = vi
            .spyOn(SettingsStore, "getValue")
            .mockImplementation((name, ...args) => (name === "feature_desktop_shell" ? true : getValue(name, ...args)));
        try {
            const { container } = render(<RoomHeader room={room} />, getWrapper());
            expect(container.querySelector(".mx_DesktopShell_channelIcon")).toBeInTheDocument();
            await userEvent.click(screen.getByRole("button", { name: "Notifications" }));
            expect(screen.getByRole("menuitemradio", { name: "Mute room" })).toBeInTheDocument();
            await userEvent.keyboard("{Escape}");
            // The name opens the channel menu, never the room summary card.
            await userEvent.click(getByText(container, ROOM_ID));
            expect(await screen.findByRole("menuitem", { name: "Leave channel" })).toBeInTheDocument();
            expect(setCardSpy).not.toHaveBeenCalledWith(
                expect.objectContaining({ phase: RightPanelPhases.RoomSummary }),
            );
        } finally {
            setting.mockRestore();
        }
    });

    describe("desktop channel menu", () => {
        let setting: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            setting = vi
                .spyOn(SettingsStore, "getValue")
                .mockImplementation((name, ...args) =>
                    name === "feature_desktop_shell" ? true : getValue(name, ...args),
                );
        });
        afterEach(() => setting.mockRestore());

        it("opens an anchored menu from the name, closes it with Escape and returns focus", async () => {
            render(<RoomHeader room={room} />, getWrapper());
            const trigger = screen.getByRole("button", { name: ROOM_ID });
            expect(trigger).toHaveAttribute("aria-haspopup", "menu");
            await userEvent.click(trigger);
            expect(await screen.findByRole("menu")).toBeInTheDocument();
            expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeInTheDocument();
            // People, Threads and Pinned already have header icons.
            expect(screen.queryByRole("menuitem", { name: "People" })).not.toBeInTheDocument();
            await userEvent.keyboard("{Escape}");
            await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
            expect(trigger).toHaveFocus();
        });

        it("keeps channel menu state live after StrictMode recreates the room item", async () => {
            render(<RoomHeader room={room} />, { ...getWrapper(), reactStrictMode: true });
            await userEvent.click(screen.getByRole("button", { name: ROOM_ID }));
            const favourite = await screen.findByRole("menuitemcheckbox", { name: "Favourite" });
            expect(favourite).not.toBeChecked();
            act(() => {
                room.addTags(new MatrixEvent({ type: "m.tag", content: { tags: { "m.favourite": {} } } }));
            });
            await waitFor(() => expect(favourite).toBeChecked());
        });

        it("toggles the menu from the Ctrl+. action", async () => {
            render(<RoomHeader room={room} />, getWrapper());
            act(() => dispatcher.dispatch({ action: Action.ToggleChannelMenu }, true));
            expect(await screen.findByRole("menu")).toBeInTheDocument();
            act(() => dispatcher.dispatch({ action: Action.ToggleChannelMenu }, true));
            await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
        });

        it("opens the topic dialog from the topic", async () => {
            room.currentState.setStateEvents([
                new MatrixEvent({
                    type: EventType.RoomTopic,
                    state_key: "",
                    room_id: ROOM_ID,
                    sender: "@alice:example.org",
                    content: { topic: "Plans for the weekend" },
                }),
            ]);
            render(<RoomHeader room={room} />, getWrapper());
            await userEvent.click(screen.getByRole("button", { name: "Plans for the weekend" }));
            expect(Modal.createDialog).toHaveBeenCalledWith(DesktopTopicDialog, { room });
        });

        it("opens the person's profile from a direct message's name", async () => {
            vi.mocked(DMRoomMap.shared().getUserIdForRoomId).mockImplementation((roomId) =>
                roomId === room.roomId ? "@bob:example.org" : undefined,
            );
            room.getMember = vi.fn((userId) => new RoomMember(room.roomId, userId));
            const dispatched = vi.spyOn(dispatcher, "dispatch");
            render(<RoomHeader room={room} />, getWrapper());
            await userEvent.click(screen.getByRole("heading", { level: 1 }));
            expect(dispatched).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewUser }));
            expect(screen.queryByRole("menu")).not.toBeInTheDocument();
        });
    });

    it("shows a desktop channel's room avatar beside its kind symbol", () => {
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        const setting = vi
            .spyOn(SettingsStore, "getValue")
            .mockImplementation((name, ...args) => (name === "feature_desktop_shell" ? true : getValue(name, ...args)));
        try {
            room.currentState.setStateEvents([
                new MatrixEvent({
                    type: EventType.RoomAvatar,
                    state_key: "",
                    room_id: ROOM_ID,
                    sender: "@alice:example.org",
                    content: { url: "mxc://example.org/icon" },
                }),
            ]);
            const { container } = render(<RoomHeader room={room} />, getWrapper());
            const symbols = container.querySelector(".mx_DesktopShell_channelSymbols");
            // The custom icon follows the text channel symbol rather than replacing it.
            expect(symbols?.firstElementChild).toHaveClass("mx_DesktopShell_channelIcon");
            expect(symbols?.lastElementChild).toHaveClass("mx_BaseAvatar", "mx_DesktopShell_channelImage");
        } finally {
            setting.mockRestore();
        }
    });

    it("shows a desktop channel's topic beside its name", () => {
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        const setting = vi
            .spyOn(SettingsStore, "getValue")
            .mockImplementation((name, ...args) => (name === "feature_desktop_shell" ? true : getValue(name, ...args)));
        try {
            room.currentState.setStateEvents([
                new MatrixEvent({
                    type: EventType.RoomTopic,
                    state_key: "",
                    room_id: ROOM_ID,
                    sender: "@alice:example.org",
                    content: { topic: "Plans for the weekend" },
                }),
            ]);
            render(<RoomHeader room={room} />, getWrapper());
            expect(screen.getByText("Plans for the weekend")).toHaveClass("mx_DesktopShell_channelTopic");
            // The topic is not part of the channel's heading
            expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("Plans for the weekend");
        } finally {
            setting.mockRestore();
        }
    });

    it("opens the room summary", async () => {
        const user = userEvent.setup();
        const { container } = render(<RoomHeader room={room} />, getWrapper());

        await user.click(getByText(container, ROOM_ID));
        expect(setCardSpy).toHaveBeenCalledWith({ phase: RightPanelPhases.RoomSummary });
    });

    it("shows a face pile for rooms", async () => {
        const user = userEvent.setup();
        const members = [
            {
                userId: "@me:example.org",
                name: "Member",
                rawDisplayName: "Member",
                roomId: room.roomId,
                membership: KnownMembership.Join,
                getAvatarUrl: () => "mxc://avatar.url/image.png",
                getMxcAvatarUrl: () => "mxc://avatar.url/image.png",
            },
            {
                userId: "@you:example.org",
                name: "Member",
                rawDisplayName: "Member",
                roomId: room.roomId,
                membership: KnownMembership.Join,
                getAvatarUrl: () => "mxc://avatar.url/image.png",
                getMxcAvatarUrl: () => "mxc://avatar.url/image.png",
            },
            {
                userId: "@them:example.org",
                name: "Member",
                rawDisplayName: "Member",
                roomId: room.roomId,
                membership: KnownMembership.Join,
                getAvatarUrl: () => "mxc://avatar.url/image.png",
                getMxcAvatarUrl: () => "mxc://avatar.url/image.png",
            },
            {
                userId: "@bot:example.org",
                name: "Bot user",
                rawDisplayName: "Bot user",
                roomId: room.roomId,
                membership: KnownMembership.Join,
                getAvatarUrl: () => "mxc://avatar.url/image.png",
                getMxcAvatarUrl: () => "mxc://avatar.url/image.png",
            },
        ];
        room.currentState.setJoinedMemberCount(members.length);
        room.getJoinedMembers = vi.fn().mockReturnValue(members);

        memberLists.calls = 0;
        const { container } = render(<RoomHeader room={room} />, getWrapper());

        expect(container).toHaveTextContent("4");
        expect(memberLists.calls).toBeGreaterThan(0);

        const facePile = screen.getByRole("button", { name: "People" });
        expect(facePile).toHaveTextContent("4");

        await user.click(facePile);

        expect(setCardSpy).toHaveBeenCalledWith({ phase: RightPanelPhases.MemberList });
    });

    it("does not list the room's members in the desktop shell, which shows no face pile", () => {
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        const setting = vi
            .spyOn(SettingsStore, "getValue")
            .mockImplementation((name, ...args) => (name === "feature_desktop_shell" ? true : getValue(name, ...args)));
        try {
            memberLists.calls = 0;
            render(<RoomHeader room={room} />, getWrapper());
            expect(memberLists.calls).toBe(0);
        } finally {
            setting.mockRestore();
        }
    });

    it("has room info icon that opens the room info panel", async () => {
        const user = userEvent.setup();
        const { getAllByRole } = render(<RoomHeader room={room} />, getWrapper());
        const infoButton = getAllByRole("button", { name: "Room info" })[1];
        await user.click(infoButton);
        expect(setCardSpy).toHaveBeenCalledWith({ phase: RightPanelPhases.RoomSummary });
    });

    it("opens the thread panel", async () => {
        const user = userEvent.setup();
        render(<RoomHeader room={room} />, getWrapper());

        await user.click(getByLabelText(document.body, "Threads"));
        expect(setCardSpy).toHaveBeenCalledWith({ phase: RightPanelPhases.ThreadPanel });
    });

    it("toggles desktop discovery without replacing the channel's right panel", async () => {
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        const setting = vi
            .spyOn(SettingsStore, "getValue")
            .mockImplementation((name, ...args) => (name === "feature_desktop_shell" ? true : getValue(name, ...args)));
        const sets: [EventTimelineSet, EventTimelineSet] = [new EventTimelineSet(room), new EventTimelineSet(room)];
        vi.spyOn(room, "createThreadsTimelineSets").mockResolvedValue(sets);
        vi.spyOn(room, "fetchRoomThreads").mockResolvedValue();
        try {
            render(<RoomHeader room={room} />, getWrapper());
            const trigger = screen.getByRole("button", { name: "Threads" });
            await userEvent.click(trigger);
            expect(screen.getByRole("dialog", { name: "Threads" })).toBeVisible();
            expect(await screen.findByRole("heading", { name: "There are no threads." })).toBeVisible();
            expect(setCardSpy).not.toHaveBeenCalled();
            await userEvent.click(trigger);
            expect(screen.queryByRole("dialog", { name: "Threads" })).not.toBeInTheDocument();
            expect(trigger).toHaveFocus();
        } finally {
            setting.mockRestore();
        }
    });

    describe("desktop message search", () => {
        let setting: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            setting = vi
                .spyOn(SettingsStore, "getValue")
                .mockImplementation((name, ...args) =>
                    name === "feature_desktop_shell" ? true : getValue(name, ...args),
                );
        });
        afterEach(() => {
            setting.mockRestore();
            DesktopMessageSearchStore.instance.close();
        });

        it("replaces the search button with a combobox that names the room", () => {
            render(<RoomHeader room={room} />, getWrapper());
            const input = screen.getByRole("combobox", { name: "Search" });
            expect(input).toHaveAttribute("placeholder", `Search ${ROOM_ID}`);
        });

        it("keeps a single pins trigger and search box when the header rerenders", () => {
            const { rerender } = render(<RoomHeader room={room} />, getWrapper());
            rerender(<RoomHeader room={room} />);
            rerender(<RoomHeader room={room} />);
            expect(screen.getAllByRole("button", { name: "Pinned messages" })).toHaveLength(1);
            expect(screen.getAllByRole("combobox", { name: "Search" })).toHaveLength(1);
        });

        it("opens the filters on focus and keeps the room summary closed", async () => {
            render(<RoomHeader room={room} />, getWrapper());
            await userEvent.click(screen.getByRole("combobox", { name: "Search" }));
            expect(screen.getByRole("option", { name: /From a specific user/ })).toBeVisible();
            expect(setCardSpy).not.toHaveBeenCalled();
        });

        it("runs a search straight away when FocusMessageSearch carries has:file", async () => {
            render(<RoomHeader room={room} />, getWrapper());
            act(() => dispatcher.dispatch({ action: Action.FocusMessageSearch, initialText: "has:file" }, true));
            await waitFor(() =>
                expect(DesktopMessageSearchStore.instance.active?.query.filters).toEqual([
                    { key: "has", value: "file" },
                ]),
            );
            expect(screen.getByRole("combobox", { name: "Search" })).toHaveFocus();
        });
    });

    it("does not show the desktop search box when the desktop shell is off", () => {
        render(<RoomHeader room={room} />, getWrapper());
        expect(screen.queryByRole("combobox", { name: "Search" })).not.toBeInTheDocument();
    });

    it("opens the notifications panel", async () => {
        const user = userEvent.setup();
        await SettingsStore.setValue("feature_notifications", null, SettingLevel.DEVICE, true);

        render(<RoomHeader room={room} />, getWrapper());

        await user.click(getByLabelText(document.body, "Notifications"));
        expect(setCardSpy).toHaveBeenCalledWith({ phase: RightPanelPhases.NotificationPanel });
    });

    it("should show both call buttons in rooms smaller than 3 members", async () => {
        mockRoomMembers(room, 2);
        render(<RoomHeader room={room} />, getWrapper());

        const voiceButton = screen.getByRole("button", { name: "Voice call" });
        const videoButton = screen.getByRole("button", { name: "Video call" });
        expect(videoButton).toBeInTheDocument();
        expect(voiceButton).toBeInTheDocument();
    });

    it("should not show voice call button in managed hybrid environments", async () => {
        mockRoomMembers(room, 2);
        vi.spyOn(SdkConfig, "get").mockReturnValue({ widget_build_url: "https://widget.build.url" });
        render(<RoomHeader room={room} />, getWrapper());

        const videoButton = screen.getByRole("button", { name: "Video call" });
        expect(videoButton).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Voice call" })).not.toBeInTheDocument();
    });

    it("should not show voice call button in rooms larger than 2 members", async () => {
        mockRoomMembers(room, 3);
        render(<RoomHeader room={room} />, getWrapper());

        const videoButton = screen.getByRole("button", { name: "Video call" });
        expect(videoButton).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Voice call" })).not.toBeInTheDocument();
    });

    describe("UIFeature.Voip disabled", () => {
        beforeEach(() => {
            SdkConfig.put({
                setting_defaults: {
                    [UIFeature.Voip]: false,
                },
            });
        });

        afterEach(() => {
            SdkConfig.reset();
            vi.restoreAllMocks();
        });

        it("should not show call buttons in rooms smaller than 3 members", async () => {
            mockRoomMembers(room, 2);
            render(<RoomHeader room={room} />, getWrapper());

            expect(screen.queryByRole("button", { name: "Video call" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "Voice call" })).not.toBeInTheDocument();
        });

        it("should not show call button in rooms larger than 2 members", async () => {
            mockRoomMembers(room, 3);
            render(<RoomHeader room={room} />, getWrapper());

            expect(screen.queryByRole("button", { name: "Video call" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "Voice call" })).not.toBeInTheDocument();
        });
    });

    describe("UIFeature.Widgets enabled (default)", () => {
        beforeEach(() => {
            SdkConfig.put({
                setting_defaults: {
                    [UIFeature.Widgets]: true,
                },
            });
        });

        afterEach(() => {
            SdkConfig.reset();
        });

        it("should show call buttons in a room with 2 members", () => {
            mockRoomMembers(room, 2);
            render(<RoomHeader room={room} />, getWrapper());
            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(videoButton).toBeInTheDocument();
        });

        it("should show call buttons in a room with more than 2 members", () => {
            mockRoomMembers(room, 3);
            render(<RoomHeader room={room} />, getWrapper());
            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(videoButton).toBeInTheDocument();
        });
    });

    describe("UIFeature.Widgets disabled", () => {
        beforeEach(() => {
            SdkConfig.put({
                setting_defaults: {
                    [UIFeature.Widgets]: false,
                },
            });
        });

        afterEach(() => {
            SdkConfig.reset();
        });

        it("should show call buttons in a room with 2 members", () => {
            mockRoomMembers(room, 2);
            render(<RoomHeader room={room} />, getWrapper());

            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(videoButton).toBeInTheDocument();
        });

        it("should not show call buttons in a room with more than 2 members", () => {
            mockRoomMembers(room, 3);
            const { container } = render(<RoomHeader room={room} />, getWrapper());
            expect(queryByLabelText(container, "Video call")).not.toBeInTheDocument();
        });
    });

    describe("groups call disabled", () => {
        beforeEach(() => {
            SdkConfig.put({
                setting_defaults: {
                    [UIFeature.Widgets]: true,
                },
            });
        });

        afterEach(() => {
            SdkConfig.reset();
        });

        it("you can call when you're two in the room", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 2);
            render(<RoomHeader room={room} />, getWrapper());

            const voiceButton = screen.getByRole("button", { name: "Voice call" });
            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(voiceButton).not.toHaveAttribute("aria-disabled", "true");
            expect(videoButton).not.toHaveAttribute("aria-disabled", "true");

            const placeCallSpy = vi.spyOn(SDKContextClass.instance.legacyCallHandler, "placeCall");

            await user.click(voiceButton);
            expect(placeCallSpy).toHaveBeenLastCalledWith(room.roomId, CallType.Voice);

            await user.click(videoButton);
            expect(placeCallSpy).toHaveBeenLastCalledWith(room.roomId, CallType.Video);
        });

        it("you can't call if there's already a call", () => {
            mockRoomMembers(room, 2);
            vi.spyOn(SDKContextClass.instance.legacyCallHandler, "getCallForRoom").mockReturnValue(
                // The JS-SDK does not export the class `MatrixCall` only the type
                {} as MatrixCall,
            );
            const { container } = render(<RoomHeader room={room} />, getWrapper());
            for (const button of getAllByLabelText(container, "Ongoing call", { selector: "button" })) {
                expect(button).toHaveAttribute("aria-disabled", "true");
            }
        });

        it("can call in large rooms if able to edit widgets", () => {
            mockRoomMembers(room, 10);
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
            render(<RoomHeader room={room} />, getWrapper());

            const videoCallButton = screen.getByRole("button", { name: "Video call" });
            expect(videoCallButton).not.toHaveAttribute("aria-disabled", "true");
        });

        it("disable calls in large rooms by default", () => {
            mockRoomMembers(room, 10);
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(false);
            render(<RoomHeader room={room} />, getWrapper());
            expect(
                getByLabelText(document.body, "You do not have permission to start video calls", {
                    selector: "button",
                }),
            ).toHaveAttribute("aria-disabled", "true");
        });
    });

    describe("group call enabled", () => {
        beforeEach(async () => {
            SdkConfig.put({});
            // Enable Element Call
            vi.spyOn(CallStore.instance, "getConfiguredRTCTransports").mockReturnValue([
                { type: "livekit", livekit_service_url: "https://example.org" },
            ]);
            // And ensure the CallStore has the transports configured.
            await setupAsyncStoreWithClient(CallStore.instance, client);
        });

        afterEach(() => {
            SdkConfig.reset();
            vi.restoreAllMocks();
        });

        it("renders only the video call element", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 3);
            SdkConfig.add({
                element_call: {
                    use_exclusively: true,
                },
            });
            // allow element calls
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);

            render(<RoomHeader room={room} />, getWrapper());

            expect(screen.queryByTitle("Voice call")).toBeNull();

            const videoCallButton = screen.getByRole("button", { name: "Video call" });
            expect(videoCallButton).not.toHaveAttribute("aria-disabled", "true");

            const dispatcherSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            await user.click(videoCallButton);
            expect(dispatcherSpy).toHaveBeenCalledWith(expect.objectContaining({ view_call: true }));
        });

        it("can't call if there's an ongoing (pinned) call", () => {
            SdkConfig.add({
                element_call: {
                    use_exclusively: true,
                },
            });
            // allow element calls
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
            vi.spyOn(WidgetLayoutStore.instance, "isInContainer").mockReturnValue(true);
            const widget = { type: "m.jitsi" } as IApp;
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue({
                widget,
                on: () => {},
                off: () => {},
            } as unknown as Call);
            vi.spyOn(WidgetStore.instance, "getApps").mockReturnValue([widget]);
            render(<RoomHeader room={room} />, getWrapper());
            // Voice and video
            for (const button of screen.getAllByRole("button", { name: "Ongoing call" })) {
                expect(button).toHaveAttribute("aria-disabled", "true");
            }
        });

        it("clicking on ongoing (unpinned) call re-pins it", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 3);
            SdkConfig.add({
                element_call: { disable: true }, // This test is about Jitsi widget re-pinning, not Element Call
                setting_defaults: {
                    [UIFeature.Widgets]: true,
                },
            });
            // allow calls
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
            vi.spyOn(WidgetLayoutStore.instance, "isInContainer").mockReturnValue(false);
            const spy = vi.spyOn(WidgetLayoutStore.instance, "moveToContainer");

            const widget = { type: "m.jitsi" } as IApp;
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue({
                widget,
                on: () => {},
                off: () => {},
            } as unknown as Call);
            vi.spyOn(WidgetStore.instance, "getApps").mockReturnValue([widget]);

            render(<RoomHeader room={room} />, getWrapper());

            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(videoButton).not.toHaveAttribute("aria-disabled", "true");
            await user.click(videoButton);
            expect(spy).toHaveBeenCalledWith(room, widget, "top");
        });

        it("disables calling if there's a jitsi call", () => {
            mockRoomMembers(room, 2);
            vi.spyOn(SDKContextClass.instance.legacyCallHandler, "getCallForRoom").mockReturnValue(
                // The JS-SDK does not export the class `MatrixCall` only the type
                {} as MatrixCall,
            );
            const { container } = render(<RoomHeader room={room} />, getWrapper());
            for (const button of getAllByLabelText(container, "Ongoing call", { selector: "button" })) {
                expect(button).toHaveAttribute("aria-disabled", "true");
            }
        });

        it("calls using legacy or jitsi", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 2);
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockImplementation((key) => {
                if (key === "im.vector.modular.widgets") return true;
                return false;
            });
            render(<RoomHeader room={room} />, getWrapper());

            const voiceButton = screen.getByRole("button", { name: "Voice call" });
            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(voiceButton).not.toHaveAttribute("aria-disabled", "true");
            expect(videoButton).not.toHaveAttribute("aria-disabled", "true");

            const placeCallSpy = vi.spyOn(SDKContextClass.instance.legacyCallHandler, "placeCall");
            await user.click(voiceButton);
            expect(placeCallSpy).toHaveBeenLastCalledWith(room.roomId, CallType.Voice);

            await user.click(videoButton);
            expect(placeCallSpy).toHaveBeenLastCalledWith(room.roomId, CallType.Video);
        });

        it("calls using legacy or jitsi for large rooms", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 3);

            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockImplementation((key) => {
                if (key === "im.vector.modular.widgets") return true;
                return false;
            });

            render(<RoomHeader room={room} />, getWrapper());

            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(videoButton).not.toHaveAttribute("aria-disabled", "true");

            const placeCallSpy = vi.spyOn(SDKContextClass.instance.legacyCallHandler, "placeCall");
            await user.click(videoButton);
            expect(placeCallSpy).toHaveBeenLastCalledWith(room.roomId, CallType.Video);
        });

        it("calls using element call for large rooms", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 3);

            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockImplementation((key) => {
                if (key === ElementCallMemberEventType.name) return true;
                return false;
            });

            render(<RoomHeader room={room} />, getWrapper());

            const videoButton = screen.getByRole("button", { name: "Video call" });
            expect(videoButton).not.toHaveAttribute("aria-disabled", "true");

            const dispatcherSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});
            await user.click(videoButton);
            expect(dispatcherSpy).toHaveBeenCalledWith(expect.objectContaining({ view_call: true }));
        });

        it("buttons are disabled if there is an ongoing call", async () => {
            mockRoomMembers(room, 3);

            vi.spyOn(CallStore.prototype, "connectedCalls", "get").mockReturnValue(
                new Set([{ roomId: "some_other_room" } as Call]),
            );
            const { container } = render(<RoomHeader room={room} />, getWrapper());

            const [videoButton] = getAllByLabelText(container, "Ongoing call");

            expect(videoButton).toHaveAttribute("aria-disabled", "true");
        });

        it("join video call button is shown if there is an ongoing call", async () => {
            mockRoomMembers(room, 3);
            // Mock CallStore to return a call with 3 participants
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(createMockCall(ROOM_ID, 3));
            render(<RoomHeader room={room} />, getWrapper());
            const joinButton = getByLabelText(document.body, "Join video call");
            expect(joinButton).not.toHaveAttribute("aria-disabled", "true");
        });

        it("join voice call button is shown if there is an ongoing call", async () => {
            mockRoomMembers(room, 3);
            // Mock CallStore to return a call with 3 participants
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(createMockCall(ROOM_ID, 3, CallType.Voice));
            render(<RoomHeader room={room} />, getWrapper());
            const joinButton = getByLabelText(document.body, "Join voice call");
            expect(joinButton).not.toHaveAttribute("aria-disabled", "true");
        });

        it("clicking the join button of an ongoing video call joins as a video call", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 3);
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(createMockCall(ROOM_ID, 3, CallType.Video, true));
            render(<RoomHeader room={room} />, getWrapper());

            const dispatcherSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});
            await user.click(getByLabelText(document.body, "Join video call"));

            expect(dispatcherSpy).toHaveBeenCalledWith(expect.objectContaining({ view_call: true, voiceOnly: false }));
        });

        it("clicking the join button of an ongoing voice call joins as a voice call", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 3);
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(createMockCall(ROOM_ID, 3, CallType.Voice, true));
            render(<RoomHeader room={room} />, getWrapper());

            const dispatcherSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});
            await user.click(getByLabelText(document.body, "Join voice call"));

            expect(dispatcherSpy).toHaveBeenCalledWith(expect.objectContaining({ view_call: true, voiceOnly: true }));
        });

        it("join button is disabled if there is an other ongoing call", async () => {
            mockRoomMembers(room, 3);
            // Mock CallStore to return a call with 3 participants
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(createMockCall(ROOM_ID, 3));
            vi.spyOn(CallStore.prototype, "connectedCalls", "get").mockReturnValue(
                new Set([{ roomId: "some_other_room" } as Call]),
            );
            render(<RoomHeader room={room} />, getWrapper());
            const joinButton = getByLabelText(document.body, "Ongoing call");

            expect(joinButton).toHaveAttribute("aria-disabled", "true");
        });

        it("close lobby button is shown", async () => {
            mockRoomMembers(room, 3);

            mockRoomViewStore.isViewingCall.mockReturnValue(true);
            render(<RoomHeader room={room} />, getWrapper());
            expect(getByLabelText(document.body, "Close lobby")).toBeVisible();
        });

        it("close lobby button is shown if there is an ongoing call but we are viewing the lobby", async () => {
            mockRoomMembers(room, 3);
            // Mock CallStore to return a call with 3 participants
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(createMockCall(ROOM_ID, 3));
            mockRoomViewStore.isViewingCall.mockReturnValue(true);

            render(<RoomHeader room={room} />, getWrapper());
            expect(getByLabelText(document.body, "Close lobby")).toBeVisible();
        });

        it("don't show external conference button if the call is not shown", () => {
            mockRoomViewStore.isViewingCall.mockReturnValue(false);
            vi.spyOn(SdkConfig, "get").mockImplementation((key) => {
                return { guest_spa_url: "https://guest_spa_url.com", url: "https://spa_url.com" };
            });
            render(<RoomHeader room={room} />, getWrapper());
            expect(screen.queryByLabelText(_t("voip|get_call_link"))).not.toBeInTheDocument();

            mockRoomViewStore.isViewingCall.mockReturnValue(true);

            render(<RoomHeader room={room} />, getWrapper());

            expect(getByLabelText(document.body, _t("voip|get_call_link"))).toBeInTheDocument();
        });

        it("gives the option of element call or legacy calling for video", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 2);
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockImplementation((key) => {
                if (key === ElementCallMemberEventType.name) return true;
                return false;
            });
            render(<RoomHeader room={room} />, getWrapper());

            const button = screen.getByRole("button", { name: "Video call" });
            expect(button).not.toHaveAttribute("aria-disabled", "true");
            await user.click(button);
            const elementCallButton = screen.getByRole("menuitem", { name: "Aether Call" });
            const legacyCallButton = screen.getByRole("menuitem", { name: "Legacy Call" });
            expect(elementCallButton).toBeInTheDocument();
            expect(legacyCallButton).toBeInTheDocument();
        });
        it("gives the option of element call or legacy calling for voice in DM rooms", async () => {
            const user = userEvent.setup();
            mockRoomMembers(room, 2);
            vi.spyOn(room.currentState, "mayClientSendStateEvent").mockImplementation((key) => {
                if (key === ElementCallMemberEventType.name) return true;
                return false;
            });
            render(<RoomHeader room={room} />, getWrapper());

            const button = screen.getByRole("button", { name: "Voice call" });
            expect(button).not.toHaveAttribute("aria-disabled", "true");
            await user.click(button);
            const elementCallButton = screen.getByRole("menuitem", { name: "Aether Call" });
            const legacyCallButton = screen.getByRole("menuitem", { name: "Legacy Call" });
            expect(elementCallButton).toBeInTheDocument();
            expect(legacyCallButton).toBeInTheDocument();
        });
    });

    describe("public room", () => {
        it("shows a globe", async () => {
            const joinRuleEvent = new MatrixEvent({
                type: EventType.RoomJoinRules,
                content: { join_rule: JoinRule.Public },
                sender: MatrixClientPeg.get()!.getSafeUserId(),
                state_key: "",
                room_id: room.roomId,
            });
            await room.addLiveEvents([joinRuleEvent], { addToState: true });

            render(<RoomHeader room={room} />, getWrapper());

            expect(getByLabelText(document.body, "Public room")).toBeInTheDocument();
        });
    });

    it("does not show a user status for non-DM rooms", async () => {
        await SettingsStore.setValue("feature_user_status", null, SettingLevel.DEVICE, true);
        vi.mocked(client.doesServerSupportExtendedProfiles).mockResolvedValue(true);
        vi.mocked(client.getExtendedProfileProperty).mockResolvedValue({ emoji: "🐎", text: "on a horse" });

        render(<RoomHeader room={room} />, getWrapper());

        expect(screen.queryByText("on a horse")).not.toBeInTheDocument();
        expect(client.doesServerSupportExtendedProfiles).not.toHaveBeenCalled();
    });

    it("shows a history icon if the room is encrypted and has shared history", async () => {
        vi.mocked(client.getCrypto()!).isEncryptionEnabledInRoom.mockResolvedValue(true);
        await room.addLiveEvents(
            [
                new MatrixEvent({
                    type: "m.room.history_visibility",
                    content: { history_visibility: "shared" },
                    sender: MatrixClientPeg.get()!.getSafeUserId(),
                    state_key: "",
                    room_id: room.roomId,
                }),
            ],
            { addToState: true },
        );

        render(<RoomHeader room={room} />, getWrapper());
        await waitFor(() => expect(getByLabelText(document.body, "New members see history")).toBeVisible());
    });

    it("shows a user icon if the room is encrypted and has world readable history", async () => {
        vi.mocked(client.getCrypto()!).isEncryptionEnabledInRoom.mockResolvedValue(true);
        await room.addLiveEvents(
            [
                new MatrixEvent({
                    type: "m.room.history_visibility",
                    content: { history_visibility: "world_readable" },
                    sender: MatrixClientPeg.get()!.getSafeUserId(),
                    state_key: "",
                    room_id: room.roomId,
                }),
            ],
            { addToState: true },
        );

        render(<RoomHeader room={room} />, getWrapper());
        await waitFor(() => expect(getByLabelText(document.body, "Anyone can see history")).toBeVisible());
    });

    describe("dm", () => {
        beforeEach(() => {
            // Make the mocked room a DM
            vi.mocked(DMRoomMap.shared().getUserIdForRoomId).mockImplementation((roomId) => {
                if (roomId === room.roomId) return "@user:example.com";
            });
            room.getMember = vi.fn((userId) => new RoomMember(room.roomId, userId));
            room.getJoinedMembers = vi.fn().mockReturnValue([
                {
                    userId: "@me:example.org",
                    name: "Member",
                    rawDisplayName: "Member",
                    roomId: room.roomId,
                    membership: KnownMembership.Join,
                    getAvatarUrl: () => "mxc://avatar.url/image.png",
                    getMxcAvatarUrl: () => "mxc://avatar.url/image.png",
                },
                {
                    userId: "@bob:example.org",
                    name: "Other Member",
                    rawDisplayName: "Other Member",
                    roomId: room.roomId,
                    membership: KnownMembership.Join,
                    getAvatarUrl: () => "mxc://avatar.url/image.png",
                    getMxcAvatarUrl: () => "mxc://avatar.url/image.png",
                },
            ]);
            vi.spyOn(CallStore.instance, "getConfiguredRTCTransports").mockReturnValue([
                { type: "livekit", livekit_service_url: "https://example.org" },
            ]);
            // A DM is encrypted, and the header works out a shield only for an encrypted room.
            vi.mocked(client.getCrypto()!).isEncryptionEnabledInRoom.mockResolvedValue(true);
        });

        afterEach(() => {
            SdkConfig.reset();
        });

        it.each([
            [ShieldUtils.E2EStatus.Verified, "Verified"],
            [ShieldUtils.E2EStatus.Warning, "Untrusted"],
        ])("shows the %s icon", async (value: ShieldUtils.E2EStatus, expectedLabel: string) => {
            vi.spyOn(ShieldUtils, "shieldStatusForRoom").mockResolvedValue(value);

            render(<RoomHeader room={room} />, getWrapper());

            await waitFor(() => expect(getByLabelText(document.body, expectedLabel)).toBeInTheDocument());
        });

        it("shows the user status", async () => {
            await SettingsStore.setValue("feature_user_status", null, SettingLevel.DEVICE, true);
            vi.mocked(client.doesServerSupportExtendedProfiles).mockResolvedValue(true);
            vi.mocked(client.getExtendedProfileProperty).mockResolvedValue({ emoji: "🐎", text: "on a horse" });

            render(<RoomHeader room={room} />, getWrapper());

            await waitFor(() => expect(screen.getByText("on a horse")).toBeInTheDocument());
            expect(screen.getByText("🐎")).toBeInTheDocument();
        });

        it("updates user status when it changes", async () => {
            await SettingsStore.setValue("feature_user_status", null, SettingLevel.DEVICE, true);
            vi.mocked(client.doesServerSupportExtendedProfiles).mockResolvedValue(true);
            vi.mocked(client.getExtendedProfileProperty).mockResolvedValue({ emoji: "🐎", text: "on a horse" });

            render(<RoomHeader room={room} />, getWrapper());

            vi.mocked(client.getExtendedProfileProperty).mockResolvedValue({ emoji: "🐴", text: "is a horse" });
            client.emit(ClientEvent.UserProfileUpdate, "@bob:example.org", { emoji: "🐴", text: "is a horse" });

            await waitFor(() => expect(screen.getByText("is a horse")).toBeInTheDocument());
            expect(screen.getByText("🐴")).toBeInTheDocument();
        });

        it("does not show the user status when the feature is disabled", async () => {
            await SettingsStore.setValue("feature_user_status", null, SettingLevel.DEVICE, false);
            vi.mocked(client.doesServerSupportExtendedProfiles).mockResolvedValue(true);
            vi.mocked(client.getExtendedProfileProperty).mockResolvedValue({ emoji: "🐎", text: "on a horse" });

            render(<RoomHeader room={room} />, getWrapper());

            expect(screen.queryByText("on a horse")).not.toBeInTheDocument();
            expect(client.doesServerSupportExtendedProfiles).not.toHaveBeenCalled();
        });

        it("does not show the face pile for DMs", () => {
            SdkConfig.put({
                features: {
                    feature_notifications: false,
                },
            });
            const { asFragment } = render(<RoomHeader room={room} />, getWrapper());

            expect(asFragment()).toMatchSnapshot();
        });

        it("updates the icon when the encryption status changes", async () => {
            // The room starts verified
            vi.spyOn(ShieldUtils, "shieldStatusForRoom").mockResolvedValue(ShieldUtils.E2EStatus.Verified);
            render(<RoomHeader room={room} />, getWrapper());
            await waitFor(() => expect(getByLabelText(document.body, "Verified")).toBeInTheDocument());

            // A new member joins, and the room becomes unverified
            vi.spyOn(ShieldUtils, "shieldStatusForRoom").mockResolvedValue(ShieldUtils.E2EStatus.Warning);
            act(() => {
                room.emit(
                    RoomStateEvent.Members,
                    new MatrixEvent({
                        event_id: "$event_id",
                        type: EventType.RoomMember,
                        state_key: "@alice:example.org",
                        content: {
                            membership: "join",
                        },
                        room_id: ROOM_ID,
                        sender: "@alice:example.org",
                    }),
                    room.currentState,
                    new RoomMember(room.roomId, "@alice:example.org"),
                );
            });
            await waitFor(() => expect(getByLabelText(document.body, "Untrusted")).toBeInTheDocument());

            // The user becomes verified
            vi.spyOn(ShieldUtils, "shieldStatusForRoom").mockResolvedValue(ShieldUtils.E2EStatus.Verified);
            act(() => {
                MatrixClientPeg.get()!.emit(
                    CryptoEvent.UserTrustStatusChanged,
                    "@alice:example.org",
                    new UserVerificationStatus(true, true, true, false),
                );
            });
            await waitFor(() => expect(getByLabelText(document.body, "Verified")).toBeInTheDocument());

            // An unverified device is added
            vi.spyOn(ShieldUtils, "shieldStatusForRoom").mockResolvedValue(ShieldUtils.E2EStatus.Warning);
            act(() => {
                MatrixClientPeg.get()!.emit(CryptoEvent.DevicesUpdated, ["@alice:example.org"], false);
            });
            await waitFor(() => expect(getByLabelText(document.body, "Untrusted")).toBeInTheDocument());
        });
    });

    describe("ask to join disabled", () => {
        it("does not render the RoomKnocksBar", () => {
            render(<RoomHeader room={room} />, getWrapper());
            expect(screen.queryByRole("heading", { name: "Asking to join" })).not.toBeInTheDocument();
        });
    });

    describe("ask to join enabled", () => {
        it("does render the RoomKnocksBar", async () => {
            await SettingsStore.setValue("feature_ask_to_join", null, SettingLevel.DEVICE, true);
            vi.spyOn(room, "canInvite").mockReturnValue(true);
            vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Knock);
            vi.spyOn(room, "getMembersWithMembership").mockReturnValue([new RoomMember(room.roomId, "@foo")]);

            render(<RoomHeader room={room} />, getWrapper());
            expect(screen.getByRole("heading", { name: "Asking to join" })).toBeInTheDocument();
        });
    });

    it("should open room settings when clicking the room avatar", async () => {
        const user = userEvent.setup();
        render(<RoomHeader room={room} />, getWrapper());

        const dispatcherSpy = vi.spyOn(dispatcher, "dispatch");
        await user.click(getByLabelText(document.body, "Open room settings"));
        expect(dispatcherSpy).toHaveBeenCalledWith(expect.objectContaining({ action: "open_room_settings" }));
    });
});

/**
 * Creates a mock Call object with stable participants to prevent React dependency errors
 */
function createMockCall(
    roomId: string = "!1:example.org",
    participantCount: number = 0,
    callType: CallType = CallType.Video,
    isElementCall: boolean = false,
): Call {
    const participants = new Map();

    // Create mock participants with devices
    for (let i = 0; i < participantCount; i++) {
        const mockMember = {
            userId: `@user-${i}:example.org`,
            name: `Member ${i}`,
        } as RoomMember;

        const deviceSet = new Set([`device-${i}`]);
        participants.set(mockMember, deviceSet);
    }

    return {
        roomId,
        participants,
        widget: { id: "test-widget", type: isElementCall ? "m.call" : undefined },
        connectionState: "disconnected",
        callType,
        on: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
    } as unknown as Call;
}

/**
 *
 * @param count the number of users to create
 */
function mockRoomMembers(room: Room, count: number) {
    const members = Array(count)
        .fill(0)
        .map((_, index) => ({
            userId: `@user-${index}:example.org`,
            name: `Member ${index}`,
            rawDisplayName: `Member ${index}`,
            roomId: room.roomId,
            membership: KnownMembership.Join,
            getAvatarUrl: () => `mxc://avatar.url/user-${index}.png`,
            getMxcAvatarUrl: () => `mxc://avatar.url/user-${index}.png`,
        }));

    room.currentState.setJoinedMemberCount(members.length);
    room.getJoinedMembers = vi.fn().mockReturnValue(members);
}
