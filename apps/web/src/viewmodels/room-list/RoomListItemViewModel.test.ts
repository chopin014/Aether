/*
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import EventEmitter from "node:events";
import { vi, describe, it, expect, beforeEach, afterEach, type Mock } from "vitest";
import {
    type MatrixClient,
    ClientEvent,
    MatrixEvent,
    MatrixEventEvent,
    EventType,
    JoinRule,
    KnownMembership,
    NotificationCountType,
    Room,
    RoomEvent,
    RoomStateEvent,
    PendingEventOrdering,
    RoomMember,
} from "matrix-js-sdk/src/matrix";
import { CallType } from "matrix-js-sdk/src/webrtc/call";
import { createTestClient, flushPromises } from "test-utils";

import { RoomNotificationState } from "../../stores/notifications/RoomNotificationState";
import { RoomNotificationStateStore } from "../../stores/notifications/RoomNotificationStateStore";
import { NotificationStateEvents } from "../../stores/notifications/NotificationState";
import { type MessagePreview, MessagePreviewStore } from "../../stores/message-preview";
import SettingsStore, { type CallbackFn } from "../../settings/SettingsStore";
import DMRoomMap from "../../utils/DMRoomMap";
import { DefaultTagID } from "../../stores/room-list-v3/skip-list/tag";
import dispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { CallStore, CallStoreEvent } from "../../stores/CallStore";
import { CallEvent, ConnectionState, ElementCall, NO_SCREEN_SHARE, type Call } from "../../models/Call";
import { emptyCallConnectionStats } from "../../models/CallConnectionStats";
import { RoomListItemViewModel } from "./RoomListItemViewModel";
import { SlidingSyncManager } from "../../SlidingSyncManager";
import * as RoomNotifs from "../../RoomNotifs";
import { RoomNotifState as ElementRoomNotifState } from "../../RoomNotifs";
import { PROPERTY_UPDATED } from "../../stores/local-echo/GenericEchoChamber";
import { EchoChamber } from "../../stores/local-echo/EchoChamber";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { VoiceUserPreferences, VoiceUserPreferencesEvent } from "../../audio/desktop/VoiceUserPreferences";
import { mediaFromMxc } from "../../customisations/Media";
import RoomListStoreV3 from "../../stores/room-list-v3/RoomListStoreV3";
import * as tagRoomModule from "../../utils/room/tagRoom";
import { CHATS_TAG } from "../../stores/room-list-v3/section";
import { type VoiceState } from "@element-hq/element-call-component/api";
import RightPanelStore from "../../stores/right-panel/RightPanelStore";
import { RightPanelPhases } from "../../stores/right-panel/RightPanelStorePhases";
import { UPDATE_EVENT } from "../../stores/AsyncStore";
import { RoomSettingsTab } from "../../components/views/dialogs/RoomSettingsDialog-tab";
import { prepareCallInBackground, prepareCallSoon } from "../../components/views/voip/prepareElementCall";
import { type RoomViewStore } from "../../stores/RoomViewStore";
import { VOICE_STATE_EVENT_TYPE } from "../../utils/call/publishedVoiceState";
import { VOICE_MOVE_EVENT_TYPE } from "../../utils/call/voiceMove";
import { getServerVoiceMute, onServerVoiceMutesChanged } from "../../utils/call/serverVoiceMute";
import { viewedAsPermissions, ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";

vi.mock("../../utils/call/serverVoiceMute", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../utils/call/serverVoiceMute")>()),
    getServerVoiceMute: vi.fn(() => ({ muted: false, deafened: false })),
    onServerVoiceMutesChanged: vi.fn(() => () => {}),
}));

vi.mock("../../roles/ViewAsRoleStore", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../roles/ViewAsRoleStore")>()),
    viewedAsPermissions: vi.fn(() => undefined),
}));

// Nobody is muted by a moderator unless a test says so, and nobody views a server as some roles.
beforeEach(() => {
    vi.mocked(getServerVoiceMute).mockReturnValue({ muted: false, deafened: false });
    vi.mocked(viewedAsPermissions).mockReturnValue(undefined);
});

vi.mock("../../components/views/voip/prepareElementCall", () => ({
    prepareCallSoon: vi.fn(),
    prepareCallInBackground: vi.fn(),
}));
vi.mock("../desktop/VoiceUserMenuViewModel", () => ({
    VoiceUserMenuViewModel: class {
        public constructor(private readonly props: { userId: string }) {}
        public getSnapshot = (): { userId: string } => ({ userId: this.props.userId });
        public dispose(): void {}
    },
}));

vi.mock("./utils", () => ({
    hasAccessToOptionsMenu: vi.fn().mockReturnValue(true),
    hasAccessToNotificationMenu: vi.fn().mockReturnValue(true),
}));

vi.mock("../../stores/CallStore", () => ({
    __esModule: true,
    CallStore: {
        instance: {
            getCall: vi.fn(),
            on: vi.fn(),
            off: vi.fn(),
            emit: vi.fn(),
        },
    },
    CallStoreEvent: {
        Call: "call",
        ConnectedCalls: "connected_calls",
    },
}));

describe("RoomListItemViewModel", () => {
    let matrixClient: MatrixClient;
    let room: Room;
    let notificationState: RoomNotificationState;
    let viewModel: RoomListItemViewModel;

    beforeEach(() => {
        matrixClient = createTestClient();
        room = new Room("!room:server", matrixClient, matrixClient.getSafeUserId(), {
            pendingEventOrdering: PendingEventOrdering.Detached,
        });

        // Set room name
        room.name = "Test Room";

        notificationState = new RoomNotificationState(room, false);
        vi.spyOn(RoomNotificationStateStore.instance, "getRoomState").mockReturnValue(notificationState);

        const dmRoomMap = {
            getUserIdForRoomId: vi.fn().mockReturnValue(undefined),
        } as unknown as DMRoomMap;
        DMRoomMap.setShared(dmRoomMap);

        vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => {
            if (setting === "RoomList.showMessagePreview") return false;
            if (setting === "RoomList.OrderedCustomSections") return [];
            if (setting === "RoomList.CustomSectionData") return {};
            return false;
        });
        vi.spyOn(SettingsStore, "setValue").mockResolvedValue(undefined);
        vi.spyOn(SettingsStore, "watchSetting").mockImplementation(() => "watcher-id");

        vi.spyOn(MessagePreviewStore.instance, "getPreviewForRoom").mockResolvedValue(null);
        vi.spyOn(CallStore.instance, "getCall").mockReturnValue(null);
        vi.spyOn(RoomListStoreV3.instance, "orderedSectionTags", "get").mockReturnValue([]);
    });

    afterEach(() => {
        viewModel?.dispose();
        vi.restoreAllMocks();
    });

    describe("desktop channel customisation", () => {
        beforeEach(() => {
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
                setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
            );
            vi.spyOn(MatrixClientPeg, "safeGet").mockReturnValue(matrixClient);
        });

        it("shows only the current room's open thread, refreshes its label and disposes listeners", async () => {
            const root = new MatrixEvent({
                event_id: "$thread",
                room_id: room.roomId,
                type: EventType.RoomMessage,
                sender: matrixClient.getSafeUserId(),
                content: { msgtype: "m.text", body: "Release planning" },
            });
            const store = RightPanelStore.instance;
            const card = vi.spyOn(store, "currentCard", "get").mockReturnValue({
                phase: RightPanelPhases.ThreadView,
                state: { threadHeadEvent: root },
            });
            const open = vi.spyOn(store, "isOpen", "get").mockReturnValue(true);
            const dispatch = vi.spyOn(dispatcher, "dispatch");
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().activeThread).toMatchObject({ id: "$thread", title: "Release planning" });
            viewModel.onOpenActiveThread();
            expect(dispatch).toHaveBeenCalledWith({ action: Action.ShowThread, rootEvent: root });
            root.getContent().body = "Updated starter";
            root.emit(MatrixEventEvent.Replaced, root);
            await flushPromises();
            expect(viewModel.getSnapshot().activeThread?.title).toBe("Updated starter");
            open.mockReturnValue(false);
            store.emit(UPDATE_EVENT);
            expect(viewModel.getSnapshot().activeThread).toBeUndefined();
            open.mockReturnValue(true);
            card.mockReturnValue({
                phase: RightPanelPhases.ThreadView,
                state: {
                    threadHeadEvent: new MatrixEvent({
                        event_id: "$another",
                        room_id: "!different:example.org",
                        type: EventType.RoomMessage,
                    }),
                },
            });
            store.emit(UPDATE_EVENT);
            expect(viewModel.getSnapshot().activeThread).toBeUndefined();
            viewModel.dispose();
            expect(root.listenerCount(MatrixEventEvent.Replaced)).toBe(0);
        });

        it("shows a room outside a server as a conversation, with how many people are in it", () => {
            vi.spyOn(room, "getJoinedMemberCount").mockReturnValue(5);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient });
            expect(viewModel.getSnapshot()).toMatchObject({ channelKind: undefined, memberCount: 5 });

            vi.mocked(room.getJoinedMemberCount).mockReturnValue(6);
            room.emit(RoomStateEvent.Members, new MatrixEvent(), room.currentState, null as never);
            expect(viewModel.getSnapshot().memberCount).toBe(6);
        });

        it("gives a server's channels and direct messages no member count", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot()).toMatchObject({ channelKind: "text", memberCount: undefined });
        });

        it("uses the room avatar as the channel icon and follows its changes", () => {
            const avatar = vi.spyOn(room, "getMxcAvatarUrl").mockReturnValue(null);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().channelIconUrl).toBeUndefined();

            avatar.mockReturnValue("mxc://example.org/icon");
            room.emit(
                RoomStateEvent.Events,
                new MatrixEvent({ type: EventType.RoomAvatar, state_key: "" }),
                room.currentState,
                null,
            );
            expect(viewModel.getSnapshot().channelIconUrl).toBe(
                mediaFromMxc("mxc://example.org/icon").getThumbnailOfSourceHttp(40, 40, "crop"),
            );
        });

        it("offers channel editing only to those who may rename the room", () => {
            const maySend = vi.spyOn(room.currentState, "maySendStateEvent").mockReturnValue(false);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().canEditChannel).toBe(false);

            maySend.mockReturnValue(true);
            room.emit(
                RoomStateEvent.Events,
                new MatrixEvent({ type: EventType.RoomPowerLevels, state_key: "" }),
                room.currentState,
                null,
            );
            expect(viewModel.getSnapshot().canEditChannel).toBe(true);
            expect(maySend).toHaveBeenCalledWith(EventType.RoomName, matrixClient.getSafeUserId());
        });

        it("offers only what the roles the user views the server as may do, as Discord does", () => {
            vi.spyOn(room.currentState, "maySendStateEvent").mockReturnValue(true);
            vi.spyOn(room, "canInvite").mockReturnValue(true);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot()).toMatchObject({ canEditChannel: true, canInvite: true });

            vi.mocked(viewedAsPermissions).mockReturnValue(new Set(["view_channel"]));
            ViewAsRoleStore.instance.emit(ViewAsRoleStoreEvent.Changed);
            expect(viewModel.getSnapshot()).toMatchObject({ canEditChannel: false, canInvite: false });

            vi.mocked(viewedAsPermissions).mockReturnValue(new Set(["manage_channels", "create_invite"]));
            ViewAsRoleStore.instance.emit(ViewAsRoleStoreEvent.Changed);
            expect(viewModel.getSnapshot()).toMatchObject({ canEditChannel: true, canInvite: true });
        });

        it.each([
            [JoinRule.Invite, true],
            [JoinRule.Knock, true],
            [JoinRule.Private, true],
            [JoinRule.Restricted, false],
            [JoinRule.Public, false],
        ])("marks a channel with the %s join rule as private: %s", (joinRule, isPrivate) => {
            vi.spyOn(room, "getJoinRule").mockReturnValue(joinRule);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().isPrivateChannel).toBe(isPrivate);
        });

        it("counts only a channel's mentions for its badge", () => {
            vi.spyOn(notificationState, "isMention", "get").mockReturnValue(true);
            vi.spyOn(notificationState, "count", "get").mockReturnValue(12);
            const unread = vi.spyOn(RoomNotifs, "getUnreadNotificationCount").mockReturnValue(2);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().mentionCount).toBe(2);
            expect(unread).toHaveBeenCalledWith(room, NotificationCountType.Highlight, true);

            // A mention the server did not count still shows as one.
            unread.mockReturnValue(0);
            notificationState.emit(NotificationStateEvents.Update);
            expect(viewModel.getSnapshot().mentionCount).toBe(1);
        });

        it("follows the room's notification level when it changes elsewhere", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            const echo = EchoChamber.forRoom(room);
            vi.spyOn(echo, "notificationVolume", "get").mockReturnValue(ElementRoomNotifState.Mute);
            echo.emit(PROPERTY_UPDATED);
            expect(viewModel.getSnapshot().notification.muted).toBe(true);
        });

        it("follows a channel's mention count when only that count changes", () => {
            vi.spyOn(notificationState, "isMention", "get").mockReturnValue(true);
            const unread = vi.spyOn(RoomNotifs, "getUnreadNotificationCount").mockReturnValue(1);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            unread.mockReturnValue(2);
            room.emit(RoomEvent.UnreadNotifications);
            expect(viewModel.getSnapshot().mentionCount).toBe(2);
        });

        it("has no mention count without a mention", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().mentionCount).toBeUndefined();
        });

        it("follows a channel's join rule as it changes", () => {
            const joinRule = vi.spyOn(room, "getJoinRule").mockReturnValue(JoinRule.Restricted);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().isPrivateChannel).toBe(false);

            joinRule.mockReturnValue(JoinRule.Invite);
            room.emit(
                RoomStateEvent.Events,
                new MatrixEvent({ type: EventType.RoomJoinRules, state_key: "" }),
                room.currentState,
                null,
            );
            expect(viewModel.getSnapshot().isPrivateChannel).toBe(true);
        });

        it("opens the channel's general settings to edit it", () => {
            const dispatch = vi.spyOn(dispatcher, "dispatch");
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            viewModel.onEditChannel();
            expect(dispatch).toHaveBeenCalledWith({
                action: "open_room_settings",
                room_id: room.roomId,
                initial_tab_id: RoomSettingsTab.General,
            });
        });

        it("shares one channel menu per item, built on this item's actions", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            const menu = viewModel.getChannelMenu();
            expect(viewModel.getChannelMenu()).toBe(menu);
            expect(menu.getSnapshot()).toMatchObject({ name: room.name, kind: "text" });
        });

        it("leaves direct messages without a channel icon or edit entry", () => {
            vi.mocked(DMRoomMap.shared().getUserIdForRoomId).mockReturnValue("@alice:server");
            vi.spyOn(room, "getMxcAvatarUrl").mockReturnValue("mxc://example.org/alice");
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot()).toMatchObject({
                channelIconUrl: undefined,
                canEditChannel: false,
                isPrivateChannel: false,
            });
        });
    });

    it("lets the people in a voice channel's call be dragged only by those who may move them", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        let mayMove = false;
        const maySend = vi
            .spyOn(room.currentState, "maySendStateEvent")
            .mockImplementation((type) => type === VOICE_MOVE_EVENT_TYPE && mayMove);

        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().canMoveCallParticipants).toBe(false);

        // Promoted: the power level change reaches the row.
        mayMove = true;
        room.emit(
            RoomStateEvent.Events,
            new MatrixEvent({ type: EventType.RoomPowerLevels, state_key: "" }),
            room.currentState,
            null,
        );
        expect(viewModel.getSnapshot().canMoveCallParticipants).toBe(true);
        expect(maySend).toHaveBeenCalledWith(VOICE_MOVE_EVENT_TYPE, matrixClient.getSafeUserId());
    });

    it("dates an occupied voice channel from its oldest call membership", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["device1"])]]),
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        const memberships = [{ createdTs: () => 2_000 }, { createdTs: () => 1_000 }, { createdTs: () => 3_000 }];
        vi.mocked(matrixClient.matrixRTC.getRoomSession).mockReturnValue({
            memberships,
        } as unknown as ReturnType<MatrixClient["matrixRTC"]["getRoomSession"]>);

        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callStartedAt).toBe(1_000);

        call.participants.clear();
        call.emit(CallEvent.Participants, call.participants);
        expect(viewModel.getSnapshot().callStartedAt).toBeUndefined();
    });

    it("dates a voice channel from when it was last empty, through people who have since left", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const bob = new RoomMember(room.roomId, "@bob:server");
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[bob, new Set(["BOB"])]]),
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        // Alice started the call at 1 000 and left at 5 000, after Bob joined at 3 000.
        room.currentState.setStateEvents([
            new MatrixEvent({
                type: EventType.GroupCallMemberPrefix,
                state_key: "_@alice:server_ALICE_m.call",
                sender: "@alice:server",
                room_id: room.roomId,
                event_id: "$alice-left",
                origin_server_ts: 5_000,
                content: {},
                unsigned: { prev_content: { application: "m.call", device_id: "ALICE", created_ts: 1_000 } },
            }),
        ]);
        vi.mocked(matrixClient.matrixRTC.getRoomSession).mockReturnValue({
            memberships: [{ createdTs: () => 3_000 }],
        } as unknown as ReturnType<MatrixClient["matrixRTC"]["getRoomSession"]>);

        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callStartedAt).toBe(1_000);
    });

    it("shows who is muted or deafened in a call we have not joined, from what their devices published", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["ALICE"])]]),
            connected: false,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
            deviceJoinedAt: (): number | undefined => undefined,
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({ isMuted: false, isDeafened: false });

        const published = new MatrixEvent({
            type: VOICE_STATE_EVENT_TYPE,
            state_key: "_@alice:server_ALICE",
            sender: "@alice:server",
            room_id: room.roomId,
            event_id: "$alice-deafened",
            content: { muted: true, deafened: true },
        });
        room.currentState.setStateEvents([published]);
        room.emit(RoomStateEvent.Events, published, room.currentState, null);
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({
            isMuted: true,
            isDeafened: true,
            isScreenSharing: false,
        });

        const sharing = new MatrixEvent({
            type: VOICE_STATE_EVENT_TYPE,
            state_key: "_@alice:server_ALICE",
            sender: "@alice:server",
            room_id: room.roomId,
            event_id: "$alice-sharing",
            content: { muted: false, deafened: false, screensharing: true },
        });
        room.currentState.setStateEvents([sharing]);
        room.emit(RoomStateEvent.Events, sharing, room.currentState, null);
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({ isScreenSharing: true });

        // Leaving clears the state, so nobody is left marked LIVE.
        const left = new MatrixEvent({
            type: VOICE_STATE_EVENT_TYPE,
            state_key: "_@alice:server_ALICE",
            sender: "@alice:server",
            room_id: room.roomId,
            event_id: "$alice-left",
            content: {},
        });
        room.currentState.setStateEvents([left]);
        room.emit(RoomStateEvent.Events, left, room.currentState, null);
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({ isScreenSharing: false });
    });

    it("does not show a state a device left behind before its current visit to the call", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        // Alice shared her screen, her client crashed, and the device rejoined later on a client that does not
        // publish its state.
        const leftBehind = new MatrixEvent({
            type: VOICE_STATE_EVENT_TYPE,
            state_key: "_@alice:server_ALICE",
            sender: "@alice:server",
            room_id: room.roomId,
            event_id: "$alice-sharing",
            origin_server_ts: 1_000,
            content: { muted: true, deafened: true, screensharing: true },
        });
        room.currentState.setStateEvents([leftBehind]);
        const deviceJoinedAt = vi.fn((userId: string, deviceId: string): number | undefined =>
            userId === alice.userId && deviceId === "ALICE" ? 5_000 : undefined,
        );
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["ALICE"])]]),
            connected: false,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
            deviceJoinedAt,
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({
            isMuted: false,
            isDeafened: false,
            isScreenSharing: false,
        });

        // What the device says during this visit counts.
        const current = new MatrixEvent({
            type: VOICE_STATE_EVENT_TYPE,
            state_key: "_@alice:server_ALICE",
            sender: "@alice:server",
            room_id: room.roomId,
            event_id: "$alice-now",
            origin_server_ts: 6_000,
            content: { muted: false, deafened: false, screensharing: true },
        });
        room.currentState.setStateEvents([current]);
        room.emit(RoomStateEvent.Events, current, room.currentState, null);
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({ isScreenSharing: true });
    });

    it("marks who is in a voice channel as unconfirmed until the server sends the room", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        alice.name = "Alice";
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["ALICE"])]]),
            participantsKnown: true,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        const slidingSync = SlidingSyncManager.instance;
        vi.spyOn(slidingSync, "isActiveFor").mockReturnValue(true);
        const hasLiveData = vi.spyOn(slidingSync, "hasLiveData").mockReturnValue(false);
        let arrived: (() => void) | undefined;
        vi.spyOn(slidingSync, "onArrivalChange").mockImplementation((listener) => {
            arrived = listener;
            return () => true;
        });

        // Restored from what an earlier session saved: Alice is shown as the last one known.
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot()).toMatchObject({
            callPresencePending: true,
            callParticipants: [expect.objectContaining({ name: "Alice" })],
        });

        hasLiveData.mockReturnValue(true);
        arrived!();
        expect(viewModel.getSnapshot().callPresencePending).toBe(false);

        // A replaced connection has sent nothing yet.
        hasLiveData.mockReturnValue(false);
        arrived!();
        expect(viewModel.getSnapshot().callPresencePending).toBe(true);
    });

    it("marks a voice channel's people as unconfirmed while its call is still finding out who is in it", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        const bob = new RoomMember(room.roomId, "@bob:server");
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["ALICE"])]]),
            participantsKnown: false,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callPresencePending).toBe(true);

        // Bob's membership arrived: he is listed as the call stops loading.
        call.participants = new Map([
            [alice, new Set(["ALICE"])],
            [bob, new Set(["BOB"])],
        ]);
        call.participantsKnown = true;
        call.emit(CallEvent.ParticipantsKnown, true);
        expect(viewModel.getSnapshot()).toMatchObject({
            callPresencePending: false,
            callParticipants: [
                expect.objectContaining({ userId: alice.userId }),
                expect.objectContaining({ userId: bob.userId }),
            ],
        });
    });

    it("marks participants a moderator muted or deafened in the server, and follows changes", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        alice.name = "Alice";
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["device1"])]]),
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({
            isServerMuted: false,
            isServerDeafened: false,
        });
        expect(getServerVoiceMute).toHaveBeenCalledWith(matrixClient, room.roomId, alice.userId);

        vi.mocked(getServerVoiceMute).mockReturnValue({ muted: true, deafened: true });
        const [, onChanged] = vi.mocked(onServerVoiceMutesChanged).mock.lastCall!;
        onChanged();
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({
            isServerMuted: true,
            isServerDeafened: true,
        });
    });

    it("marks participants muted for this user only and opens one participant menu at a time", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        alice.name = "Alice";
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["device1"])]]),
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        const preferences = VoiceUserPreferences.instance;
        const get = vi.spyOn(preferences, "get");
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants?.[0].isLocallyMuted).toBe(false);

        get.mockReturnValue({ volume: 1, muted: true, soundboardMuted: false, videoDisabled: false });
        preferences.emit(VoiceUserPreferencesEvent.Changed);
        expect(viewModel.getSnapshot().callParticipants?.[0].isLocallyMuted).toBe(true);

        const first = viewModel.openCallParticipantMenu(alice.userId);
        expect(first.getSnapshot().userId).toBe(alice.userId);
        const disposeFirst = vi.spyOn(first, "dispose");
        const second = viewModel.openCallParticipantMenu(alice.userId);
        expect(disposeFirst).toHaveBeenCalledOnce();
        const disposeSecond = vi.spyOn(second, "dispose");
        viewModel.closeCallParticipantMenu();
        expect(disposeSecond).toHaveBeenCalledOnce();

        viewModel.openCallParticipantMenu(alice.userId);
        viewModel.dispose();
        expect(preferences.listenerCount(VoiceUserPreferencesEvent.Changed)).toBe(0);
    });

    it("lists the user, dimmed, from the moment they ask to join until their media connects", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const me = new RoomMember(room.roomId, matrixClient.getUserId()!);
        me.name = "Me";
        vi.spyOn(room, "getMember").mockImplementation((userId) => (userId === me.userId ? me : null));
        // A call as the store sees it, with Element Call's own state getters and nothing behind them.
        const call = Object.defineProperties(Object.create(ElementCall.prototype), {
            participants: { value: new Map(), writable: true },
            participantsKnown: { value: true },
            callType: { value: CallType.Voice },
            speakingUserIds: { value: new Set<string>() },
            soundboardUserIds: { value: new Set<string>() },
            voiceStates: { value: new Map<string, VoiceState>() },
            localLeavePending: { value: false, writable: true },
            _joinRequested: { value: false, writable: true },
            _connectionState: { value: ConnectionState.Disconnected, writable: true },
            _connectionStats: { value: emptyCallConnectionStats("disconnected"), writable: true },
        });
        // The fixture's private state, which Element Call itself updates in the app.
        const state = call as { _joinRequested: boolean; _connectionStats: unknown };
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as ElementCall);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants).toEqual([]);

        state._joinRequested = true;
        call.emit(CallEvent.JoinRequested, true);
        expect(viewModel.getSnapshot().callParticipants).toEqual([
            expect.objectContaining({ userId: me.userId, name: "Me", isConnecting: true }),
        ]);

        state._connectionStats = emptyCallConnectionStats("connected");
        call.emit(CallEvent.ConnectionStats, state._connectionStats);
        expect(viewModel.getSnapshot().callParticipants?.[0].isConnecting).toBeUndefined();

        state._joinRequested = false;
        call.emit(CallEvent.JoinRequested, false);
        expect(viewModel.getSnapshot().callParticipants).toEqual([]);
    });

    it("shows distinct call members before joining and updates every join and leave", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        alice.name = "Alice";
        const bob = new RoomMember(room.roomId, "@bob:server");
        bob.name = "Bob";
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[alice, new Set(["device1", "device2"])]]),
            connected: true,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
            screenShare: NO_SCREEN_SHARE,
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        const profileListeners = room.listeners(RoomStateEvent.Members);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants).toEqual([
            {
                userId: alice.userId,
                name: "Alice",
                avatarUrl: undefined,
                isSpeaking: false,
                isSoundboardPlaying: false,
                isMuted: false,
                isDeafened: false,
                isLocallyMuted: false,
                isServerMuted: false,
                isServerDeafened: false,
                isScreenSharing: false,
            },
        ]);
        // In the call, screen sharing follows the call itself rather than what was published.
        call.screenShare = { ...NO_SCREEN_SHARE, available: true, remoteSharerIds: [alice.userId] };
        call.emit(CallEvent.ScreenShare, call.screenShare);
        expect(viewModel.getSnapshot().callParticipants?.[0].isScreenSharing).toBe(true);
        call.screenShare = { ...NO_SCREEN_SHARE, available: true };
        call.emit(CallEvent.ScreenShare, call.screenShare);
        expect(viewModel.getSnapshot().callParticipants?.[0].isScreenSharing).toBe(false);
        call.voiceStates = new Map([[alice.userId, { userId: alice.userId, muted: true, deafened: true }]]);
        call.emit(CallEvent.VoiceStates, call.voiceStates);
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({ isMuted: true, isDeafened: true });
        call.voiceStates = new Map();
        call.emit(CallEvent.VoiceStates, call.voiceStates);
        expect(viewModel.getSnapshot().callParticipants?.[0]).toMatchObject({ isMuted: false, isDeafened: false });
        call.participants.set(bob, new Set(["device3"]));
        call.emit(CallEvent.Participants, call.participants);
        expect(viewModel.getSnapshot().callParticipants?.map((member) => member.name)).toEqual(["Alice", "Bob"]);
        call.soundboardUserIds.add(alice.userId);
        call.emit(CallEvent.SoundboardUsers);
        expect(viewModel.getSnapshot().callParticipants?.[0].isSoundboardPlaying).toBe(true);
        call.soundboardUserIds.clear();
        call.emit(CallEvent.SoundboardUsers);
        expect(viewModel.getSnapshot().callParticipants?.[0].isSoundboardPlaying).toBe(false);
        call.speakingUserIds = new Set([alice.userId, bob.userId]);
        call.emit(CallEvent.SpeakingUsers, call.speakingUserIds);
        expect(viewModel.getSnapshot().callParticipants?.map((member) => member.isSpeaking)).toEqual([true, true]);
        call.speakingUserIds = new Set([bob.userId]);
        call.emit(CallEvent.SpeakingUsers, call.speakingUserIds);
        expect(viewModel.getSnapshot().callParticipants?.map((member) => member.isSpeaking)).toEqual([false, true]);
        call.participants.delete(alice);
        call.emit(CallEvent.Participants, call.participants);
        expect(viewModel.getSnapshot().callParticipants?.map((member) => member.name)).toEqual(["Bob"]);
        bob.name = "Robert";
        room.emit(RoomStateEvent.Members, undefined as unknown as MatrixEvent, room.currentState, bob);
        expect(viewModel.getSnapshot().callParticipants?.[0].name).toBe("Robert");
        vi.spyOn(MatrixClientPeg, "safeGet").mockReturnValue(matrixClient);
        vi.spyOn(bob, "getMxcAvatarUrl").mockReturnValue("mxc://example.org/new-avatar");
        room.emit(RoomStateEvent.Members, undefined as unknown as MatrixEvent, room.currentState, bob);
        expect(viewModel.getSnapshot().callParticipants?.[0].avatarUrl).toBe(
            mediaFromMxc("mxc://example.org/new-avatar").getThumbnailOfSourceHttp(48, 48, "crop"),
        );
        vi.spyOn(room, "getMember").mockReturnValue(bob);
        const dispatch = vi.spyOn(dispatcher, "dispatch");
        viewModel.onViewCallParticipant(bob.userId);
        expect(dispatch).toHaveBeenCalledWith({ action: Action.ViewUser, member: bob });
        call.participants.clear();
        call.emit(CallEvent.Participants, call.participants);
        expect(viewModel.getSnapshot().callParticipants).toEqual([]);
        viewModel.dispose();
        expect(room.listeners(RoomStateEvent.Members)).toEqual(profileListeners);
        expect(call.listenerCount(CallEvent.Participants)).toBe(0);
        expect(call.listenerCount(CallEvent.SpeakingUsers)).toBe(0);
        expect(call.listenerCount(CallEvent.VoiceStates)).toBe(0);
        expect(call.listenerCount(CallEvent.ScreenShare)).toBe(0);
    });

    it("marks the user LIVE in their own call while they share their screen", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const me = new RoomMember(room.roomId, matrixClient.getUserId()!);
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[me, new Set(["ME"])]]),
            connected: true,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
            screenShare: NO_SCREEN_SHARE,
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants?.[0].isScreenSharing).toBe(false);

        call.screenShare = { ...NO_SCREEN_SHARE, available: true, sharing: true };
        call.emit(CallEvent.ScreenShare, call.screenShare);
        expect(viewModel.getSnapshot().callParticipants?.[0].isScreenSharing).toBe(true);
    });

    it("marks the user LIVE in their own call while another of their devices shares its screen", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const me = new RoomMember(room.roomId, matrixClient.getUserId()!);
        const call = Object.assign(new EventEmitter(), {
            participants: new Map([[me, new Set(["DESK", "PHONE"])]]),
            connected: true,
            callType: CallType.Voice,
            speakingUserIds: new Set<string>(),
            soundboardUserIds: new Set<string>(),
            voiceStates: new Map<string, VoiceState>(),
            screenShare: NO_SCREEN_SHARE,
        });
        vi.mocked(CallStore.instance.getCall).mockReturnValue(call as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

        // This device is not sharing, the phone is.
        call.screenShare = { ...NO_SCREEN_SHARE, available: true, remoteSharerIds: [me.userId] };
        call.emit(CallEvent.ScreenShare, call.screenShare);
        expect(viewModel.getSnapshot().callParticipants?.[0].isScreenSharing).toBe(true);

        call.screenShare = { ...NO_SCREEN_SHARE, available: true };
        call.emit(CallEvent.ScreenShare, call.screenShare);
        expect(viewModel.getSnapshot().callParticipants?.[0].isScreenSharing).toBe(false);
    });

    it("replaces speaking listeners when the room's call changes", () => {
        const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
        vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
            setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
        );
        vi.spyOn(room, "isCallRoom").mockReturnValue(true);
        const alice = new RoomMember(room.roomId, "@alice:server");
        const makeCall = () =>
            Object.assign(new EventEmitter(), {
                participants: new Map([[alice, new Set(["device1"])]]),
                callType: CallType.Voice,
                speakingUserIds: new Set([alice.userId]),
                voiceStates: new Map<string, VoiceState>(),
            });
        const firstCall = makeCall();
        vi.mocked(CallStore.instance.getCall).mockReturnValue(firstCall as unknown as Call);
        viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
        expect(viewModel.getSnapshot().callParticipants?.[0].isSpeaking).toBe(true);
        const secondCall = makeCall();
        vi.mocked(CallStore.instance.getCall).mockReturnValue(secondCall as unknown as Call);
        const callback = vi
            .mocked(CallStore.instance.on)
            .mock.calls.find(([event]) => event === CallStoreEvent.Call)![1];
        callback();
        expect(firstCall.listenerCount(CallEvent.SpeakingUsers)).toBe(0);
        expect(secondCall.listenerCount(CallEvent.SpeakingUsers)).toBe(1);
        secondCall.speakingUserIds.clear();
        secondCall.emit(CallEvent.SpeakingUsers, secondCall.speakingUserIds);
        expect(viewModel.getSnapshot().callParticipants?.[0].isSpeaking).toBe(false);
        viewModel.dispose();
        expect(secondCall.listenerCount(CallEvent.SpeakingUsers)).toBe(0);
    });

    describe("Initialization", () => {
        it.each([
            [false, false, "text"],
            [true, false, "voice"],
            [false, true, undefined],
        ] as const)("uses the Matrix room type for desktop channels (call: %s, DM: %s)", (isCall, isDm, kind) => {
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
                setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
            );
            vi.spyOn(room, "isCallRoom").mockReturnValue(isCall);
            vi.mocked(DMRoomMap.shared().getUserIdForRoomId).mockReturnValue(isDm ? "@bob:server" : undefined);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().channelKind).toBe(kind);
        });

        it.each([
            [false, true, true, true, true],
            [true, true, true, true, false],
            [false, false, true, true, false],
            // A call room outside a server's channel list, or without the desktop shell, still waits for the click.
            [true, true, false, true, false],
            [true, true, true, false, false],
        ] as const)(
            "opens on press only for rooms that are not calls, while the setting is on " +
                "(call: %s, setting: %s, server channel: %s, desktop shell: %s)",
            (isCall, setting, isServerChannel, desktopShell, opensOnPress) => {
                const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
                vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                    name === "feature_desktop_shell"
                        ? desktopShell
                        : name === "feature_open_on_press"
                          ? setting
                          : getValue(name, ...args),
                );
                vi.spyOn(room, "isCallRoom").mockReturnValue(isCall);
                viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel });
                expect(viewModel.getSnapshot().opensOnPress).toBe(opensOnPress);
            },
        );

        it.each([
            [true, 1],
            [false, 0],
        ])("gets a call ready when someone points at a voice channel (voice: %s)", (isCall, preparations) => {
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
                setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
            );
            vi.spyOn(room, "isCallRoom").mockReturnValue(isCall);
            vi.mocked(prepareCallSoon).mockClear();
            vi.mocked(prepareCallInBackground).mockClear();
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            // A voice channel in view gets its call token when idle, and at once when pointed at.
            expect(prepareCallInBackground).toHaveBeenCalledTimes(preparations);
            if (isCall) expect(prepareCallInBackground).toHaveBeenCalledWith(room);
            viewModel.onIntentToOpen();
            expect(prepareCallSoon).toHaveBeenCalledTimes(preparations);
            if (isCall) expect(prepareCallSoon).toHaveBeenCalledWith(room);
        });

        it("should initialize with room data", async () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            // Wait for async initialization
            await flushPromises();

            const snapshot = viewModel.getSnapshot();
            expect(snapshot.id).toBe("!room:server");
            expect(snapshot.name).toBe("Test Room");
            expect(snapshot.channelKind).toBeUndefined();
        });

        it("should load message preview when enabled", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            vi.spyOn(MessagePreviewStore.instance, "getPreviewForRoom").mockResolvedValue({
                text: "Hello world!",
            } as MessagePreview);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            // Wait for async message preview load
            await flushPromises();

            expect(viewModel.getSnapshot().messagePreview).toBe("Hello world!");
        });

        it("should not load message preview when disabled", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(false);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().messagePreview).toBeUndefined();
        });
    });

    describe("Notification state", () => {
        it("should reflect notification state", async () => {
            vi.spyOn(notificationState, "hasAnyNotificationOrActivity", "get").mockReturnValue(true);
            vi.spyOn(notificationState, "count", "get").mockReturnValue(5);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            const snapshot = viewModel.getSnapshot();
            expect(snapshot.notification.hasAnyNotificationOrActivity).toBe(true);
            expect(snapshot.notification.count).toBe(5);
        });

        it("should say whether the count is only a lower bound", async () => {
            vi.spyOn(notificationState, "count", "get").mockReturnValue(4);
            vi.spyOn(notificationState, "countIsLowerBound", "get").mockReturnValue(true);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            await flushPromises();

            expect(viewModel.getSnapshot().notification).toMatchObject({ count: 4, countIsLowerBound: true });
        });

        it("should update when notification state changes", async () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();
            expect(viewModel.getSnapshot().notification.count).toBe(0);

            vi.spyOn(notificationState, "count", "get").mockReturnValue(3);
            notificationState.emit(NotificationStateEvents.Update);

            await flushPromises();
            expect(viewModel.getSnapshot().notification.count).toBe(3);
        });

        it("should show bold text when has notifications", async () => {
            vi.spyOn(notificationState, "hasAnyNotificationOrActivity", "get").mockReturnValue(true);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().isBold).toBe(true);
        });

        it("should show mention badge", async () => {
            vi.spyOn(notificationState, "isMention", "get").mockReturnValue(true);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().notification.isMention).toBe(true);
        });

        it("should show invitation state", async () => {
            vi.spyOn(notificationState, "invited", "get").mockReturnValue(true);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().notification.invited).toBe(true);
        });
    });

    describe("Message preview", () => {
        it("should update message preview when store emits update", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            vi.spyOn(MessagePreviewStore.instance, "getPreviewForRoom").mockResolvedValue({
                text: "Initial message",
            } as MessagePreview);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();
            expect(viewModel.getSnapshot().messagePreview).toBe("Initial message");

            // Update preview
            vi.spyOn(MessagePreviewStore.instance, "getPreviewForRoom").mockResolvedValue({
                text: "Updated message",
            } as MessagePreview);

            MessagePreviewStore.instance.emit(MessagePreviewStore.getPreviewChangedEventName(room));

            await flushPromises();
            expect(viewModel.getSnapshot().messagePreview).toBe("Updated message");
        });

        it("should show/hide preview when setting changes", async () => {
            let showPreview = false;
            let watchCallback: any;

            vi.spyOn(SettingsStore, "getValue").mockImplementation(() => showPreview);
            vi.spyOn(SettingsStore, "watchSetting").mockImplementation((setting, _room, callback) => {
                if (setting === "RoomList.showMessagePreview") watchCallback = callback;
                return "watcher-id";
            });
            vi.spyOn(MessagePreviewStore.instance, "getPreviewForRoom").mockResolvedValue({
                text: "Test message",
            } as MessagePreview);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();
            expect(viewModel.getSnapshot().messagePreview).toBeUndefined();

            // Enable previews
            showPreview = true;
            watchCallback(null, "device", true);

            await flushPromises();
            expect(viewModel.getSnapshot().messagePreview).toBe("Test message");
        });
    });

    describe("Room tags", () => {
        it("should reflect favorite tag", async () => {
            room.tags = { [DefaultTagID.Favourite]: { order: 0 } };

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().isFavourite).toBe(true);
        });

        it("should reflect low priority tag", async () => {
            room.tags = { [DefaultTagID.LowPriority]: { order: 0 } };

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().isLowPriority).toBe(true);
        });

        it("should update when room tags change", async () => {
            room.tags = {};
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();
            expect(viewModel.getSnapshot().isFavourite).toBe(false);

            room.tags = { [DefaultTagID.Favourite]: { order: 0 } };
            const tagEvent = {
                getContent: () => ({ tags: { [DefaultTagID.Favourite]: { order: 0 } } }),
            } as MatrixEvent;
            room.emit(RoomEvent.Tags, tagEvent, room);

            await flushPromises();
            expect(viewModel.getSnapshot().isFavourite).toBe(true);
        });
    });

    describe("Call state", () => {
        it("should show voice call indicator", async () => {
            const mockCall = {
                callType: CallType.Voice,
                participants: new Map([[matrixClient.getUserId()!, {}]]),
                off: vi.fn(),
                on: vi.fn(),
            } as unknown as Call;

            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().notification.callType).toBe("voice");
        });

        it("should show video call indicator", async () => {
            const mockCall = {
                callType: CallType.Video,
                participants: new Map([[matrixClient.getUserId()!, {}]]),
                off: vi.fn(),
                on: vi.fn(),
            } as unknown as Call;

            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().notification.callType).toBe("video");
        });

        it("should not show call indicator when no participants", async () => {
            const mockCall = {
                callType: CallType.Voice,
                participants: new Map(),
                off: vi.fn(),
                on: vi.fn(),
            } as unknown as Call;

            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().notification.callType).toBeUndefined();
        });

        it("should listen to call participant changes", () => {
            const mockCall = {
                callType: CallType.Voice,
                participants: new Map(),
                off: vi.fn(),
                on: vi.fn(),
            };
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall as unknown as Call);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().notification.callType).toBeUndefined();

            // Get the callback registered for call state changes
            const mockCalls = (CallStore.instance.on as Mock).mock.calls;
            const callStateCallback = mockCalls[mockCalls.length - 1][1];
            callStateCallback();

            // Simulate participant joining
            mockCall.participants.set(matrixClient.getUserId()! as unknown as RoomMember, new Set());

            // Get the callback registered for participant changes
            const participantsChangeCallback = mockCall.on.mock.calls[0][1];
            participantsChangeCallback();

            expect(viewModel.getSnapshot().notification.callType).toBe("voice");
        });

        it("should not update the item when there is already an active call and participants join", () => {
            const mockCall = {
                callType: CallType.Voice,
                participants: new Map([[matrixClient.getUserId()! as unknown as RoomMember, new Set<string>()]]),
                off: vi.fn(),
                on: vi.fn(),
            };
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall as unknown as Call);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            // Trigger onCallStateChanged so the call is tracked and the participant listener is registered
            const mockCalls = (CallStore.instance.on as Mock).mock.calls;
            const callStateCallback = mockCalls[mockCalls.length - 1][1];
            callStateCallback();

            expect(viewModel.getSnapshot().notification.callType).toBe("voice");

            // Record the snapshot version before the participant event fires
            const snapshotBefore = viewModel.getSnapshot();

            // Simulate another participant joining while the call is already active
            mockCall.participants.set("@other:server" as unknown as RoomMember, new Set<string>());
            const participantsChangeCallback = mockCall.on.mock.calls[0][1];
            participantsChangeCallback(mockCall.participants);

            // Snapshot should not have changed
            expect(viewModel.getSnapshot()).toBe(snapshotBefore);
        });

        it("should react to participant changes when a call already exists at instantiation time", () => {
            const mockCall = {
                callType: CallType.Voice,
                participants: new Map([]),
                off: vi.fn(),
                on: vi.fn(),
            };
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall as unknown as Call);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().notification.callType).toBeUndefined();

            // Simulate participant joining
            mockCall.participants.set(matrixClient.getUserId()! as unknown as RoomMember, new Set());

            // Get the callback registered for participant changes
            const participantsChangeCallback = mockCall.on.mock.calls[0][1];
            participantsChangeCallback();

            expect(viewModel.getSnapshot().notification.callType).toBe("voice");
        });

        it("should unsubscribe from old call participants when the call changes", () => {
            const firstCall = {
                callType: CallType.Voice,
                participants: new Map([[matrixClient.getUserId()! as unknown as RoomMember, new Set<string>()]]),
                off: vi.fn(),
                on: vi.fn(),
            };
            const secondCall = {
                callType: CallType.Video,
                participants: new Map([[matrixClient.getUserId()! as unknown as RoomMember, new Set<string>()]]),
                off: vi.fn(),
                on: vi.fn(),
            };

            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(firstCall as unknown as Call);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            // Trigger onCallStateChanged to register the first call
            const mockCalls = (CallStore.instance.on as Mock).mock.calls;
            const callStateCallback = mockCalls[mockCalls.length - 1][1];
            callStateCallback();

            const participantsCallback = firstCall.on.mock.calls[0][1];
            expect(firstCall.on).toHaveBeenCalledWith("participants", participantsCallback);

            // Now switch to a different call
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(secondCall as unknown as Call);
            callStateCallback();

            // The old call's listener must have been removed
            expect(firstCall.off).toHaveBeenCalledWith("participants", participantsCallback);
            // The new call must have a listener registered
            expect(secondCall.on).toHaveBeenCalledWith("participants", expect.any(Function));
        });

        it("should listen to call type changes", async () => {
            // Start with a voice call
            let callType = CallType.Voice;
            const mockCall = new (class extends EventEmitter {
                get callType() {
                    return callType;
                }
                participants = new Map([[matrixClient.getUserId()!, {}]]);
            })() as unknown as Call;
            vi.spyOn(CallStore.instance, "getCall").mockReturnValue(mockCall);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            await flushPromises();

            expect(viewModel.getSnapshot().notification.callType).toBe("voice");

            // Now turn it into a video call
            callType = CallType.Video;
            mockCall.emit(CallEvent.CallTypeChanged, callType);
            expect(viewModel.getSnapshot().notification.callType).toBe("video");
        });
    });

    describe("Room name updates", () => {
        it("should update when room name changes", async () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();
            expect(viewModel.getSnapshot().name).toBe("Test Room");

            room.name = "Updated Room";
            room.emit(RoomEvent.Name, room);

            await flushPromises();
            expect(viewModel.getSnapshot().name).toBe("Updated Room");
        });
    });

    describe("DM detection", () => {
        it("should detect DM rooms", async () => {
            const dmRoomMap = DMRoomMap.shared();
            vi.spyOn(dmRoomMap, "getUserIdForRoomId").mockReturnValue("@user:server");

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().isDm).toBe(true);
            // DM rooms should not show copy room link option
            expect(viewModel.getSnapshot().canCopyRoomLink).toBe(false);
        });

        it("becomes a DM row once the server confirms a new room is a DM", async () => {
            const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
            vi.mocked(SettingsStore.getValue).mockImplementation((setting, ...args) =>
                setting === "feature_desktop_shell" ? true : getValue(setting, ...args),
            );
            const dmRoomMap = DMRoomMap.shared();
            vi.spyOn(dmRoomMap, "getUserIdForRoomId").mockReturnValue(undefined);
            viewModel = new RoomListItemViewModel({ room, client: matrixClient });
            // Until then it reads as a group conversation, with a member count.
            expect(viewModel.getSnapshot()).toMatchObject({ isDm: false, memberCount: 0 });

            vi.spyOn(dmRoomMap, "getUserIdForRoomId").mockReturnValue("@friend:server");
            matrixClient.emit(
                ClientEvent.AccountData,
                new MatrixEvent({ type: EventType.Direct, content: { "@friend:server": [room.roomId] } }),
            );

            expect(viewModel.getSnapshot()).toMatchObject({ isDm: true, memberCount: undefined });
        });

        it("should detect non-DM rooms", async () => {
            const dmRoomMap = DMRoomMap.shared();
            vi.spyOn(dmRoomMap, "getUserIdForRoomId").mockReturnValue(undefined);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            await flushPromises();

            expect(viewModel.getSnapshot().isDm).toBe(false);
            expect(viewModel.getSnapshot().canCopyRoomLink).toBe(true);
        });
    });

    describe("Actions", () => {
        let joinVoiceChannel: Mock;
        beforeEach(async () => {
            // The real store would also answer the room views these tests dispatch, without a logged-in client.
            const { SDKContextClass } = await import("../../contexts/SDKContextClass");
            joinVoiceChannel = vi.fn().mockReturnValue(false);
            vi.spyOn(SDKContextClass.instance, "roomViewStore", "get").mockReturnValue({
                joinVoiceChannel,
            } as unknown as RoomViewStore);
        });

        it("joins a voice channel the store takes on, without opening it", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            joinVoiceChannel.mockReturnValue(true);
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            viewModel.onOpenRoom();

            expect(joinVoiceChannel).toHaveBeenCalledWith(room);
            expect(dispatchSpy).not.toHaveBeenCalled();
        });

        it("should dispatch view room action on openRoom at once", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            viewModel.onOpenRoom();

            expect(dispatchSpy).toHaveBeenCalledWith(
                {
                    action: Action.ViewRoom,
                    room_id: "!room:server",
                    metricsTrigger: "RoomList",
                },
                true,
            );
        });

        it("should dispatch view room action on openRoom after one dispatched earlier that still waits", async () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            // As when the keyboard has asked for another room, which this one must replace.
            dispatcher.dispatch({ action: Action.ViewRoom, room_id: "!other:server" });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            viewModel.onOpenRoom();

            expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ room_id: "!room:server" }), false);
            dispatchSpy.mockRestore();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });

        it("should dispatch view room action on openRoom at once while only the click's user activity waits", async () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            dispatcher.dispatch({ action: Action.UserActivity });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            viewModel.onOpenRoom();

            expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ room_id: "!room:server" }), true);
            dispatchSpy.mockRestore();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });

        it("should dispatch view room action on openRoom after anything else dispatched earlier that still waits", async () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            // As when a room above or below was asked for with the keyboard, or a draft is still to be cleared.
            dispatcher.dispatch({ action: Action.UserActivity });
            dispatcher.dispatch({ action: Action.ViewRoomDelta, delta: 1, unread: false });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            viewModel.onOpenRoom();

            expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ room_id: "!room:server" }), false);
            dispatchSpy.mockRestore();
            await new Promise((resolve) => setTimeout(resolve, 10));
        });

        it("should dispatch view room action on openRoom after a dispatch under way", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            vi.spyOn(dispatcher, "isDispatching").mockReturnValue(true);
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            viewModel.onOpenRoom();

            expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewRoom }), false);
        });

        it("should return room object", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            expect(viewModel.getSnapshot().room).toBe(room);
        });

        it("should dispatch view_invite action when onInvite is called", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch");

            viewModel.onInvite();

            expect(dispatchSpy).toHaveBeenCalledWith({
                action: "view_invite",
                roomId: "!room:server",
            });
        });

        it("should dispatch copy_room action when onCopyRoomLink is called", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch");

            viewModel.onCopyRoomLink();

            expect(dispatchSpy).toHaveBeenCalledWith({
                action: "copy_room",
                room_id: "!room:server",
            });
        });

        it("should dispatch leave_room action when onLeaveRoom is called for normal room", () => {
            room.tags = {};
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch");

            viewModel.onLeaveRoom();

            expect(dispatchSpy).toHaveBeenCalledWith({
                action: "leave_room",
                room_id: "!room:server",
            });
        });

        it("should dispatch forget_room action when onLeaveRoom is called for archived room", () => {
            room.tags = { [DefaultTagID.Archived]: { order: 0 } };

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch");

            viewModel.onLeaveRoom();

            expect(dispatchSpy).toHaveBeenCalledWith({
                action: "forget_room",
                room_id: "!room:server",
            });
        });

        it("should call createSection on RoomListStoreV3 with the room preselected when onCreateSection is called", async () => {
            const createSectionSpy = vi
                .spyOn(RoomListStoreV3.instance, "createSection")
                .mockResolvedValue("element.io.section.work");
            const tagRoomSpy = vi.spyOn(tagRoomModule, "tagRoom").mockImplementation(() => {});

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            await viewModel.onCreateSection();

            expect(createSectionSpy).toHaveBeenCalledWith(room.roomId);
            // The dialog tags the preselected room itself, tagging it again here would toggle it back off.
            expect(tagRoomSpy).not.toHaveBeenCalled();
        });

        it("should call tagRoom when onToggleSection is called", () => {
            const tagRoomSpy = vi.spyOn(tagRoomModule, "tagRoom").mockImplementation(() => {});
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            viewModel.onToggleSection(DefaultTagID.Favourite);

            expect(tagRoomSpy).toHaveBeenCalledWith(room, DefaultTagID.Favourite, true);
        });
    });

    describe("Sections", () => {
        const customTag = "element.io.section.custom1";

        beforeEach(() => {
            vi.spyOn(RoomListStoreV3.instance, "orderedSectionTags", "get").mockReturnValue([
                DefaultTagID.Favourite,
                customTag,
                CHATS_TAG,
                DefaultTagID.LowPriority,
            ]);
        });

        it("should include sections from orderedSectionTags excluding CHATS_TAG, favourite, and low priority", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            const sections = viewModel.getSnapshot().sections;
            expect(sections.map((s) => s.tag)).toEqual([customTag]);
        });

        it("should mark the room current section as selected", () => {
            room.tags = { [customTag]: { order: 0 } };

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            const sections = viewModel.getSnapshot().sections;
            expect(sections.find((s) => s.tag === customTag)?.isSelected).toBe(true);
        });

        it("should use custom section name from CustomSectionData", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => {
                if (setting === "RoomList.CustomSectionData")
                    return { [customTag]: { name: "My Custom Section", tag: customTag } };
                return false;
            });
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            const section = viewModel.getSnapshot().sections.find((s) => s.tag === customTag);
            expect(section?.name).toBe("My Custom Section");
        });

        it("should update sections when OrderedCustomSections setting changes", () => {
            let watchCallback: CallbackFn<"RoomList.OrderedCustomSections"> = () => {};
            vi.spyOn(SettingsStore, "watchSetting").mockImplementation((setting, _room, callback) => {
                if (setting === "RoomList.OrderedCustomSections") watchCallback = callback;
                return "watcher-id";
            });

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().sections).toHaveLength(1);

            // Simulate reordering: custom section removed
            vi.spyOn(RoomListStoreV3.instance, "orderedSectionTags", "get").mockReturnValue([
                DefaultTagID.Favourite,
                CHATS_TAG,
                DefaultTagID.LowPriority,
            ]);
            watchCallback("RoomList.OrderedCustomSections", null, null as any, null, null);

            expect(viewModel.getSnapshot().sections.map((s) => s.tag)).toEqual([]);
        });

        it("should set areSectionsEnabled to true when RoomList.showSections is enabled", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => {
                if (setting === "RoomList.showSections") return true;
                return false;
            });

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().areSectionsEnabled).toBe(true);
        });

        it("should update areSectionsEnabled when RoomList.showSections setting changes", () => {
            let watchCallback: CallbackFn<"RoomList.showSections"> = () => {};
            vi.spyOn(SettingsStore, "watchSetting").mockImplementation((setting, _room, callback) => {
                if (setting === "RoomList.showSections") watchCallback = callback;
                return "watcher-id";
            });

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().areSectionsEnabled).toBe(false);

            // Enable sections
            vi.spyOn(SettingsStore, "getValue").mockImplementation((setting) => {
                if (setting === "RoomList.showSections") return true;
                return false;
            });
            watchCallback("RoomList.showSections", null, null as any, null, null);

            expect(viewModel.getSnapshot().areSectionsEnabled).toBe(true);
        });

        it.each([
            { membership: KnownMembership.Join, expected: true },
            { membership: KnownMembership.Invite, expected: false },
        ])("should set canChangeSection to $expected when membership is $membership", ({ membership, expected }) => {
            vi.spyOn(room, "getMyMembership").mockReturnValue(membership);

            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });
            expect(viewModel.getSnapshot().canChangeSection).toBe(expected);
        });
    });

    describe("Cleanup", () => {
        it("should unsubscribe from all events on dispose", () => {
            viewModel = new RoomListItemViewModel({ room, client: matrixClient, isServerChannel: true });

            const offSpy = vi.spyOn(notificationState, "off");

            viewModel.dispose();

            expect(offSpy).toHaveBeenCalled();
        });
    });
});
