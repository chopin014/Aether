/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import EventEmitter from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient, type Room, type RoomMember } from "matrix-js-sdk/src/matrix";

import { DmOngoingCallViewModel } from "./DmOngoingCallViewModel";
import { CallEvent } from "../../models/Call";
import { type CallStore, CallStoreEvent } from "../../stores/CallStore";
import { Action } from "../../dispatcher/actions";
import { type MatrixDispatcher } from "../../dispatcher/dispatcher";

const ROOM = "!dm:example.org";

const member = (userId: string, name: string): RoomMember =>
    ({ userId, name, getMxcAvatarUrl: () => undefined }) as unknown as RoomMember;

describe("DmOngoingCallViewModel", () => {
    const client = { getUserId: () => "@me:example.org" } as unknown as MatrixClient;
    const room = { roomId: ROOM } as Room;
    let vm: DmOngoingCallViewModel | undefined;

    const makeCall = (people: RoomMember[]) =>
        Object.assign(new EventEmitter(), {
            connected: false,
            participants: new Map(people.map((p) => [p, new Set(["DEVICE"])])),
        });

    afterEach(() => vm?.dispose());

    it("shows the people in a call the user is not in, follows them, and hides while this device is in it", () => {
        const store = Object.assign(new EventEmitter(), { getCall: vi.fn() }) as unknown as CallStore;
        const call = makeCall([member("@pon:example.org", "Pon"), member("@me:example.org", "Me")]);
        vi.mocked(store.getCall).mockReturnValue(call as never);
        vm = new DmOngoingCallViewModel({ client, room, callStore: store });
        expect(vm.getSnapshot().people).toEqual([
            { userId: "@pon:example.org", displayName: "Pon", avatarUrl: undefined, initialLetter: "P" },
        ]);

        call.participants = new Map();
        call.emit(CallEvent.Participants);
        expect(vm.getSnapshot().people).toEqual([]);

        call.participants = new Map([[member("@pon:example.org", "Pon"), new Set(["D"])]]);
        call.connected = true;
        store.emit(CallStoreEvent.ConnectedCalls);
        expect(vm.getSnapshot().people).toEqual([]);
    });

    it("follows the call that starts in the room, and joins it with or without video", () => {
        const store = Object.assign(new EventEmitter(), {
            getCall: vi.fn().mockReturnValue(null),
        }) as unknown as CallStore;
        const dispatcher = { dispatch: vi.fn() } as unknown as MatrixDispatcher;
        vm = new DmOngoingCallViewModel({ client, room, callStore: store, dispatcher });
        expect(vm.getSnapshot().people).toEqual([]);

        store.emit(CallStoreEvent.Call, makeCall([member("@other:example.org", "Other")]), "!elsewhere:example.org");
        expect(vm.getSnapshot().people).toEqual([]);
        store.emit(CallStoreEvent.Call, makeCall([member("@pon:example.org", "Pon")]), ROOM);
        expect(vm.getSnapshot().people.map((p) => p.userId)).toEqual(["@pon:example.org"]);

        vm.joinVoice();
        expect(dispatcher.dispatch).toHaveBeenLastCalledWith(
            expect.objectContaining({
                action: Action.ViewRoom,
                room_id: ROOM,
                view_call: true,
                skipLobby: true,
                voiceOnly: true,
            }),
        );
        vm.joinVideo();
        expect(dispatcher.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ voiceOnly: false }));

        vm.dispose();
        vm = undefined;
        expect(store.listenerCount(CallStoreEvent.Call)).toBe(0);
    });
});
