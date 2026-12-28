/*
Copyright 2024 New Vector Ltd.
Copyright 2021 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import {
    vi,
    describe,
    it,
    expect,
    beforeAll,
    beforeEach,
    afterEach,
    onTestFinished,
    type Mock,
    type MockInstance,
} from "vitest";
import { type EventEmitter } from "node:events";
import { createElement } from "react";
import { fireEvent, render, screen } from "test-utils-rtl";
import {
    EventType,
    RoomMember,
    RoomStateEvent,
    ClientEvent,
    type MatrixEvent,
    type Room,
    RoomEvent,
    JoinRule,
    type RoomState,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import * as testUtils from "test-utils";
import { mkEvent, setupAsyncStoreWithClient, stubClient, TestSDKContext } from "test-utils";

import SpaceStore from "./SpaceStore";
import {
    MetaSpace,
    UPDATE_HOME_BEHAVIOUR,
    UPDATE_INVITED_SPACES,
    UPDATE_SELECTED_SPACE,
    UPDATE_TOP_LEVEL_SPACES,
} from ".";
import DMRoomMap from "../../../src/utils/DMRoomMap";
import defaultDispatcher from "../../../src/dispatcher/dispatcher";
import SettingsStore from "../../../src/settings/SettingsStore";
import { UnjoinedChannelsStore, UnjoinedChannelsStoreEvent } from "./UnjoinedChannelsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import { Action } from "../../dispatcher/actions";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import RoomListStoreV3 from "../room-list-v3/RoomListStoreV3";
import { DefaultTagID } from "../room-list-v3/skip-list/tag";
import { RoomNotificationStateStore } from "../notifications/RoomNotificationStateStore";
import { type SummarizedNotificationState } from "../notifications/SummarizedNotificationState";
import { NotificationLevel } from "../notifications/NotificationLevel";
import { storeRoomAliasInCache } from "../../RoomAliasCache.ts";
import { currentRoomEntryVisit, notifyRoomEntryReady } from "../../performance/RoomEntryReady";
import { UPDATE_EVENT } from "../AsyncStore";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import LeaveSpaceDialog from "../../components/views/dialogs/LeaveSpaceDialog";
import { SpaceChildRepair } from "./SpaceChildRepair";

vi.useFakeTimers();

const testUserId = "@test:user";

const fav1 = "!fav1:server";
const fav2 = "!fav2:server";
const fav3 = "!fav3:server";
const dm1 = "!dm1:server";
const dm1Partner = new RoomMember(dm1, "@dm1Partner:server");
dm1Partner.membership = KnownMembership.Join;
const dm2 = "!dm2:server";
const dm2Partner = new RoomMember(dm2, "@dm2Partner:server");
dm2Partner.membership = KnownMembership.Join;
const dm3 = "!dm3:server";
const dm3Partner = new RoomMember(dm3, "@dm3Partner:server");
dm3Partner.membership = KnownMembership.Join;
const orphan1 = "!orphan1:server";
const orphan2 = "!orphan2:server";
const invite1 = "!invite1:server";
const invite2 = "!invite2:server";
const room1 = "!room1:server";
const room2 = "!room2:server";
const room3 = "!room3:server";
const room4 = "!room4:server";
const videoRoomPrivate = "!videoRoomPrivate:server";
const videoRoomPublic = "!videoRoomPublic:server";
const space1 = "!space1:server";
const space2 = "!space2:server";
const space3 = "!space3:server";
const space4 = "!space4:server";

const getUserIdForRoomId = vi.fn((roomId: string) => {
    return {
        [dm1]: dm1Partner.userId,
        [dm2]: dm2Partner.userId,
        [dm3]: dm3Partner.userId,
    }[roomId];
});
const getDMRoomsForUserId = vi.fn((userId) => {
    switch (userId) {
        case dm1Partner.userId:
            return [dm1];
        case dm2Partner.userId:
            return [dm2];
        case dm3Partner.userId:
            return [dm3];
        default:
            return [];
    }
});
// @ts-ignore
DMRoomMap.sharedInstance = { getUserIdForRoomId, getDMRoomsForUserId };

describe("SpaceStore", () => {
    stubClient();
    const client = MatrixClientPeg.safeGet();
    const sdkContext = new TestSDKContext();
    sdkContext._client = client;
    const store = sdkContext.spaceStore;

    const spyDispatcher = vi.spyOn(defaultDispatcher, "dispatch");

    let rooms: Room[] = [];
    const mkRoom = (roomId: string) => testUtils.mkRoom(client, roomId, rooms);
    const mkSpace = (spaceId: string, children: string[] = []) => testUtils.mkSpace(client, spaceId, rooms, children);
    const viewRoom = (roomId: string) => defaultDispatcher.dispatch({ action: Action.ViewRoom, room_id: roomId }, true);

    const run = async () => {
        vi.mocked(client).getRoom.mockImplementation((roomId) => rooms.find((room) => room.roomId === roomId) || null);
        vi.mocked(client).getRoomUpgradeHistory.mockImplementation((roomId) => {
            const room = rooms.find((room) => room.roomId === roomId);
            return room ? [room] : [];
        });
        await testUtils.setupAsyncStoreWithClient(store, client);
        vi.runOnlyPendingTimers();
    };

    const setShowAllRooms = async (value: boolean) => {
        if (store.allRoomsInHome === value) return;
        const emitProm = testUtils.emitPromise(store, UPDATE_HOME_BEHAVIOUR);
        await SettingsStore.setValue("Spaces.allRoomsInHome", null, SettingLevel.DEVICE, value);
        vi.runOnlyPendingTimers(); // run async dispatch
        await emitProm;
    };

    beforeEach(async () => {
        vi.runOnlyPendingTimers(); // run async dispatch
        vi.mocked(client).getVisibleRooms.mockReturnValue((rooms = []));

        await SettingsStore.setValue("Spaces.enabledMetaSpaces", null, SettingLevel.DEVICE, {
            [MetaSpace.Home]: true,
            [MetaSpace.Orphans]: true,
        });

        spyDispatcher.mockClear();
    });

    afterEach(async () => {
        await testUtils.resetAsyncStoreWithClient(store);
    });

    describe("restoring Space links that creating a channel left out", () => {
        it("checks every room once ready, and each room whose parent or link changes", async () => {
            const checkAll = vi.spyOn(SpaceChildRepair.prototype, "checkAll");
            const check = vi.spyOn(SpaceChildRepair.prototype, "check");
            mkSpace(space1);
            const channel = mkRoom(room1);
            await run();
            expect(checkAll).toHaveBeenCalled();

            check.mockClear();
            const parent = mkEvent({
                event: true,
                type: EventType.SpaceParent,
                room: room1,
                user: testUserId,
                skey: space1,
                content: { via: ["server"], canonical: true },
            });
            client.emit(RoomStateEvent.Events, parent, channel.currentState, null);
            expect(check).toHaveBeenCalledWith(channel);

            check.mockClear();
            const child = mkEvent({
                event: true,
                type: EventType.SpaceChild,
                room: space1,
                user: testUserId,
                skey: room1,
                content: {},
            });
            client.emit(RoomStateEvent.Events, child, client.getRoom(space1)!.currentState, null);
            expect(check).toHaveBeenCalledWith(channel);

            checkAll.mockRestore();
            check.mockRestore();
        });

        it("finishes getting ready when checking the rooms fails", async () => {
            const checkAll = vi.spyOn(SpaceChildRepair.prototype, "checkAll").mockImplementation(() => {
                throw new Error("checking failed");
            });
            window.localStorage.setItem("mx_active_space", space1);
            mkSpace(space1);
            await run();
            expect(checkAll).toHaveBeenCalled();
            // The last open Space is restored after the check, so the store got through all of it.
            expect(store.activeSpace).toBe(space1);
            checkAll.mockRestore();
        });
    });

    describe("static hierarchy resolution tests", () => {
        it("handles no spaces", async () => {
            await run();

            expect(store.spacePanelSpaces).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([]);
        });

        it("handles 3 joined top level spaces", async () => {
            mkSpace("!space1:server");
            mkSpace("!space2:server");
            mkSpace("!space3:server");
            await run();

            expect(store.spacePanelSpaces.sort()).toStrictEqual(client.getVisibleRooms().sort());
            expect(store.invitedSpaces).toStrictEqual([]);
        });

        it("handles a basic hierarchy", async () => {
            mkSpace("!space1:server");
            mkSpace("!space2:server");
            mkSpace("!company:server", [
                mkSpace("!company_dept1:server", [mkSpace("!company_dept1_group1:server").roomId]).roomId,
                mkSpace("!company_dept2:server").roomId,
            ]);
            await run();

            expect(store.spacePanelSpaces.map((r) => r.roomId).sort()).toStrictEqual(
                ["!space1:server", "!space2:server", "!company:server"].sort(),
            );
            expect(store.invitedSpaces).toStrictEqual([]);

            expect(store.getChildRooms("!space1:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!space1:server")).toStrictEqual([]);
            expect(store.getChildRooms("!space2:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!space2:server")).toStrictEqual([]);
            expect(store.getChildRooms("!company:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company:server")).toStrictEqual([
                client.getRoom("!company_dept1:server"),
                client.getRoom("!company_dept2:server"),
            ]);
            expect(store.getChildRooms("!company_dept1:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company_dept1:server")).toStrictEqual([
                client.getRoom("!company_dept1_group1:server"),
            ]);
            expect(store.getChildRooms("!company_dept1_group1:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company_dept1_group1:server")).toStrictEqual([]);
            expect(store.getChildRooms("!company_dept2:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company_dept2:server")).toStrictEqual([]);
        });

        it("handles a sub-space existing in multiple places in the space tree", async () => {
            const subspace = mkSpace("!subspace:server");
            mkSpace("!space1:server");
            mkSpace("!space2:server");
            mkSpace("!company:server", [
                mkSpace("!company_dept1:server", [mkSpace("!company_dept1_group1:server", [subspace.roomId]).roomId])
                    .roomId,
                mkSpace("!company_dept2:server", [subspace.roomId]).roomId,
                subspace.roomId,
            ]);
            await run();

            expect(store.spacePanelSpaces.map((r) => r.roomId).sort()).toStrictEqual(
                ["!space1:server", "!space2:server", "!company:server"].sort(),
            );
            expect(store.invitedSpaces).toStrictEqual([]);

            expect(store.getChildRooms("!space1:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!space1:server")).toStrictEqual([]);
            expect(store.getChildRooms("!space2:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!space2:server")).toStrictEqual([]);
            expect(store.getChildRooms("!company:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company:server")).toStrictEqual([
                client.getRoom("!company_dept1:server"),
                client.getRoom("!company_dept2:server"),
                subspace,
            ]);
            expect(store.getChildRooms("!company_dept1:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company_dept1:server")).toStrictEqual([
                client.getRoom("!company_dept1_group1:server"),
            ]);
            expect(store.getChildRooms("!company_dept1_group1:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company_dept1_group1:server")).toStrictEqual([subspace]);
            expect(store.getChildRooms("!company_dept2:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!company_dept2:server")).toStrictEqual([subspace]);
        });

        it("handles full cycles", async () => {
            mkSpace("!a:server", [mkSpace("!b:server", [mkSpace("!c:server", ["!a:server"]).roomId]).roomId]);
            await run();

            expect(store.spacePanelSpaces.map((r) => r.roomId)).toStrictEqual(["!a:server"]);
            expect(store.invitedSpaces).toStrictEqual([]);

            expect(store.getChildRooms("!a:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!a:server")).toStrictEqual([client.getRoom("!b:server")]);
            expect(store.getChildRooms("!b:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!b:server")).toStrictEqual([client.getRoom("!c:server")]);
            expect(store.getChildRooms("!c:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!c:server")).toStrictEqual([client.getRoom("!a:server")]);
        });

        it("handles partial cycles", async () => {
            mkSpace("!b:server", [mkSpace("!a:server", [mkSpace("!c:server", ["!a:server"]).roomId]).roomId]);
            await run();

            expect(store.spacePanelSpaces.map((r) => r.roomId)).toStrictEqual(["!b:server"]);
            expect(store.invitedSpaces).toStrictEqual([]);

            expect(store.getChildRooms("!b:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!b:server")).toStrictEqual([client.getRoom("!a:server")]);
            expect(store.getChildRooms("!a:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!a:server")).toStrictEqual([client.getRoom("!c:server")]);
            expect(store.getChildRooms("!c:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!c:server")).toStrictEqual([client.getRoom("!a:server")]);
        });

        it("handles partial cycles with additional spaces coming off them", async () => {
            // TODO this test should be failing right now
            mkSpace("!a:server", [
                mkSpace("!b:server", [mkSpace("!c:server", ["!a:server", mkSpace("!d:server").roomId]).roomId]).roomId,
            ]);
            await run();

            expect(store.spacePanelSpaces.map((r) => r.roomId)).toStrictEqual(["!a:server"]);
            expect(store.invitedSpaces).toStrictEqual([]);

            expect(store.getChildRooms("!a:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!a:server")).toStrictEqual([client.getRoom("!b:server")]);
            expect(store.getChildRooms("!b:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!b:server")).toStrictEqual([client.getRoom("!c:server")]);
            expect(store.getChildRooms("!c:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!c:server")).toStrictEqual([
                client.getRoom("!a:server"),
                client.getRoom("!d:server"),
            ]);
            expect(store.getChildRooms("!d:server")).toStrictEqual([]);
            expect(store.getChildSpaces("!d:server")).toStrictEqual([]);
        });

        it("invite to a subspace is only shown at the top level", async () => {
            mkSpace(invite1).getMyMembership.mockReturnValue(KnownMembership.Invite);
            mkSpace(space1, [invite1]);
            await run();

            expect(store.spacePanelSpaces).toStrictEqual([client.getRoom(space1)]);
            expect(store.getChildSpaces(space1)).toStrictEqual([]);
            expect(store.getChildRooms(space1)).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([client.getRoom(invite1)]);
        });

        describe("test fixture 1", () => {
            beforeEach(async () => {
                [
                    fav1,
                    fav2,
                    fav3,
                    dm1,
                    dm2,
                    dm3,
                    orphan1,
                    orphan2,
                    invite1,
                    invite2,
                    room1,
                    room2,
                    room3,
                    room4,
                    videoRoomPrivate,
                    videoRoomPublic,
                ].forEach(mkRoom);
                mkSpace(space1, [fav1, room1]);
                mkSpace(space2, [fav1, fav2, fav3, room1]);
                mkSpace(space3, [invite2]);
                mkSpace(space4, [room4, fav2, space2, space3]);

                vi.mocked(client).getRoom.mockImplementation(
                    (roomId) => rooms.find((room) => room.roomId === roomId) || null,
                );

                [fav1, fav2, fav3].forEach((roomId) => {
                    client.getRoom(roomId)!.tags = {
                        "m.favourite": {
                            order: 0.5,
                        },
                    };
                });

                [invite1, invite2].forEach((roomId) => {
                    vi.mocked(client.getRoom(roomId)!).getMyMembership.mockReturnValue(KnownMembership.Invite);
                });

                // have dmPartner1 be in space1 with you
                const mySpace1Member = new RoomMember(space1, testUserId);
                mySpace1Member.membership = KnownMembership.Join;
                vi.mocked(rooms.find((r) => r.roomId === space1)!.getMembers).mockReturnValue([
                    mySpace1Member,
                    dm1Partner,
                ]);
                // have dmPartner2 be in space2 with you
                const mySpace2Member = new RoomMember(space2, testUserId);
                mySpace2Member.membership = KnownMembership.Join;
                vi.mocked(rooms.find((r) => r.roomId === space2)!.getMembers).mockReturnValue([
                    mySpace2Member,
                    dm2Partner,
                ]);
                // dmPartner3 is not in any common spaces with you

                // room 2 claims to be a child of space2 and is so via a valid m.space.parent
                const cliRoom2 = client.getRoom(room2);
                const room2MockStateEvents = testUtils.mockStateEventImplementation([
                    mkEvent({
                        event: true,
                        type: EventType.SpaceParent,
                        room: room2,
                        user: client.getUserId()!,
                        skey: space2,
                        content: { via: [], canonical: true },
                        ts: Date.now(),
                    }) as MatrixEvent,
                ]);
                vi.mocked(cliRoom2!.currentState).getStateEvents.mockImplementation(room2MockStateEvents);
                const cliSpace2 = client.getRoom(space2);
                vi.mocked(cliSpace2!.currentState).maySendStateEvent.mockImplementation(
                    (evType: string, userId: string) => {
                        if (evType === EventType.SpaceChild) {
                            return userId === client.getUserId();
                        }
                        return true;
                    },
                );

                // room 3 claims to be a child of space3 but is not due to invalid m.space.parent (permissions)
                const cliRoom3 = client.getRoom(room3);
                vi.mocked(cliRoom3!.currentState).getStateEvents.mockImplementation(
                    testUtils.mockStateEventImplementation([
                        mkEvent({
                            event: true,
                            type: EventType.SpaceParent,
                            room: room3,
                            user: client.getUserId()!,
                            skey: space3,
                            content: { via: [], canonical: true },
                            ts: Date.now(),
                        }),
                    ]),
                );
                const cliSpace3 = client.getRoom(space3);
                vi.mocked(cliSpace3!.currentState).maySendStateEvent.mockImplementation(
                    (evType: string, userId: string) => {
                        if (evType === EventType.SpaceChild) {
                            return false;
                        }
                        return true;
                    },
                );

                [videoRoomPrivate, videoRoomPublic].forEach((roomId) => {
                    const videoRoom = client.getRoom(roomId);
                    vi.mocked(videoRoom!.isCallRoom).mockReturnValue(true);
                });
                const videoRoomPublicRoom = client.getRoom(videoRoomPublic);
                vi.mocked(videoRoomPublicRoom!.getJoinRule).mockReturnValue(JoinRule.Public);
                await run();
            });

            describe("isRoomInSpace()", () => {
                it("home space contains orphaned rooms", () => {
                    expect(store.isRoomInSpace(MetaSpace.Home, orphan1)).toBeTruthy();
                    expect(store.isRoomInSpace(MetaSpace.Home, orphan2)).toBeTruthy();
                });

                it("home space does not contain all favourites", () => {
                    expect(store.isRoomInSpace(MetaSpace.Home, fav1)).toBeFalsy();
                    expect(store.isRoomInSpace(MetaSpace.Home, fav2)).toBeFalsy();
                    expect(store.isRoomInSpace(MetaSpace.Home, fav3)).toBeFalsy();
                });

                it("home space contains dm rooms", () => {
                    expect(store.isRoomInSpace(MetaSpace.Home, dm1)).toBeTruthy();
                    expect(store.isRoomInSpace(MetaSpace.Home, dm2)).toBeTruthy();
                    expect(store.isRoomInSpace(MetaSpace.Home, dm3)).toBeTruthy();
                });

                it("home space contains invites", () => {
                    expect(store.isRoomInSpace(MetaSpace.Home, invite1)).toBeTruthy();
                });

                it("home space contains invites even if they are also shown in a space", () => {
                    expect(store.isRoomInSpace(MetaSpace.Home, invite2)).toBeTruthy();
                });

                it("all rooms space does contain rooms/low priority even if they are also shown in a space", async () => {
                    await setShowAllRooms(true);
                    expect(store.isRoomInSpace(MetaSpace.Home, room1)).toBeTruthy();
                });

                it("orphans space does contain orphans even if they are also shown in all rooms", async () => {
                    await setShowAllRooms(true);
                    expect(store.isRoomInSpace(MetaSpace.Orphans, orphan1)).toBeTruthy();
                    expect(store.isRoomInSpace(MetaSpace.Orphans, orphan2)).toBeTruthy();
                });

                it("home space doesn't contain rooms/low priority if they are also shown in a space", async () => {
                    await setShowAllRooms(false);
                    expect(store.isRoomInSpace(MetaSpace.Home, room1)).toBeFalsy();
                });

                it("video room space contains all video rooms", async () => {
                    await setShowAllRooms(false);
                    expect(store.isRoomInSpace(MetaSpace.VideoRooms, videoRoomPublic)).toBeTruthy();
                    expect(store.isRoomInSpace(MetaSpace.VideoRooms, videoRoomPrivate)).toBeTruthy();
                    expect(store.isRoomInSpace(MetaSpace.VideoRooms, room1)).toBeFalsy();
                });

                it("updates the video room space when the room type changes", async () => {
                    expect(store.isRoomInSpace(MetaSpace.VideoRooms, videoRoomPrivate)).toBeTruthy();
                    vi.mocked(client.getRoom(videoRoomPublic)!.isCallRoom).mockReturnValue(false);
                    client.emit(
                        RoomStateEvent.Events,
                        {
                            getRoomId: () => videoRoomPublic,
                            getType: () => EventType.RoomCreate,
                        } as unknown as MatrixEvent,
                        {} as unknown as RoomState,
                        null,
                    );
                    expect(store.isRoomInSpace(MetaSpace.VideoRooms, videoRoomPublic)).toBeFalsy();
                });

                it("space contains child rooms", () => {
                    expect(store.isRoomInSpace(space1, fav1)).toBeTruthy();
                    expect(store.isRoomInSpace(space1, room1)).toBeTruthy();
                });

                it("returns true for all sub-space child rooms when includeSubSpaceRooms is undefined", () => {
                    expect(store.isRoomInSpace(space4, room4)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav2)).toBeTruthy();
                    // space2's rooms
                    expect(store.isRoomInSpace(space4, fav1)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav3)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, room1)).toBeTruthy();
                    // space3's rooms
                    expect(store.isRoomInSpace(space4, invite2)).toBeTruthy();
                });

                it("returns true for all sub-space child rooms when includeSubSpaceRooms is true", () => {
                    expect(store.isRoomInSpace(space4, room4, true)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav2, true)).toBeTruthy();
                    // space2's rooms
                    expect(store.isRoomInSpace(space4, fav1, true)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav3, true)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, room1, true)).toBeTruthy();
                    // space3's rooms
                    expect(store.isRoomInSpace(space4, invite2, true)).toBeTruthy();
                });

                it("returns false for all sub-space child rooms when includeSubSpaceRooms is false", () => {
                    // direct children
                    expect(store.isRoomInSpace(space4, room4, false)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav2, false)).toBeTruthy();
                    // space2's rooms
                    expect(store.isRoomInSpace(space4, fav1, false)).toBeFalsy();
                    expect(store.isRoomInSpace(space4, fav3, false)).toBeFalsy();
                    expect(store.isRoomInSpace(space4, room1, false)).toBeFalsy();
                    // space3's rooms
                    expect(store.isRoomInSpace(space4, invite2, false)).toBeFalsy();
                });

                it("space contains all sub-space's child rooms", () => {
                    expect(store.isRoomInSpace(space4, room4)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav2)).toBeTruthy();
                    // space2's rooms
                    expect(store.isRoomInSpace(space4, fav1)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav3)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, room1)).toBeTruthy();
                    // space3's rooms
                    expect(store.isRoomInSpace(space4, invite2)).toBeTruthy();
                });

                it("space contains child favourites", () => {
                    expect(store.isRoomInSpace(space2, fav1)).toBeTruthy();
                    expect(store.isRoomInSpace(space2, fav2)).toBeTruthy();
                    expect(store.isRoomInSpace(space2, fav3)).toBeTruthy();
                    expect(store.isRoomInSpace(space2, room1)).toBeTruthy();
                });

                it("space contains child invites", () => {
                    expect(store.isRoomInSpace(space3, invite2)).toBeTruthy();
                });

                it("should keep conversations with server members in Home instead of server channel lists", () => {
                    expect(store.isRoomInSpace(space1, dm1)).toBeFalsy();
                    expect(store.isRoomInSpace(space2, dm1)).toBeFalsy();
                    expect(store.isRoomInSpace(space3, dm1)).toBeFalsy();
                    expect(store.isRoomInSpace(space1, dm2)).toBeFalsy();
                    expect(store.isRoomInSpace(space2, dm2)).toBeFalsy();
                    expect(store.isRoomInSpace(space3, dm2)).toBeFalsy();
                    expect(store.isRoomInSpace(space1, dm3)).toBeFalsy();
                    expect(store.isRoomInSpace(space2, dm3)).toBeFalsy();
                    expect(store.isRoomInSpace(space3, dm3)).toBeFalsy();
                });

                it("uses cached aggregated rooms", () => {
                    const rooms = store.getSpaceFilteredRoomIds(space4, true);
                    expect(store.isRoomInSpace(space4, fav1)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, fav3)).toBeTruthy();
                    expect(store.isRoomInSpace(space4, room1)).toBeTruthy();

                    // isRoomInSpace calls didn't rebuild room set
                    expect(rooms).toStrictEqual(store.getSpaceFilteredRoomIds(space4, true));
                });
            });

            it("orphan rooms are added to Notification States for only the Home Space", async () => {
                await setShowAllRooms(false);
                [orphan1, orphan2].forEach((d) => {
                    expect(
                        store
                            .getNotificationState(MetaSpace.Home)
                            .rooms.map((r) => r.roomId)
                            .includes(d),
                    ).toBeTruthy();
                });
                [space1, space2, space3].forEach((s) => {
                    [orphan1, orphan2].forEach((d) => {
                        expect(
                            store
                                .getNotificationState(s)
                                .rooms.map((r) => r.roomId)
                                .includes(d),
                        ).toBeFalsy();
                    });
                });
            });

            it("favourites are added to Notification States for all spaces containing the room inc Home", () => {
                // XXX: All rooms space is forcibly enabled, as part of a future PR test Home space better
                // [fav1, fav2, fav3].forEach(d => {
                //     expect(store.getNotificationState(HOME_SPACE).rooms.map(r => r.roomId).includes(d)).toBeTruthy();
                // });
                expect(
                    store
                        .getNotificationState(space1)
                        .rooms.map((r) => r.roomId)
                        .includes(fav1),
                ).toBeTruthy();
                expect(
                    store
                        .getNotificationState(space1)
                        .rooms.map((r) => r.roomId)
                        .includes(fav2),
                ).toBeFalsy();
                expect(
                    store
                        .getNotificationState(space1)
                        .rooms.map((r) => r.roomId)
                        .includes(fav3),
                ).toBeFalsy();
                expect(
                    store
                        .getNotificationState(space2)
                        .rooms.map((r) => r.roomId)
                        .includes(fav1),
                ).toBeTruthy();
                expect(
                    store
                        .getNotificationState(space2)
                        .rooms.map((r) => r.roomId)
                        .includes(fav2),
                ).toBeTruthy();
                expect(
                    store
                        .getNotificationState(space2)
                        .rooms.map((r) => r.roomId)
                        .includes(fav3),
                ).toBeTruthy();
                expect(
                    store
                        .getNotificationState(space3)
                        .rooms.map((r) => r.roomId)
                        .includes(fav1),
                ).toBeFalsy();
                expect(
                    store
                        .getNotificationState(space3)
                        .rooms.map((r) => r.roomId)
                        .includes(fav2),
                ).toBeFalsy();
                expect(
                    store
                        .getNotificationState(space3)
                        .rooms.map((r) => r.roomId)
                        .includes(fav3),
                ).toBeFalsy();
            });

            it("other rooms are added to Notification States for all spaces containing the room exc Home", () => {
                // XXX: All rooms space is forcibly enabled, as part of a future PR test Home space better
                // expect(store.getNotificationState(HOME_SPACE).rooms.map(r => r.roomId).includes(room1)).toBeFalsy();
                expect(
                    store
                        .getNotificationState(space1)
                        .rooms.map((r) => r.roomId)
                        .includes(room1),
                ).toBeTruthy();
                expect(
                    store
                        .getNotificationState(space2)
                        .rooms.map((r) => r.roomId)
                        .includes(room1),
                ).toBeTruthy();
                expect(
                    store
                        .getNotificationState(space3)
                        .rooms.map((r) => r.roomId)
                        .includes(room1),
                ).toBeFalsy();
            });

            it("honours m.space.parent if sender has permission in parent space", () => {
                expect(store.isRoomInSpace(space2, room2)).toBeTruthy();
            });

            it("does not honour m.space.parent if sender does not have permission in parent space", () => {
                expect(store.isRoomInSpace(space3, room3)).toBeFalsy();
            });
        });
    });

    describe("hierarchy resolution update tests", () => {
        it("updates state when spaces are joined", async () => {
            await run();
            expect(store.spacePanelSpaces).toStrictEqual([]);
            const space = mkSpace(space1);
            const prom = testUtils.emitPromise(store, UPDATE_TOP_LEVEL_SPACES);
            client.emit(ClientEvent.Room, space);
            await prom;
            expect(store.spacePanelSpaces).toStrictEqual([space]);
            expect(store.invitedSpaces).toStrictEqual([]);
        });

        it("updates state when spaces are left", async () => {
            const space = mkSpace(space1);
            await run();

            expect(store.spacePanelSpaces).toStrictEqual([space]);
            space.getMyMembership.mockReturnValue(KnownMembership.Leave);
            const prom = testUtils.emitPromise(store, UPDATE_TOP_LEVEL_SPACES);
            client.emit(RoomEvent.MyMembership, space, KnownMembership.Leave, KnownMembership.Join);
            await prom;
            expect(store.spacePanelSpaces).toStrictEqual([]);
        });

        it("updates state when space invite comes in", async () => {
            await run();
            expect(store.spacePanelSpaces).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([]);
            const space = mkSpace(space1);
            space.getMyMembership.mockReturnValue(KnownMembership.Invite);
            const prom = testUtils.emitPromise(store, UPDATE_INVITED_SPACES);
            client.emit(ClientEvent.Room, space);
            await prom;
            expect(store.spacePanelSpaces).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([space]);
        });

        it("updates state when space invite is accepted", async () => {
            const space = mkSpace(space1);
            space.getMyMembership.mockReturnValue(KnownMembership.Invite);
            await run();

            expect(store.spacePanelSpaces).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([space]);
            space.getMyMembership.mockReturnValue(KnownMembership.Join);
            const prom = testUtils.emitPromise(store, UPDATE_TOP_LEVEL_SPACES);
            client.emit(RoomEvent.MyMembership, space, KnownMembership.Join, KnownMembership.Invite);
            await prom;
            expect(store.spacePanelSpaces).toStrictEqual([space]);
            expect(store.invitedSpaces).toStrictEqual([]);
        });

        describe("when a space invite is accepted from its overview in the desktop shell", () => {
            const lastViewRoom = () =>
                spyDispatcher.mock.calls
                    .map(([payload]) => payload)
                    .reverse()
                    .find((payload) => payload.action === Action.ViewRoom);
            const accept = async (children: string[]) => {
                const space = mkSpace(space1, children);
                space.getMyMembership.mockReturnValue(KnownMembership.Invite);
                await run();
                vi.spyOn(sdkContext.roomViewStore, "getRoomId").mockReturnValue(space1);
                spyDispatcher.mockClear();
                space.getMyMembership.mockReturnValue(KnownMembership.Join);
                client.emit(RoomEvent.MyMembership, space, KnownMembership.Join, KnownMembership.Invite);
            };
            let getValue: MockInstance<typeof SettingsStore.getValue>;
            beforeEach(() => {
                const original = SettingsStore.getValue.bind(SettingsStore);
                getValue = vi
                    .spyOn(SettingsStore, "getValue")
                    .mockImplementation((name, ...args) =>
                        name === "feature_desktop_shell" ? true : original(name, ...args),
                    );
            });
            afterEach(() => getValue.mockRestore());

            it("opens its first text channel rather than staying on the overview", async () => {
                mkRoom(room1);
                await accept([room1]);
                expect(lastViewRoom()).toMatchObject({ room_id: room1, auto_join: false });
            });

            it("opens a channel the user is not in yet once the channels are looked up, joining it", async () => {
                const getChannels = vi.spyOn(UnjoinedChannelsStore.instance, "getChannels").mockReturnValue([]);
                await accept([]);
                expect(lastViewRoom()).toBeUndefined();

                getChannels.mockReturnValue([
                    { roomId: room3, name: "Lounge", kind: "voice", memberCount: 1, suggested: false, via: ["a"] },
                    { roomId: room4, name: "general", kind: "text", memberCount: 1, suggested: false, via: ["b"] },
                ]);
                UnjoinedChannelsStore.instance.emit(UnjoinedChannelsStoreEvent.Changed, space1);

                expect(lastViewRoom()).toMatchObject({ room_id: room4, auto_join: true, via_servers: ["b"] });
            });
        });

        it("updates state when space invite is rejected", async () => {
            const space = mkSpace(space1);
            space.getMyMembership.mockReturnValue(KnownMembership.Invite);
            await run();

            expect(store.spacePanelSpaces).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([space]);
            space.getMyMembership.mockReturnValue(KnownMembership.Leave);
            const prom = testUtils.emitPromise(store, UPDATE_INVITED_SPACES);
            client.emit(RoomEvent.MyMembership, space, KnownMembership.Leave, KnownMembership.Invite);
            await prom;
            expect(store.spacePanelSpaces).toStrictEqual([]);
            expect(store.invitedSpaces).toStrictEqual([]);
        });

        it("room invite gets added to relevant space filters", async () => {
            const space = mkSpace(space1, [invite1]);
            await run();

            expect(store.spacePanelSpaces).toStrictEqual([space]);
            expect(store.invitedSpaces).toStrictEqual([]);
            expect(store.getChildSpaces(space1)).toStrictEqual([]);
            expect(store.getChildRooms(space1)).toStrictEqual([]);
            expect(store.isRoomInSpace(space1, invite1)).toBeFalsy();
            expect(store.isRoomInSpace(MetaSpace.Home, invite1)).toBeFalsy();

            const invite = mkRoom(invite1);
            invite.getMyMembership.mockReturnValue(KnownMembership.Invite);
            const prom = testUtils.emitPromise(store, space1);
            client.emit(ClientEvent.Room, space);
            await prom;

            expect(store.spacePanelSpaces).toStrictEqual([space]);
            expect(store.invitedSpaces).toStrictEqual([]);
            expect(store.getChildSpaces(space1)).toStrictEqual([]);
            expect(store.getChildRooms(space1)).toStrictEqual([invite]);
            expect(store.isRoomInSpace(space1, invite1)).toBeTruthy();
            expect(store.isRoomInSpace(MetaSpace.Home, invite1)).toBeTruthy();
        });

        describe("onRoomsUpdate()", () => {
            beforeEach(() => {
                [
                    fav1,
                    fav2,
                    fav3,
                    dm1,
                    dm2,
                    dm3,
                    orphan1,
                    orphan2,
                    invite1,
                    invite2,
                    room1,
                    room2,
                    room3,
                    room4,
                ].forEach(mkRoom);
                mkSpace(space2, [fav1, fav2, fav3, room1]);
                mkSpace(space3, [invite2]);
                mkSpace(space4, [room4, fav2, space2, space3]);
                mkSpace(space1, [fav1, room1, space4]);
            });

            const addChildRoom = (spaceId: string, childId: string) => {
                const childEvent = mkEvent({
                    event: true,
                    type: EventType.SpaceChild,
                    room: spaceId,
                    user: client.getUserId()!,
                    skey: childId,
                    content: { via: [], canonical: true },
                    ts: Date.now(),
                });
                const spaceRoom = client.getRoom(spaceId)!;
                vi.mocked(spaceRoom.currentState).getStateEvents.mockImplementation(
                    testUtils.mockStateEventImplementation([childEvent]),
                );

                client.emit(RoomStateEvent.Events, childEvent, spaceRoom.currentState, null);
            };

            const addMember = (spaceId: string, user: RoomMember) => {
                const memberEvent = mkEvent({
                    event: true,
                    type: EventType.RoomMember,
                    room: spaceId,
                    user: client.getUserId()!,
                    skey: user.userId,
                    content: { membership: KnownMembership.Join },
                    ts: Date.now(),
                });
                const spaceRoom = client.getRoom(spaceId)!;
                vi.mocked(spaceRoom.currentState).getStateEvents.mockImplementation(
                    testUtils.mockStateEventImplementation([memberEvent]),
                );
                vi.mocked(spaceRoom).getMember.mockReturnValue(user);

                client.emit(RoomStateEvent.Members, memberEvent, spaceRoom.currentState, user);
            };

            it("emits events for parent spaces when child room is added", async () => {
                await run();

                const room5 = mkRoom("!room5:server");
                const emitSpy = vi.spyOn(store, "emit").mockClear();
                // add room5 into space2
                addChildRoom(space2, room5.roomId);

                expect(emitSpy).toHaveBeenCalledWith(space2);
                // space2 is subspace of space4
                expect(emitSpy).toHaveBeenCalledWith(space4);
                // space4 is a subspace of space1
                expect(emitSpy).toHaveBeenCalledWith(space1);
                expect(emitSpy).not.toHaveBeenCalledWith(space3);
            });

            it("updates rooms state when a child room is added", async () => {
                await run();
                const room5 = mkRoom("!room5:server");

                expect(store.isRoomInSpace(space2, room5.roomId)).toBeFalsy();
                expect(store.isRoomInSpace(space4, room5.roomId)).toBeFalsy();

                // add room5 into space2
                addChildRoom(space2, room5.roomId);

                expect(store.isRoomInSpace(space2, room5.roomId)).toBeTruthy();
                // space2 is subspace of space4
                expect(store.isRoomInSpace(space4, room5.roomId)).toBeTruthy();
                // space4 is subspace of space1
                expect(store.isRoomInSpace(space1, room5.roomId)).toBeTruthy();
            });

            it("emits events for parent spaces when a member is added", async () => {
                await run();

                const emitSpy = vi.spyOn(store, "emit").mockClear();
                // add into space2
                addMember(space2, dm1Partner);

                expect(emitSpy).toHaveBeenCalledWith(space2);
                // space2 is subspace of space4
                expect(emitSpy).toHaveBeenCalledWith(space4);
                // space4 is a subspace of space1
                expect(emitSpy).toHaveBeenCalledWith(space1);
                expect(emitSpy).not.toHaveBeenCalledWith(space3);
            });

            it("updates users state when a member is added", async () => {
                await run();

                expect(store.getSpaceFilteredUserIds(space2)).toEqual(new Set([]));

                // add into space2
                addMember(space2, dm1Partner);

                expect(store.getSpaceFilteredUserIds(space2)).toEqual(new Set([dm1Partner.userId]));
                expect(store.getSpaceFilteredUserIds(space4)).toEqual(new Set([dm1Partner.userId]));
                expect(store.getSpaceFilteredUserIds(space1)).toEqual(new Set([dm1Partner.userId]));
            });
        });
    });

    describe("active space switching tests", () => {
        const fn = vi.spyOn(store, "emit");

        beforeEach(async () => {
            mkRoom(room1); // not a space
            mkSpace(space1, [mkSpace(space2).roomId]);
            mkSpace(space3).getMyMembership.mockReturnValue(KnownMembership.Invite);
            await run();
            store.setActiveSpace(MetaSpace.Home);
            expect(store.activeSpace).toBe(MetaSpace.Home);
        });
        afterEach(() => {
            fn.mockClear();
        });

        it("switch to home space", async () => {
            store.setActiveSpace(space1);
            fn.mockClear();

            store.setActiveSpace(MetaSpace.Home);
            expect(fn).toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, MetaSpace.Home);
            expect(store.activeSpace).toBe(MetaSpace.Home);
        });

        it("switches to the active space again only when asked to reopen it", async () => {
            fn.mockClear();
            store.setActiveSpace(MetaSpace.Home);
            expect(fn).not.toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, MetaSpace.Home);

            store.setActiveSpace(MetaSpace.Home, true, true);
            expect(fn).toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, MetaSpace.Home);
        });

        it("switch to invited space", async () => {
            store.setActiveSpace(space3);
            expect(fn).toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, space3);
            expect(store.activeSpace).toBe(space3);
        });

        it("switch to top level space", async () => {
            store.setActiveSpace(space1);
            expect(fn).toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, space1);
            expect(store.activeSpace).toBe(space1);
        });

        it("switch to subspace", async () => {
            store.setActiveSpace(space2);
            expect(fn).toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, space2);
            expect(store.activeSpace).toBe(space2);
        });

        it("hides a space being left at once, moving away from it, and shows it again if it was not left", async () => {
            store.setActiveSpace(space1);
            expect(store.spacePanelSpaces.map((r) => r.roomId)).toContain(space1);

            const showSpace = store.hideLeavingSpace(space1);
            expect(store.spacePanelSpaces.map((r) => r.roomId)).not.toContain(space1);
            expect(store.activeSpace).toBe(MetaSpace.Home);
            expect(fn).toHaveBeenCalledWith(UPDATE_TOP_LEVEL_SPACES, expect.anything(), expect.anything());

            showSpace();
            expect(store.spacePanelSpaces.map((r) => r.roomId)).toContain(space1);
            // The user stays where they were moved to.
            expect(store.activeSpace).toBe(MetaSpace.Home);
        });

        it("switch to unknown space is a nop", async () => {
            expect(store.activeSpace).toBe(MetaSpace.Home);
            const space = client.getRoom(room1)!; // not a space
            store.setActiveSpace(space.roomId);
            expect(fn).not.toHaveBeenCalledWith(UPDATE_SELECTED_SPACE, space.roomId);
            expect(store.activeSpace).toBe(MetaSpace.Home);
        });
    });

    it("waits for the paint of the visit a Space opens, not of an earlier visit to the same room", async () => {
        store.setActiveSpace(MetaSpace.Home);
        window.localStorage.setItem("mx_active_space", MetaSpace.Home);
        mkRoom(room1);
        const space = mkSpace(space1, [room1]);
        window.localStorage.setItem(`mx_space_context_${space1}`, room1);
        await run();
        // The room painted when it was open before, and another page is shown now.
        notifyRoomEntryReady(client, room1, currentRoomEntryVisit(client, room1));
        defaultDispatcher.dispatch({ action: Action.ViewHomePage }, true);
        vi.mocked(client.hasLazyLoadMembersEnabled).mockReturnValue(true);
        const selected = vi.spyOn(sdkContext.roomViewStore, "getRoomId").mockReturnValue(room1);
        try {
            store.setActiveSpace(space1, true);
            // The Space opens its room again, and the roster waits for this visit's paint.
            await vi.runOnlyPendingTimersAsync();
            expect(space.loadMembersIfNeeded).not.toHaveBeenCalled();

            notifyRoomEntryReady(client, room1, currentRoomEntryVisit(client, room1));
            await vi.runOnlyPendingTimersAsync();
            expect(space.loadMembersIfNeeded).toHaveBeenCalledOnce();
        } finally {
            selected.mockRestore();
            // The stores are shared across these tests: leave the room the Space opened.
            defaultDispatcher.dispatch({ action: Action.ViewHomePage }, true);
        }
    });

    it("defers decorative Space hydration until the selected conversation paints", async () => {
        store.setActiveSpace(MetaSpace.Home);
        window.localStorage.setItem("mx_active_space", MetaSpace.Home);
        mkRoom(room1);
        const space = mkSpace(space1, [room1]);
        await run();
        const selected = vi.spyOn(sdkContext.roomViewStore, "getRoomId").mockReturnValue(room1);
        vi.mocked(client.hasLazyLoadMembersEnabled).mockReturnValue(true);
        const load = space.loadMembersIfNeeded;
        store.setActiveSpace(space1, false);
        expect(load).not.toHaveBeenCalled();
        notifyRoomEntryReady(client, room1, currentRoomEntryVisit(client, room1));
        await vi.runOnlyPendingTimersAsync();
        expect(load).toHaveBeenCalledOnce();
        selected.mockRestore();
    });

    it("drops deferred Space hydration after switching to another conversation", async () => {
        store.setActiveSpace(MetaSpace.Home);
        window.localStorage.setItem("mx_active_space", MetaSpace.Home);
        mkRoom(room1);
        const space = mkSpace(space1, [room1]);
        await run();
        const selected = vi.spyOn(sdkContext.roomViewStore, "getRoomId").mockReturnValue(room1);
        vi.mocked(client.hasLazyLoadMembersEnabled).mockReturnValue(true);
        const load = space.loadMembersIfNeeded;
        store.setActiveSpace(space1, false);
        selected.mockReturnValue(room2);
        notifyRoomEntryReady(client, room1, currentRoomEntryVisit(client, room1));
        await vi.runOnlyPendingTimersAsync();
        expect(load).not.toHaveBeenCalled();
        selected.mockRestore();
    });

    it("does not race with lazy loading", async () => {
        store.setActiveSpace(MetaSpace.Home);
        window.localStorage.setItem("mx_active_space", MetaSpace.Home);

        mkRoom(room1);
        const space = mkSpace(space1, [room1]);
        // seed the context for space1 to be room1
        window.localStorage.setItem(`mx_space_context_${space1}`, room1);

        await run();

        const deferred = Promise.withResolvers<boolean>();
        space.loadMembersIfNeeded.mockImplementation(() => {
            const event = mkEvent({
                event: true,
                type: EventType.RoomMember,
                content: { membership: KnownMembership.Join },
                skey: dm1Partner.userId,
                user: dm1Partner.userId,
                room: space1,
            });
            space.getMember.mockImplementation((userId) => {
                if (userId === dm1Partner.userId) {
                    const member = new RoomMember(space1, dm1Partner.userId);
                    member.membership = KnownMembership.Join;
                    return member;
                }
                return null;
            });

            client.emit(RoomStateEvent.Members, event, space.currentState, dm1Partner);
            return deferred.resolve(true) as unknown as Promise<boolean>;
        });

        spyDispatcher.mockClear();
        const getCurrentRoom = () => {
            for (let i = spyDispatcher.mock.calls.length - 1; i >= 0; i--) {
                if (spyDispatcher.mock.calls[i][0].action === Action.ViewRoom) {
                    return spyDispatcher.mock.calls[i][0]["room_id"];
                }
            }
        };

        // set up space with LL where loadMembersIfNeeded emits membership events which trip switchSpaceIfNeeded
        expect(space.loadMembersIfNeeded).not.toHaveBeenCalled();

        vi.mocked(client.hasLazyLoadMembersEnabled).mockReturnValue(true);
        const selected = vi.spyOn(sdkContext.roomViewStore, "getRoomId").mockReturnValue(room1);
        store.setActiveSpace(space1, true);
        expect(store.activeSpace).toBe(space1);
        // The room the Space opens is opened, and only then paints.
        await vi.runOnlyPendingTimersAsync();
        notifyRoomEntryReady(client, room1, currentRoomEntryVisit(client, room1));
        await vi.runOnlyPendingTimersAsync();
        expect(space.loadMembersIfNeeded).toHaveBeenCalled();
        vi.runAllTimers();

        expect(store.activeSpace).toBe(space1);
        expect(getCurrentRoom()).toBe(room1);
        selected.mockRestore();

        await deferred.promise;
        expect(store.activeSpace).toBe(space1);
        expect(getCurrentRoom()).toBe(room1);

        vi.runAllTimers();
        expect(store.activeSpace).toBe(space1);
        expect(getCurrentRoom()).toBe(room1);
    });

    describe("context switching tests", () => {
        let dispatcherRef: string;
        let currentRoom: Room | null = null;

        beforeEach(async () => {
            [room1, room2, orphan1].forEach(mkRoom);
            mkSpace(space1, [room1, room2]);
            mkSpace(space2, [room2]);
            await run();

            dispatcherRef = defaultDispatcher.register((payload) => {
                if (payload.action === Action.ViewRoom || payload.action === Action.ViewHomePage) {
                    currentRoom = payload.room_id || null;
                }
            });
        });
        afterEach(() => {
            localStorage.clear();
            localStorage.setItem("mx_labs_feature_feature_spaces_metaspaces", "true");
            defaultDispatcher.unregister(dispatcherRef);
        });

        const getCurrentRoom = () => {
            vi.runOnlyPendingTimers();
            return currentRoom;
        };

        it("last viewed room in target space is the current viewed and in both spaces", async () => {
            store.setActiveSpace(space1);
            viewRoom(room2);
            store.setActiveSpace(space2);
            viewRoom(room2);
            store.setActiveSpace(space1);
            expect(getCurrentRoom()).toBe(room2);
        });

        it("opens the room at once, after telling the space list, unless something asked for earlier waits", () => {
            store.setActiveSpace(space1);
            viewRoom(room1);
            store.setActiveSpace(space2);

            const order: string[] = [];
            const selected = (): void => void order.push("selected");
            store.on(UPDATE_SELECTED_SPACE, selected);
            const ref = defaultDispatcher.register((payload) => {
                if (payload.action === Action.ViewRoom) order.push("view");
            });
            onTestFinished(() => {
                store.off(UPDATE_SELECTED_SPACE, selected);
                defaultDispatcher.unregister(ref);
            });
            vi.runOnlyPendingTimers();
            store.setActiveSpace(space1);
            expect(order).toEqual(["selected", "view"]);
            expect(currentRoom).toBe(room1);

            // Asked for before the switch, so it must still come first.
            defaultDispatcher.dispatch({ action: Action.ViewRoom, room_id: orphan1, context_switch: true });
            store.setActiveSpace(space2);
            expect(currentRoom).toBe(room1);
            expect(getCurrentRoom()).toBe(space2);
        });

        it("fetches the room a space opens once someone is likely to switch to it", () => {
            const prefetch = vi.spyOn(sdkContext.slidingSyncManager, "prefetchRoom");
            store.setActiveSpace(space1);
            viewRoom(room1);
            store.noteIntentToSwitch(space1);
            expect(prefetch).not.toHaveBeenCalled();
            store.setActiveSpace(space2);
            store.noteIntentToSwitch(space1);
            expect(prefetch).toHaveBeenCalledExactlyOnceWith(room1);
        });

        it("last viewed room in target space is in the current space", async () => {
            store.setActiveSpace(space1);
            viewRoom(room2);
            store.setActiveSpace(space2);
            expect(getCurrentRoom()).toBe(space2);
            store.setActiveSpace(space1);
            expect(getCurrentRoom()).toBe(room2);
        });

        it("last viewed room in target space is not in the current space", async () => {
            store.setActiveSpace(space1);
            viewRoom(room1);
            store.setActiveSpace(space2);
            viewRoom(room2);
            store.setActiveSpace(space1);
            expect(getCurrentRoom()).toBe(room1);
        });

        it("last viewed room is target space is not known", async () => {
            store.setActiveSpace(space1);
            viewRoom(room1);
            localStorage.setItem(`mx_space_context_${space2}`, orphan2);
            store.setActiveSpace(space2);
            expect(getCurrentRoom()).toBe(space2);
        });

        it("last viewed room is target space is no longer in that space", async () => {
            store.setActiveSpace(space1);
            viewRoom(room1);
            localStorage.setItem(`mx_space_context_${space2}`, room1);
            store.setActiveSpace(space2);
            expect(getCurrentRoom()).toBe(space2); // Space home instead of room1
        });

        it("no last viewed room in target space", async () => {
            store.setActiveSpace(space1);
            viewRoom(room1);
            store.setActiveSpace(space2);
            expect(getCurrentRoom()).toBe(space2);
        });

        describe("with a remembered channel that has not arrived yet", () => {
            let mayStillArrive: MockInstance<(roomId: string) => boolean>;
            let viewedRoom: MockInstance<() => string | null>;
            let roomLoading: MockInstance<() => boolean>;
            let hasLiveData: MockInstance<(roomId: string) => boolean>;
            let wasLeftWhileAway: MockInstance<(roomId: string) => boolean>;
            let arrivalListeners: Set<() => void>;
            let onArrivalChange: MockInstance<(listener: () => void) => () => void>;
            const onItsWay = (roomId: string): boolean => roomId === orphan2;
            beforeEach(() => {
                // The Space lists a channel the client does not know yet, which sliding sync may still bring.
                mkSpace(space3, [room1, orphan2]);
                const manager = sdkContext.slidingSyncManager;
                mayStillArrive = vi.spyOn(manager, "mayStillArrive").mockImplementation(onItsWay);
                hasLiveData = vi.spyOn(manager, "hasLiveData").mockReturnValue(false);
                wasLeftWhileAway = vi.spyOn(manager, "wasLeftWhileAway").mockReturnValue(false);
                arrivalListeners = new Set();
                onArrivalChange = vi.spyOn(manager, "onArrivalChange").mockImplementation((listener) => {
                    arrivalListeners.add(listener);
                    return () => arrivalListeners.delete(listener);
                });
                localStorage.setItem(`mx_space_context_${space3}`, orphan2);
                // The room view's own updates show what each test sets.
                viewedRoom = vi.spyOn(sdkContext.roomViewStore, "getRoomId").mockReturnValue(null);
                roomLoading = vi.spyOn(sdkContext.roomViewStore, "isRoomLoading").mockReturnValue(false);
            });
            afterEach(() => {
                for (const spy of [mayStillArrive, viewedRoom, roomLoading, hasLiveData, wasLeftWhileAway]) {
                    spy.mockRestore();
                }
                onArrivalChange.mockRestore();
            });

            /** The manager learns something about which rooms may still arrive. */
            const arrivalsChange = (): void => {
                for (const listener of arrivalListeners) listener();
            };

            /** The channel arrives, joined, as sliding sync brings it. */
            const arrive = (): Room => {
                const channel = mkRoom(orphan2);
                mayStillArrive.mockReturnValue(false);
                client.emit(ClientEvent.Room, channel);
                return channel;
            };

            /** Show the room view on a room, loading it or having loaded it. */
            const roomView = (roomId: string, loading: boolean): void => {
                viewedRoom.mockReturnValue(roomId);
                roomLoading.mockReturnValue(loading);
                sdkContext.roomViewStore.emit(UPDATE_EVENT);
            };

            it("opens it rather than another channel", () => {
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
            });

            it("opens it when a joined Space inside the Space lists it", () => {
                const inner = "!inner:server";
                mkSpace(space4, [room1, inner]);
                mkSpace(inner, [orphan2]);
                localStorage.setItem(`mx_space_context_${space4}`, orphan2);
                store.setActiveSpace(space4);
                expect(getCurrentRoom()).toBe(orphan2);
            });

            it("is not opened when the Space does not list it", () => {
                localStorage.setItem(`mx_space_context_${space2}`, orphan2);
                store.setActiveSpace(space2);
                expect(getCurrentRoom()).toBe(space2);
            });

            it("opens the Space's first channel instead, and forgets it, once it turns out to be gone", () => {
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
                roomView(orphan2, true);
                expect(getCurrentRoom()).toBe(orphan2);
                // The server answered without it.
                mayStillArrive.mockReturnValue(false);
                roomView(orphan2, false);
                expect(getCurrentRoom()).toBe(room1);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBeNull();
            });

            it("keeps it while it is still on its way after the room view gave up waiting", () => {
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
                roomView(orphan2, false);
                expect(getCurrentRoom()).toBe(orphan2);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBe(orphan2);
            });

            it("opens the first channel once a channel still on its way after the wait turns out to be gone", () => {
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
                // The room view gave up waiting; the lists later cover the whole account without it.
                roomView(orphan2, false);
                mayStillArrive.mockReturnValue(false);
                arrivalsChange();
                expect(getCurrentRoom()).toBe(room1);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBeNull();
            });

            it("forgets a channel that arrived from this device's data but was left while it was away", () => {
                store.setActiveSpace(space3);
                roomView(orphan2, false);
                const channel = arrive();
                expect(getCurrentRoom()).toBe(orphan2);
                // The server's list of joined rooms, checked after the first response, no longer has it.
                wasLeftWhileAway.mockReturnValue(true);
                client.emit(RoomEvent.MyMembership, channel, KnownMembership.Leave, KnownMembership.Join);
                expect(getCurrentRoom()).toBe(room1);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBeNull();
            });

            it("leaves the landing to the user's own leave once they start leaving the channel", () => {
                store.setActiveSpace(space3);
                roomView(orphan2, false);
                const channel = arrive();
                // However they leave: the leave dialog, /part, or leaving the whole Space.
                store.noteLeavingRoom(orphan2);
                expect(arrivalListeners.size).toBe(0);
                // Their leave reaches sync before the leave request finishes.
                wasLeftWhileAway.mockReturnValue(true);
                client.emit(RoomEvent.MyMembership, channel, KnownMembership.Leave, KnownMembership.Join);
                expect(getCurrentRoom()).toBe(orphan2);
            });

            it("stops following once the channel is joined and the server has sent it", () => {
                store.setActiveSpace(space3);
                roomView(orphan2, false);
                arrive();
                hasLiveData.mockReturnValue(true);
                arrivalsChange();
                expect(arrivalListeners.size).toBe(0);
                // Leaving it later is the user's own doing, and handled as any room they leave.
                wasLeftWhileAway.mockReturnValue(true);
                arrivalsChange();
                expect(getCurrentRoom()).toBe(orphan2);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBe(orphan2);
            });

            it("stops following it when someone opens another room", () => {
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
                // Room view changes before it reaches the channel are not a move away from it.
                roomView(room2, false);
                roomView(orphan2, true);
                roomView(room2, false);
                mayStillArrive.mockReturnValue(false);
                roomView(orphan2, false);
                expect(getCurrentRoom()).toBe(orphan2);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBe(orphan2);
            });

            it("stops following it when someone opens another Space", () => {
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
                // Without a remembered channel, the Space's home opens.
                store.setActiveSpace(space1);
                expect(getCurrentRoom()).toBe(space1);
                mayStillArrive.mockReturnValue(false);
                roomView(orphan2, false);
                expect(getCurrentRoom()).toBe(space1);
                expect(localStorage.getItem(`mx_space_context_${space3}`)).toBe(orphan2);
            });
        });

        describe("in the desktop shell", () => {
            let getValue: MockInstance<typeof SettingsStore.getValue>;
            beforeEach(() => {
                const original = SettingsStore.getValue.bind(SettingsStore);
                getValue = vi
                    .spyOn(SettingsStore, "getValue")
                    .mockImplementation((name, ...args) =>
                        name === "feature_desktop_shell" ? true : original(name, ...args),
                    );
            });
            afterEach(() => getValue.mockRestore());

            it("opens the first text channel of a space without a last viewed room", async () => {
                store.setActiveSpace(space1);
                viewRoom(room1);
                store.setActiveSpace(space2);
                expect(getCurrentRoom()).toBe(room2);
            });

            it("keeps a remembered channel that sliding sync has not brought yet", async () => {
                mkSpace(space3, [room1, orphan2]);
                vi.spyOn(sdkContext.slidingSyncManager, "mayStillArrive").mockImplementation(
                    (roomId) => roomId === orphan2,
                );
                localStorage.setItem(`mx_space_context_${space3}`, orphan2);
                expect(store.getLastSelectedRoomIdForSpace(space3)).toBe(orphan2);
                store.setActiveSpace(space3);
                expect(getCurrentRoom()).toBe(orphan2);
                vi.mocked(sdkContext.slidingSyncManager.mayStillArrive).mockRestore();
                // Without sliding sync, a room the client does not know is not the user's.
                expect(store.getLastSelectedRoomIdForSpace(space3)).toBe(room1);
            });

            it("opens the first text channel when the last viewed room left the space", async () => {
                store.setActiveSpace(space1);
                viewRoom(room1);
                localStorage.setItem(`mx_space_context_${space2}`, room1);
                store.setActiveSpace(space2);
                expect(getCurrentRoom()).toBe(room2);
            });

            it("restores a text channel when an older build saved a voice channel", async () => {
                store.setActiveSpace(space2);
                viewRoom(room2);
                vi.spyOn(client.getRoom(room1)!, "isCallRoom").mockReturnValue(true);
                // A stale stored voice channel from an older build must also be ignored.
                localStorage.setItem(`mx_space_context_${space2}`, room1);
                expect(store.getLastSelectedRoomIdForSpace(space2)).toBe(room2);
                store.setActiveSpace(space1);
                store.setActiveSpace(space2);
                expect(getCurrentRoom()).toBe(room2);
            });

            it("skips voice channels and shows the space home when there is no text channel", async () => {
                vi.spyOn(client.getRoom(room2)!, "isCallRoom").mockReturnValue(true);
                store.setActiveSpace(space1);
                viewRoom(room1);
                store.setActiveSpace(space2);
                expect(getCurrentRoom()).toBe(space2);
            });
        });

        it("no last viewed room in home space", async () => {
            store.setActiveSpace(space1);
            viewRoom(room1);
            store.setActiveSpace(MetaSpace.Home);
            expect(getCurrentRoom()).toBeNull(); // Home
        });
    });

    describe("space auto switching tests", () => {
        beforeEach(async () => {
            [room1, room2, room3, orphan1].forEach(mkRoom);
            mkSpace(space1, [room1, room2, room3]);
            mkSpace(space2, [room1, room2]);

            const cliRoom2 = client.getRoom(room2)!;
            vi.mocked(cliRoom2.currentState).getStateEvents.mockImplementation(
                testUtils.mockStateEventImplementation([
                    mkEvent({
                        event: true,
                        type: EventType.SpaceParent,
                        room: room2,
                        user: testUserId,
                        skey: space2,
                        content: { via: [], canonical: true },
                        ts: Date.now(),
                    }),
                ]),
            );
            await run();
        });

        it("no switch required, room is in current space", async () => {
            viewRoom(room1);
            store.setActiveSpace(space1, false);
            viewRoom(room2);
            expect(store.activeSpace).toBe(space1);
        });

        it("switch to canonical parent space for room", async () => {
            viewRoom(room1);
            store.setActiveSpace(space2, false);
            viewRoom(room2);
            expect(store.activeSpace).toBe(space2);
        });

        it("switch to first containing space for room", async () => {
            viewRoom(room2);
            store.setActiveSpace(space2, false);
            viewRoom(room3);
            expect(store.activeSpace).toBe(space1);
        });

        it("switch to other rooms for orphaned room", async () => {
            viewRoom(room1);
            store.setActiveSpace(space1, false);
            viewRoom(orphan1);
            expect(store.activeSpace).toBe(MetaSpace.Orphans);
        });

        it("switch to first valid space when selected metaspace is disabled", async () => {
            viewRoom(room1);
            store.setActiveSpace(MetaSpace.Orphans, false);
            expect(store.activeSpace).toBe(MetaSpace.Orphans);
            await SettingsStore.setValue("Spaces.enabledMetaSpaces", null, SettingLevel.DEVICE, {
                [MetaSpace.Home]: true,
                [MetaSpace.Orphans]: false,
            });
            vi.runAllTimers();
            expect(store.activeSpace).toBe(space1);
        });

        it("when switching rooms in the all rooms home space don't switch to related space", async () => {
            await setShowAllRooms(true);
            viewRoom(room2);
            store.setActiveSpace(MetaSpace.Home, false);
            viewRoom(room1);
            expect(store.activeSpace).toBe(MetaSpace.Home);
        });

        it("should check alias cache if switching to a room by alias", async () => {
            viewRoom(room2);
            storeRoomAliasInCache("#alias:server", room3, []);

            store.setActiveSpace(space2, false);
            defaultDispatcher.dispatch({ action: Action.ViewRoom, room_alias: "#alias:server" }, true);
            expect(store.activeSpace).toBe(space1);
        });
    });

    describe("traverseSpace", () => {
        beforeEach(() => {
            mkSpace("!a:server", [
                mkSpace("!b:server", [
                    mkSpace("!c:server", [
                        "!a:server",
                        mkRoom("!c-child:server").roomId,
                        mkRoom("!shared-child:server").roomId,
                    ]).roomId,
                    mkRoom("!b-child:server").roomId,
                ]).roomId,
                mkRoom("!a-child:server").roomId,
                "!shared-child:server",
            ]);
        });

        it("avoids cycles", () => {
            const fn = vi.fn();
            store.traverseSpace("!b:server", fn);

            expect(fn).toHaveBeenCalledTimes(3);
            expect(fn).toHaveBeenCalledWith("!a:server");
            expect(fn).toHaveBeenCalledWith("!b:server");
            expect(fn).toHaveBeenCalledWith("!c:server");
        });

        it("including rooms", () => {
            const fn = vi.fn();
            store.traverseSpace("!b:server", fn, true);

            expect(fn).toHaveBeenCalledTimes(8); // twice for shared-child
            expect(fn).toHaveBeenCalledWith("!a:server");
            expect(fn).toHaveBeenCalledWith("!a-child:server");
            expect(fn).toHaveBeenCalledWith("!b:server");
            expect(fn).toHaveBeenCalledWith("!b-child:server");
            expect(fn).toHaveBeenCalledWith("!c:server");
            expect(fn).toHaveBeenCalledWith("!c-child:server");
            expect(fn).toHaveBeenCalledWith("!shared-child:server");
        });

        it("excluding rooms", () => {
            const fn = vi.fn();
            store.traverseSpace("!b:server", fn, false);

            expect(fn).toHaveBeenCalledTimes(3);
            expect(fn).toHaveBeenCalledWith("!a:server");
            expect(fn).toHaveBeenCalledWith("!b:server");
            expect(fn).toHaveBeenCalledWith("!c:server");
        });
    });

    it("test user flow", async () => {
        // init the store
        await run();
        await setShowAllRooms(false);

        // receive invite to space
        const rootSpace = mkSpace(space1, [room1, room2, space2]);
        rootSpace.getMyMembership.mockReturnValue(KnownMembership.Invite);
        client.emit(ClientEvent.Room, rootSpace);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.invitedSpaces).toStrictEqual([rootSpace]);
        expect(sdkContext.spaceStore.spacePanelSpaces).toStrictEqual([]);

        // accept invite to space
        rootSpace.getMyMembership.mockReturnValue(KnownMembership.Join);
        client.emit(RoomEvent.MyMembership, rootSpace, KnownMembership.Join, KnownMembership.Invite);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.invitedSpaces).toStrictEqual([]);
        expect(sdkContext.spaceStore.spacePanelSpaces).toStrictEqual([rootSpace]);

        // join room in space
        expect(sdkContext.spaceStore.isRoomInSpace(space1, room1)).toBeFalsy();
        const rootSpaceRoom1 = mkRoom(room1);
        rootSpaceRoom1.getMyMembership.mockReturnValue(KnownMembership.Join);
        client.emit(ClientEvent.Room, rootSpaceRoom1);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.invitedSpaces).toStrictEqual([]);
        expect(sdkContext.spaceStore.spacePanelSpaces).toStrictEqual([rootSpace]);
        expect(sdkContext.spaceStore.isRoomInSpace(space1, room1)).toBeTruthy();
        expect(sdkContext.spaceStore.isRoomInSpace(MetaSpace.Home, room1)).toBeFalsy();
        expect(sdkContext.spaceStore.isRoomInSpace(MetaSpace.Orphans, room1)).toBeFalsy();

        // receive room invite
        expect(sdkContext.spaceStore.isRoomInSpace(space1, room2)).toBeFalsy();
        const rootSpaceRoom2 = mkRoom(room2);
        rootSpaceRoom2.getMyMembership.mockReturnValue(KnownMembership.Invite);
        client.emit(ClientEvent.Room, rootSpaceRoom2);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.invitedSpaces).toStrictEqual([]);
        expect(sdkContext.spaceStore.spacePanelSpaces).toStrictEqual([rootSpace]);
        expect(sdkContext.spaceStore.isRoomInSpace(space1, room2)).toBeTruthy();
        expect(sdkContext.spaceStore.isRoomInSpace(MetaSpace.Home, room2)).toBeTruthy();
        expect(sdkContext.spaceStore.isRoomInSpace(MetaSpace.Orphans, room2)).toBeFalsy();

        // start DM in space
        const myRootSpaceMember = new RoomMember(space1, testUserId);
        myRootSpaceMember.membership = KnownMembership.Join;
        const rootSpaceFriend = new RoomMember(space1, dm1Partner.userId);
        rootSpaceFriend.membership = KnownMembership.Join;
        rootSpace.getMembers.mockReturnValue([myRootSpaceMember, rootSpaceFriend]);
        rootSpace.getMember.mockImplementation((userId) => {
            switch (userId) {
                case testUserId:
                    return myRootSpaceMember;
                case dm1Partner.userId:
                    return rootSpaceFriend;
            }
            return null;
        });
        expect(sdkContext.spaceStore.getSpaceFilteredUserIds(space1)!.has(dm1Partner.userId)).toBeFalsy();
        const memberEvent = mkEvent({
            event: true,
            type: EventType.RoomMember,
            content: {
                membership: KnownMembership.Join,
            },
            skey: dm1Partner.userId,
            user: dm1Partner.userId,
            room: space1,
        });
        client.emit(RoomStateEvent.Members, memberEvent, rootSpace.currentState, dm1Partner);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.getSpaceFilteredUserIds(space1)!.has(dm1Partner.userId)).toBeTruthy();
        const dm1Room = mkRoom(dm1);
        dm1Room.getMyMembership.mockReturnValue(KnownMembership.Join);
        client.emit(ClientEvent.Room, dm1Room);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.invitedSpaces).toStrictEqual([]);
        expect(sdkContext.spaceStore.spacePanelSpaces).toStrictEqual([rootSpace]);
        expect(sdkContext.spaceStore.isRoomInSpace(space1, dm1)).toBeFalsy();
        expect(sdkContext.spaceStore.isRoomInSpace(MetaSpace.Home, dm1)).toBeTruthy();
        expect(sdkContext.spaceStore.isRoomInSpace(MetaSpace.Orphans, dm1)).toBeFalsy();

        // join subspace
        const subspace = mkSpace(space2);
        subspace.getMyMembership.mockReturnValue(KnownMembership.Join);
        const prom = testUtils.emitPromise(sdkContext.spaceStore, space1);
        client.emit(ClientEvent.Room, subspace);
        vi.runOnlyPendingTimers();
        expect(sdkContext.spaceStore.invitedSpaces).toStrictEqual([]);
        expect(sdkContext.spaceStore.spacePanelSpaces.map((r) => r.roomId)).toStrictEqual([rootSpace.roomId]);
        await prom;
    });

    it("correctly emits events for metaspace changes during onReady", async () => {
        // similar to useEventEmitterState, but for use inside of tests
        function testEventEmitterState(
            emitter: EventEmitter | undefined,
            eventName: string | symbol,
            callback: (...args: any[]) => void,
        ): () => void {
            callback();
            emitter?.addListener(eventName, callback);
            return () => emitter?.removeListener(eventName, callback);
        }

        let metaSpaces;
        const removeListener = testEventEmitterState(store, UPDATE_TOP_LEVEL_SPACES, () => {
            metaSpaces = store.enabledMetaSpaces;
        });
        expect(metaSpaces).toEqual(store.enabledMetaSpaces);
        await run();
        expect(metaSpaces).toEqual(store.enabledMetaSpaces);
        removeListener();
    });

    it("Favourites and People meta spaces should not be returned", async () => {
        await run();
        // Favourites and People meta spaces are not part of the meta space order
        expect(sdkContext.spaceStore.enabledMetaSpaces).toStrictEqual([MetaSpace.Home, MetaSpace.Orphans]);
    });

    describe("when feature_dynamic_room_predecessors is not enabled", () => {
        beforeAll(async () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) => settingName === "Spaces.allRoomsInHome",
            );
            // @ts-ignore calling a private function
            await sdkContext.spaceStore.onAction({
                action: Action.SettingUpdated,
                settingName: "feature_dynamic_room_predecessors",
                roomId: null,
                level: SettingLevel.ACCOUNT,
                newValueAtLevel: SettingLevel.ACCOUNT,
                newValue: false,
            });
        });

        beforeEach(() => {
            vi.clearAllMocks();
        });

        it("passes that value in calls to getVisibleRooms and getRoomUpgradeHistory during startup", async () => {
            // When we create an instance, which calls onReady and rebuildSpaceHierarchy
            mkSpace("!dynspace:example.com", [mkRoom("!dynroom:example.com").roomId]);
            await run();

            // Then we pass through the correct value of the feature flag to
            // everywhere that needs it.
            expect(client.getVisibleRooms).toHaveBeenCalledWith(false);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith(true);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith();
            expect(client.getRoomUpgradeHistory).toHaveBeenCalledWith(expect.anything(), expect.anything(), false);
            expect(client.getRoomUpgradeHistory).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), true);
            expect(client.getRoomUpgradeHistory).not.toHaveBeenCalledWith(expect.anything(), expect.anything());
        });

        it("passes that value in calls to getVisibleRooms during getSpaceFilteredRoomIds", async () => {
            const sdkContext = new TestSDKContext();
            sdkContext._client = client;
            // Given a store
            const store = new SpaceStore(defaultDispatcher, sdkContext);
            sdkContext._SpaceStore = store;
            await setupAsyncStoreWithClient(store, client);

            // When we ask for filtered room ids
            store.getSpaceFilteredRoomIds(MetaSpace.Home);

            // Then we pass the correct feature flag
            expect(client.getVisibleRooms).toHaveBeenCalledWith(false);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith(true);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith();
        });
    });

    describe("when feature_dynamic_room_predecessors is enabled", () => {
        beforeAll(async () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (settingName) =>
                    settingName === "Spaces.allRoomsInHome" || settingName === "feature_dynamic_room_predecessors",
            );
            // @ts-ignore calling a private function
            await sdkContext.spaceStore.onAction({
                action: Action.SettingUpdated,
                settingName: "feature_dynamic_room_predecessors",
                roomId: null,
                level: SettingLevel.ACCOUNT,
                newValueAtLevel: SettingLevel.ACCOUNT,
                newValue: true,
            });
        });

        beforeEach(() => {
            vi.clearAllMocks();
        });

        it("passes that value in calls to getVisibleRooms and getRoomUpgradeHistory during startup", async () => {
            // When we create an instance, which calls onReady and rebuildSpaceHierarchy
            mkSpace("!dynspace:example.com", [mkRoom("!dynroom:example.com").roomId]);
            await run();

            // Then we pass through the correct value of the feature flag to
            // everywhere that needs it.
            expect(client.getVisibleRooms).toHaveBeenCalledWith(true);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith(false);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith();
            expect(client.getRoomUpgradeHistory).toHaveBeenCalledWith(expect.anything(), expect.anything(), true);
            expect(client.getRoomUpgradeHistory).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), false);
            expect(client.getRoomUpgradeHistory).not.toHaveBeenCalledWith(expect.anything(), expect.anything());
        });

        it("passes that value in calls to getVisibleRooms during getSpaceFilteredRoomIds", async () => {
            const sdkContext = new TestSDKContext();
            sdkContext._client = client;
            // Given a store
            const store = new SpaceStore(defaultDispatcher, sdkContext);
            sdkContext._SpaceStore = store;
            await setupAsyncStoreWithClient(store, client);

            // When we ask for filtered room ids
            store.getSpaceFilteredRoomIds(MetaSpace.Home);

            // Then we pass the correct feature flag
            expect(client.getVisibleRooms).toHaveBeenCalledWith(true);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith(false);
            expect(client.getVisibleRooms).not.toHaveBeenCalledWith();
        });
    });

    describe("setActiveRoomInSpace", () => {
        it("should work with Home as all rooms space", async () => {
            const room = mkRoom(room1);
            const state = RoomNotificationStateStore.instance.getRoomState(room);
            // @ts-ignore
            state._level = NotificationLevel.Notification;
            vi.spyOn(RoomListStoreV3.instance, "getSortedRoomsInActiveSpace").mockReturnValue({
                spaceId: MetaSpace.Home,
                sections: [{ tag: DefaultTagID.Untagged, rooms: [room] }],
            });

            // init the store
            await run();
            await setShowAllRooms(true);

            store.setActiveRoomInSpace(MetaSpace.Home);

            expect(spyDispatcher).toHaveBeenCalledWith(
                expect.objectContaining({
                    action: "view_room",
                    room_id: room.roomId,
                }),
            );
        });

        it("should fall back to an unread room when the summary claims a mention no room has", async () => {
            const room = mkRoom(room1);
            const state = RoomNotificationStateStore.instance.getRoomState(room);
            // @ts-ignore
            state._level = NotificationLevel.Notification;
            vi.spyOn(RoomListStoreV3.instance, "getSortedRoomsInActiveSpace").mockReturnValue({
                spaceId: MetaSpace.Home,
                sections: [{ tag: DefaultTagID.Untagged, rooms: [room] }],
            });
            // The summary the badge renders from lags behind the per-room states, so it can still
            // claim a mention which no room state backs up any more.
            vi.spyOn(RoomNotificationStateStore.instance, "globalState", "get").mockReturnValue({
                hasMentions: true,
            } as unknown as SummarizedNotificationState);

            // init the store
            await run();
            await setShowAllRooms(true);
            spyDispatcher.mockClear();

            store.setActiveRoomInSpace(MetaSpace.Home);

            expect(spyDispatcher).toHaveBeenCalledWith(
                expect.objectContaining({
                    action: "view_room",
                    room_id: room.roomId,
                }),
            );
        });

        it("should prefer a room with a mention over an earlier merely-unread room", async () => {
            const unread = mkRoom(room1);
            // @ts-ignore
            RoomNotificationStateStore.instance.getRoomState(unread)._level = NotificationLevel.Notification;
            const mentioned = mkRoom(room2);
            // @ts-ignore
            RoomNotificationStateStore.instance.getRoomState(mentioned)._level = NotificationLevel.Highlight;
            vi.spyOn(RoomListStoreV3.instance, "getSortedRoomsInActiveSpace").mockReturnValue({
                spaceId: MetaSpace.Home,
                sections: [{ tag: DefaultTagID.Untagged, rooms: [unread, mentioned] }],
            });

            // init the store
            await run();
            await setShowAllRooms(true);
            spyDispatcher.mockClear();

            store.setActiveRoomInSpace(MetaSpace.Home);

            expect(spyDispatcher).toHaveBeenCalledWith(
                expect.objectContaining({
                    action: "view_room",
                    room_id: mentioned.roomId,
                }),
            );
        });

        it("should do nothing when no room is unread", async () => {
            const room = mkRoom(room1);
            const state = RoomNotificationStateStore.instance.getRoomState(room);
            // @ts-ignore
            state._level = NotificationLevel.None;
            vi.spyOn(RoomListStoreV3.instance, "getSortedRoomsInActiveSpace").mockReturnValue({
                spaceId: MetaSpace.Home,
                sections: [{ tag: DefaultTagID.Untagged, rooms: [room] }],
            });

            // init the store
            await run();
            await setShowAllRooms(true);
            spyDispatcher.mockClear();

            store.setActiveRoomInSpace(MetaSpace.Home);

            expect(spyDispatcher).not.toHaveBeenCalledWith(expect.objectContaining({ action: "view_room" }));
        });
    });

    describe("holding room updates", () => {
        /** A joined room arriving, as sync stores it. */
        const arrive = (roomId: string): Room => {
            const room = mkRoom(roomId);
            client.emit(ClientEvent.Room, room);
            return room;
        };
        /** Each time the store works out the rooms of every Space. */
        const computes = (): MockInstance =>
            vi.spyOn(store as unknown as { computeRooms: () => Set<string> }, "computeRooms");

        it("runs what looks at every room at once, or once after the last hold ends however often it was asked", async () => {
            await run();
            const look = vi.fn();
            store.whenRoomsApplied(look);
            expect(look).toHaveBeenCalledTimes(1);

            const first = store.holdRoomUpdates();
            const second = store.holdRoomUpdates();
            const broken = vi.fn(() => {
                throw new Error("cannot look");
            });
            store.whenRoomsApplied(broken);
            store.whenRoomsApplied(look);
            store.whenRoomsApplied(look);
            first();
            expect(look).toHaveBeenCalledTimes(1);
            second();
            // One failing does not keep the others from running.
            expect(broken).toHaveBeenCalledTimes(1);
            expect(look).toHaveBeenCalledTimes(2);

            store.holdRoomUpdates()();
            expect(look).toHaveBeenCalledTimes(2);
        });

        describe("with a Space waiting for its channels", () => {
            let onSpace: Mock<() => void>;
            let compute: MockInstance;

            beforeEach(async () => {
                mkSpace(space1, [room1, room2]);
                await run();
                onSpace = vi.fn();
                store.on(space1, onSpace);
                compute = computes();
            });

            afterEach(() => {
                store.off(space1, onSpace);
                compute.mockRestore();
            });

            it("tells about the rooms that arrived while held once, when the hold ends", () => {
                const release = store.holdRoomUpdates();
                arrive(room1);
                arrive(room2);
                // Nothing is worked out or told meanwhile.
                expect(compute).not.toHaveBeenCalled();
                expect(onSpace).not.toHaveBeenCalled();
                // The room list, told again later, reads the rooms as last worked out.
                expect(store.isRoomInSpace(space1, room1, true, true)).toBe(false);

                release();
                expect(compute).toHaveBeenCalledTimes(1);
                expect(onSpace).toHaveBeenCalledTimes(1);
                expect(store.isRoomInSpace(space1, room1)).toBe(true);
                expect(store.isRoomInSpace(space1, room2)).toBe(true);
            });

            it("keeps what is read while held current, such as the rooms to leave with a Space", () => {
                const release = store.holdRoomUpdates();
                arrive(room1);
                arrive(room2);

                // A dialog taking the Space's rooms once, such as leaving it with all its rooms, gets them all.
                expect(store.getSpaceFilteredRoomIds(space1)).toEqual(new Set([room1, room2]));
                expect(store.isRoomInSpace(space1, room2)).toBe(true);
                expect(store.getKnownParents(room1)).toEqual(new Set([space1]));
                expect(compute).toHaveBeenCalledTimes(1);
                // Only telling waits.
                expect(onSpace).not.toHaveBeenCalled();

                release();
                expect(onSpace).toHaveBeenCalledTimes(1);
                // Nothing changed since it was read: it is told without working it out again.
                expect(compute).toHaveBeenCalledTimes(1);
            });

            it("leaves every room of a Space whose leave dialog opened while held", () => {
                const shared = SDKContextClass.instance;
                // @ts-ignore The dialog reads the Space store through the shared context.
                SDKContextClass.instance = sdkContext;
                try {
                    const release = store.holdRoomUpdates();
                    arrive(room1);
                    arrive(room2);
                    const onFinished = vi.fn();
                    render(createElement(LeaveSpaceDialog, { space: client.getRoom(space1)!, onFinished }));
                    release();

                    fireEvent.click(screen.getByRole("radio", { name: "Leave all rooms" }));
                    fireEvent.click(screen.getByRole("button", { name: "Leave server" }));
                    expect(onFinished).toHaveBeenCalledWith(true, [client.getRoom(room1), client.getRoom(room2)]);
                } finally {
                    // @ts-ignore Restoring the shared context.
                    SDKContextClass.instance = shared;
                }
            });

            it("tells about a Space's changed children along with the rest once the hold ends", () => {
                const release = store.holdRoomUpdates();
                arrive(room1);
                const child = mkEvent({
                    event: true,
                    type: EventType.SpaceChild,
                    room: space1,
                    user: testUserId,
                    skey: room1,
                    content: { via: [] },
                });
                client.emit(RoomStateEvent.Events, child, client.getRoom(space1)!.currentState, null);
                expect(onSpace).not.toHaveBeenCalled();

                release();
                expect(onSpace).toHaveBeenCalledTimes(1);
            });

            it("waits for every hold to end, and ending one twice does nothing more", () => {
                const first = store.holdRoomUpdates();
                const second = store.holdRoomUpdates();
                arrive(room1);

                first();
                first();
                expect(onSpace).not.toHaveBeenCalled();

                second();
                expect(onSpace).toHaveBeenCalledTimes(1);
            });
        });

        it("is held while each batch of rooms sliding sync applies, until the store is reset", async () => {
            const stopHolding = vi.fn();
            const holdWhileApplying = vi
                .spyOn(sdkContext.slidingSyncManager, "holdWhileApplyingRooms")
                .mockReturnValue(stopHolding);
            mkSpace(space1, [room1]);
            await run();
            expect(holdWhileApplying).toHaveBeenCalledTimes(1);
            const onSpace = vi.fn();
            store.on(space1, onSpace);

            // The manager starts the hold as a batch starts.
            const release = holdWhileApplying.mock.calls[0][0]();
            arrive(room1);
            expect(onSpace).not.toHaveBeenCalled();
            release();
            expect(onSpace).toHaveBeenCalled();
            expect(store.isRoomInSpace(space1, room1)).toBe(true);

            store.off(space1, onSpace);
            await testUtils.resetAsyncStoreWithClient(store);
            expect(stopHolding).toHaveBeenCalled();
            holdWhileApplying.mockRestore();
        });
    });

    describe("Home in the desktop shell", () => {
        let getValue: MockInstance<typeof SettingsStore.getValue>;
        let showAllRooms = false;
        // Read while the tests are collected: an earlier test may leave the store's getter mocked.
        const original = SettingsStore.getValue.bind(SettingsStore);
        beforeEach(() => {
            showAllRooms = false;
            getValue = vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) => {
                if (name === "feature_desktop_shell") return true;
                if (name === "Spaces.allRoomsInHome") return showAllRooms;
                return original(name, ...args);
            });
        });
        afterEach(() => getValue.mockRestore());

        it("leaves an invitation to a server's channel in that server", async () => {
            mkSpace(space1, [invite1]);
            mkRoom(invite1).getMyMembership.mockReturnValue(KnownMembership.Invite);
            mkRoom(invite2).getMyMembership.mockReturnValue(KnownMembership.Invite);
            await run();

            expect(store.isRoomInSpace(space1, invite1)).toBeTruthy();
            expect(store.isRoomInSpace(MetaSpace.Home, invite1)).toBeFalsy();
            // An invitation to a conversation outside any server is for Home.
            expect(store.isRoomInSpace(MetaSpace.Home, invite2)).toBeTruthy();
        });

        it("leaves a room that names a joined server as its parent to that server", async () => {
            mkSpace(space1);
            mkRoom(room1);
            vi.mocked(client.getRoom(room1)!.currentState).getStateEvents.mockImplementation(
                testUtils.mockStateEventImplementation([
                    mkEvent({
                        event: true,
                        type: EventType.SpaceParent,
                        room: room1,
                        user: client.getUserId()!,
                        skey: space1,
                        content: { via: [], canonical: true },
                        ts: Date.now(),
                    }),
                ]),
            );
            vi.mocked(client.getRoom(space1)!.currentState).maySendStateEvent.mockReturnValue(true);
            await run();

            expect(store.isRoomInSpace(space1, room1)).toBeTruthy();
            expect(store.isRoomInSpace(MetaSpace.Home, room1)).toBeFalsy();
        });

        it("never shows every room in Home", async () => {
            showAllRooms = true;
            mkSpace(space1, [room1]);
            mkRoom(room1);
            mkRoom(orphan1);
            await run();

            expect(store.allRoomsInHome).toBe(false);
            expect(store.isRoomInSpace(MetaSpace.Home, room1)).toBeFalsy();
            expect(store.isRoomInSpace(MetaSpace.Home, orphan1)).toBeTruthy();
        });
    });

    describe("addRoomToSpace", () => {
        it("says whether the Space's members can join the room, when the caller knows", async () => {
            mkSpace(space1);
            await run();
            const space = client.getRoom(space1)!;

            await store.addRoomToSpace(space, room1, ["example.org"], true, true);
            expect(client.sendStateEvent).toHaveBeenLastCalledWith(
                space1,
                EventType.SpaceChild,
                { "via": ["example.org"], "suggested": true, "io.aether.joinable": true },
                room1,
            );

            await store.addRoomToSpace(space, room1, ["example.org"]);
            expect(client.sendStateEvent).toHaveBeenLastCalledWith(
                space1,
                EventType.SpaceChild,
                { via: ["example.org"], suggested: false },
                room1,
            );
        });
    });
});
