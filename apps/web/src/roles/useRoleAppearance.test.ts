/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { EventType, type MatrixClient, MatrixEvent, Room } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import React from "react";
import { renderHook } from "test-utils-rtl";

import { roleAppearance, useRoleAppearance } from "./useRoleAppearance";
import MatrixClientContext from "../contexts/MatrixClientContext";
import { RoleStore } from "./RoleStore";

describe("roleAppearance", () => {
    afterEach(() => {
        RoleStore.instance.stop();
        vi.restoreAllMocks();
    });

    function setUp(): { client: MatrixClient; channel: Room } {
        const client = stubClient();
        const owner = client.getSafeUserId();
        const space = new Room("!space:example.org", client, owner);
        const channel = new Room("!channel:example.org", client, owner);
        const state = (type: string, key: string, content: object): MatrixEvent =>
            new MatrixEvent({ type, state_key: key, room_id: space.roomId, sender: owner, content });
        const role = (id: string, name: string, position: number, extra: object): MatrixEvent =>
            state("io.aether.role", id, { v: 1, name, position, permissions: [], ...extra });
        space.currentState.setStateEvents([
            state(EventType.RoomCreate, "", { type: "m.space" }),
            state(EventType.RoomPowerLevels, "", { users: { [owner]: 100 } }),
            state(EventType.SpaceChild, channel.roomId, { via: ["example.org"] }),
            role("top", "Top", 3, { icon: { emoji: "👑" } }),
            role("mid", "Mid", 2, { colours: { primary: "#3498db", secondary: "#9b59b6" } }),
            role("low", "Low", 1, { colours: { primary: "#e74c3c" } }),
            state("io.aether.role.member", "top:@ada:example.org", { v: 1 }),
            state("io.aether.role.member", "mid:@ada:example.org", { v: 1 }),
            state("io.aether.role.member", "low:@ada:example.org", { v: 1 }),
        ]);
        space.updateMyMembership("join");
        vi.mocked(client.getRoom).mockImplementation((id) =>
            id === space.roomId ? space : id === channel.roomId ? channel : null,
        );
        vi.mocked(client.getRooms).mockReturnValue([space, channel]);
        return { client, channel };
    }

    it("takes the colour of the highest coloured role and the icon of the highest role with one", () => {
        const { client, channel } = setUp();
        expect(roleAppearance(client, channel.roomId, "@ada:example.org")).toEqual({
            colours: { primary: "#3498db", secondary: "#9b59b6" },
            icon: { icon: { emoji: "👑" }, roleName: "Top" },
        });
    });

    it("shows nothing for people without roles, or outside servers", () => {
        const { client, channel } = setUp();
        expect(roleAppearance(client, channel.roomId, "@bob:example.org")).toBeUndefined();
        expect(roleAppearance(client, "!elsewhere:example.org", "@ada:example.org")).toBeUndefined();
    });

    it("shows a plain name rather than breaking it when roles can't be read", () => {
        const { client, channel } = setUp();
        vi.mocked(client.getRooms).mockImplementation(() => {
            throw new Error("No rooms yet");
        });
        const { result } = renderHook(() => useRoleAppearance(channel.roomId, "@ada:example.org"), {
            wrapper: ({ children }) => React.createElement(MatrixClientContext.Provider, { value: client }, children),
        });
        expect(result.current).toBeUndefined();
    });
});
