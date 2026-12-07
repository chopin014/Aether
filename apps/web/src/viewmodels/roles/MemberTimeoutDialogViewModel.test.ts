/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixError, MatrixEvent, Room, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { MemberTimeoutDialogViewModel } from "./MemberTimeoutDialogViewModel";
import { RoleStore } from "../../roles/RoleStore";

const OWNER = "@owner:test";
const BOB = "@bob:test";

describe("MemberTimeoutDialogViewModel", () => {
    let client: MatrixClient;
    let space: Room;
    let me: string;
    let onFinished: () => void;

    beforeEach(() => {
        vi.useFakeTimers({ now: 1_000_000, shouldAdvanceTime: true });
        client = stubClient();
        me = OWNER;
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        space = new Room("!space:test", client, OWNER);
        const state = (type: string, key: string, content: object): MatrixEvent =>
            new MatrixEvent({ type, state_key: key, room_id: space.roomId, sender: OWNER, content });
        space.currentState.setStateEvents([
            state(EventType.RoomPowerLevels, "", { users: { [OWNER]: 100 } }),
            state("io.aether.role", "mod", { v: 1, name: "Mod", position: 1, permissions: [] }),
        ]);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id === space.roomId ? space : null));
        vi.spyOn(client, "getRooms").mockReturnValue([space]);
        vi.spyOn(client, "sendStateEvent").mockImplementation(async (roomId, type, content, key = "") => {
            const event = new MatrixEvent({
                type,
                state_key: key,
                room_id: roomId,
                sender: me,
                content,
                event_id: `$${type}${key}`,
            });
            space.currentState.setStateEvents([event]);
            return { event_id: event.getId()! };
        });
        onFinished = vi.fn();
    });

    afterEach(() => {
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const create = (): MemberTimeoutDialogViewModel =>
        new MemberTimeoutDialogViewModel({ client, server: space, userId: BOB, onFinished });

    it("records a timeout of the chosen length with its reason, then closes", async () => {
        const vm = create();
        vm.setDuration("1h");
        vm.setReason("  Spamming  ");
        vm.submit();
        await vi.waitFor(() => expect(onFinished).toHaveBeenCalled());
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            space.roomId,
            "io.aether.member.timeout",
            { v: 1, until: 1_000_000 + 60 * 60_000, reason: "Spamming" },
            BOB,
        );
    });

    it("refuses when the user may not time this member out", () => {
        me = BOB;
        const vm = create();
        vm.submit();
        expect(vm.getSnapshot().error).toMatch(/only time out members below your highest role/);
        expect(client.sendStateEvent).not.toHaveBeenCalled();
    });

    it("stays open and says so when the homeserver refuses", async () => {
        vi.mocked(client.sendStateEvent).mockRejectedValue(new MatrixError({ errcode: "M_FORBIDDEN" }, 403));
        const vm = create();
        vm.submit();
        await vi.waitFor(() => expect(vm.getSnapshot().busy).toBe(false));
        expect(vm.getSnapshot().error).toMatch(/Couldn't time this member out/);
        expect(onFinished).not.toHaveBeenCalled();
    });
});
