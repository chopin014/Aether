/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { fireEvent, render, screen, waitFor } from "test-utils-rtl";
import {
    EventTimeline,
    EventType,
    JoinRule,
    MatrixEvent,
    Room,
    RoomStateEvent,
    Visibility,
} from "matrix-js-sdk/src/matrix";
import { clearAllModals, getMockClientWithEventEmitter, mockClientMethodsUser, TestSDKContext } from "test-utils";

import RoomSettingsDialog from "./RoomSettingsDialog";
import InfoDialog from "./InfoDialog";
import Modal from "../../../Modal";
import { SlidingSyncManager } from "../../../SlidingSyncManager";
import MatrixClientContext from "../../../contexts/MatrixClientContext";
import { SDKContextClass } from "../../../contexts/SDKContextClass";
import SettingsStore from "../../../settings/SettingsStore";
import { UIFeature } from "../../../settings/UIFeature";
import DMRoomMap from "../../../utils/DMRoomMap";
import { RoomSettingsTab } from "./RoomSettingsDialog-tab.ts";
import type SpaceStore from "../../../stores/spaces/SpaceStore";
import { RoleStore } from "../../../roles/RoleStore";

describe("<RoomSettingsDialog />", () => {
    const userId = "@alice:server.org";
    const mockClient = getMockClientWithEventEmitter({
        ...mockClientMethodsUser(userId),
        isRoomEncrypted: vi.fn().mockReturnValue(false),
        getRoom: vi.fn(),
        getRooms: vi.fn().mockReturnValue([]),
        getDomain: vi.fn().mockReturnValue("server.org"),
        getClientWellKnown: vi.fn().mockReturnValue(undefined),
        getCrypto: vi.fn().mockReturnValue(undefined),
        getLocalAliases: vi.fn().mockResolvedValue({ aliases: [] }),
        getRoomDirectoryVisibility: vi.fn().mockResolvedValue({ visibility: Visibility.Private }),
        getOrCreateFilter: vi.fn(),
    });

    const roomId = "!room:server.org";
    const room = new Room(roomId, mockClient, userId);
    room.name = "Test Room";
    const room2 = new Room("!room2:server.org", mockClient, userId);
    room2.name = "Another Room";

    let sdkContext: TestSDKContext;

    vi.spyOn(SettingsStore, "getValue");

    beforeEach(() => {
        vi.clearAllMocks();

        mockClient.getRoom.mockImplementation((roomId) => {
            if (roomId === room.roomId) return room;
            if (roomId === room2.roomId) return room2;
            return null;
        });

        sdkContext = new TestSDKContext();
        sdkContext._client = mockClient;

        vi.spyOn(SettingsStore, "getValue").mockReset().mockReturnValue(false);

        const dmRoomMap = {
            getUserIdForRoomId: vi.fn(),
        } as unknown as DMRoomMap;
        vi.spyOn(DMRoomMap, "shared").mockReturnValue(dmRoomMap);
    });

    const getComponent = (onFinished = vi.fn(), propRoomId = roomId) =>
        render(<RoomSettingsDialog roomId={propRoomId} onFinished={onFinished} sdkContext={sdkContext} />, {
            wrapper: ({ children }) => (
                <MatrixClientContext.Provider value={mockClient}>{children}</MatrixClientContext.Provider>
            ),
        });

    it("catches errors when room is not found", () => {
        getComponent(undefined, "!room-that-does-not-exist");
        expect(screen.getByText("Something went wrong!")).toBeInTheDocument();
    });

    it("updates when roomId prop changes", () => {
        const { rerender, getByText } = getComponent(undefined, roomId);

        expect(getByText(`Room Settings - ${room.name}`)).toBeInTheDocument();

        rerender(<RoomSettingsDialog roomId={room2.roomId} onFinished={vi.fn()} sdkContext={sdkContext} />);

        expect(getByText(`Room Settings - ${room2.name}`)).toBeInTheDocument();
    });

    describe("under sliding sync", () => {
        afterEach(async () => {
            await clearAllModals();
        });

        it("keeps the room subscribed while open, follows a new room and lets go when closed", () => {
            const releaseFirst = vi.fn();
            const releaseSecond = vi.fn();
            const hold = vi
                .spyOn(SlidingSyncManager.instance, "holdRoom")
                .mockReturnValueOnce(releaseFirst)
                .mockReturnValueOnce(releaseSecond);
            const { rerender, unmount } = getComponent(undefined, roomId);
            expect(hold).toHaveBeenCalledWith(roomId);

            rerender(<RoomSettingsDialog roomId={room2.roomId} onFinished={vi.fn()} sdkContext={sdkContext} />);
            expect(hold).toHaveBeenLastCalledWith(room2.roomId);
            expect(releaseFirst).toHaveBeenCalledTimes(1);
            expect(releaseSecond).not.toHaveBeenCalled();

            unmount();
            expect(releaseSecond).toHaveBeenCalledTimes(1);
        });

        it("lets go of the room when another static dialog takes its place", async () => {
            // Replacing a static dialog never settles its `finished`, so only unmounting can release the room.
            // Dialogs render in strict mode, which mounts them twice: count the holds still held.
            let held = 0;
            vi.spyOn(SlidingSyncManager.instance, "holdRoom").mockImplementation(() => {
                ++held;
                let released = false;
                return () => {
                    if (released) return;
                    released = true;
                    --held;
                };
            });
            Modal.createDialog(RoomSettingsDialog, { roomId, sdkContext }, undefined, false, true);
            await screen.findByText(`Room Settings - ${room.name}`);
            expect(held).toBe(1);

            Modal.createDialog(InfoDialog, { title: "Elsewhere" }, undefined, false, true);
            await screen.findByText("Elsewhere");
            await waitFor(() => expect(held).toBe(0));
        });
    });

    describe("Settings tabs", () => {
        it("renders default tabs correctly", () => {
            const { container } = getComponent();
            expect(container.querySelectorAll(".mx_TabbedView_tabLabel")).toMatchSnapshot();
        });

        it("uses the channel settings navigation in the desktop shell", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) => settingName === "feature_desktop_shell",
            );
            const { container } = getComponent();

            expect(screen.getByRole("dialog", { name: "Channel settings for Test Room" })).toBeInTheDocument();
            expect(screen.getByRole("navigation", { name: "Channel settings for Test Room" })).toBeInTheDocument();
            expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
            expect(screen.getByRole("tab", { name: "Security & Privacy" })).toBeInTheDocument();
            expect(screen.getByRole("tab", { name: "Permissions" })).toBeInTheDocument();
            expect(container.querySelector(".mx_TabbedView_tabLabels")).not.toBeInTheDocument();
        });

        it("gives a channel of a server that uses roles Discord's channel permissions", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) => settingName === "feature_desktop_shell",
            );
            const space = new Room("!space:server.org", mockClient, userId);
            const state = (type: string, stateKey: string, content: object): MatrixEvent =>
                new MatrixEvent({ type, state_key: stateKey, content, sender: userId, room_id: space.roomId });
            space.currentState.setStateEvents([
                state(EventType.RoomCreate, "", { type: "m.space", room_version: "11" }),
                state(EventType.RoomMember, userId, { membership: "join" }),
                state(EventType.RoomPowerLevels, "", { users: { [userId]: 100 } }),
                state(EventType.SpaceChild, roomId, { via: ["server.org"] }),
                state("io.aether.role", "everyone", { v: 1, name: "", position: 0, permissions: [] }),
            ]);
            space.updateMyMembership("join");
            mockClient.getRooms.mockReturnValue([space, room]);
            mockClient.getRoom.mockImplementation((id) => (id === space.roomId ? space : id === roomId ? room : null));

            render(
                <RoomSettingsDialog
                    roomId={roomId}
                    initialTabId={RoomSettingsTab.Roles}
                    onFinished={vi.fn()}
                    sdkContext={sdkContext}
                />,
                {
                    wrapper: ({ children }) => (
                        <MatrixClientContext.Provider value={mockClient}>{children}</MatrixClientContext.Provider>
                    ),
                },
            );
            expect(screen.getByRole("switch", { name: "Private Channel" })).toBeInTheDocument();
            RoleStore.instance.stop();
            mockClient.getRooms.mockReturnValue([]);
        });

        it("opens the selected security tab in the desktop shell", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) => settingName === "feature_desktop_shell",
            );
            const spaceStoreSpy = vi.spyOn(SDKContextClass.instance, "spaceStore", "get").mockReturnValue({
                activeSpaceRoom: undefined,
            } as unknown as SpaceStore);
            const { unmount } = render(
                <RoomSettingsDialog
                    roomId={roomId}
                    initialTabId={RoomSettingsTab.Security}
                    onFinished={vi.fn()}
                    sdkContext={sdkContext}
                />,
                {
                    wrapper: ({ children }) => (
                        <MatrixClientContext.Provider value={mockClient}>{children}</MatrixClientContext.Provider>
                    ),
                },
            );

            expect(screen.getByRole("tab", { name: "Security & Privacy" })).toHaveAttribute("aria-selected", "true");
            expect(screen.getByRole("tabpanel")).toHaveAttribute(
                "aria-labelledby",
                "mx_tabpanel_ROOM_SECURITY_TAB_label",
            );
            unmount();
            spaceStoreSpy.mockRestore();
        });

        describe("people settings tab", () => {
            it("does not render when disabled and room join rule is not knock", () => {
                vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Invite);
                getComponent();
                expect(screen.queryByTestId("settings-tab-ROOM_PEOPLE_TAB")).not.toBeInTheDocument();
            });

            it("does not render when disabled and room join rule is knock", () => {
                vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Knock);
                getComponent();
                expect(screen.queryByTestId("settings-tab-ROOM_PEOPLE_TAB")).not.toBeInTheDocument();
            });

            it("does not render when enabled and room join rule is not knock", () => {
                vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => setting === "feature_ask_to_join");
                vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Invite);
                getComponent();
                expect(screen.queryByTestId("settings-tab-ROOM_PEOPLE_TAB")).not.toBeInTheDocument();
            });

            it("renders when enabled and room join rule is knock", () => {
                vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => setting === "feature_ask_to_join");
                vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Knock);
                getComponent();
                expect(screen.getByTestId("settings-tab-ROOM_PEOPLE_TAB")).toBeInTheDocument();
            });

            it("re-renders on room join rule changes", async () => {
                vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => setting === "feature_ask_to_join");
                vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Knock);
                getComponent();
                vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Invite);
                mockClient.emit(
                    RoomStateEvent.Events,
                    new MatrixEvent({ content: {}, type: EventType.RoomJoinRules }),
                    room.getLiveTimeline().getState(EventTimeline.FORWARDS)!,
                    null,
                );
                await waitFor(() =>
                    expect(screen.queryByTestId("settings-tab-ROOM_PEOPLE_TAB")).not.toBeInTheDocument(),
                );
            });
        });

        it("always renders voip settings tab when enabled", () => {
            getComponent();
            expect(screen.getByTestId("settings-tab-ROOM_VOIP_TAB")).toBeInTheDocument();
        });

        it("renders bridges settings tab when enabled", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) => settingName === "feature_bridge_state",
            );
            getComponent();
            expect(screen.getByTestId("settings-tab-ROOM_BRIDGES_TAB")).toBeInTheDocument();
        });

        it("renders advanced settings tab when enabled", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) => settingName === UIFeature.AdvancedSettings,
            );
            getComponent();
            expect(screen.getByTestId("settings-tab-ROOM_ADVANCED_TAB")).toBeInTheDocument();
        });
    });

    describe("poll history", () => {
        beforeEach(() => {
            mockClient.getOrCreateFilter.mockResolvedValue("filterId");
        });
        it("renders poll history tab", () => {
            getComponent();
            expect(screen.getByTestId("settings-tab-ROOM_POLL_HISTORY_TAB")).toBeInTheDocument();
        });

        it("displays poll history when tab clicked", () => {
            const { container } = getComponent();

            fireEvent.click(screen.getByText("Polls"));

            expect(container.querySelector(".mx_SettingsTab")).toMatchSnapshot();
        });
    });
});
