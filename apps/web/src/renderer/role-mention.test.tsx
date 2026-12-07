/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, render } from "test-utils-rtl";
import parse from "html-react-parser";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { sanitizeHtml } from "@element-hq/element-web-shared-utils";

import { stubClient } from "test-utils";
import { combineRenderers, roleMentionRenderer } from "./index";
import { sanitizeHtmlParams } from "../Linkify";
import { RoleStore } from "../roles/RoleStore";
import { ROLE_EVENT_TYPE } from "../roles/roleEvents";

const OWNER = "@owner:test";
const SPACE = "!space:test";
const TEXT = "!text:test";

describe("role mentions in messages", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let nextId = 0;

    function set(roomId: string, type: string, content: object, key = ""): void {
        const event = new MatrixEvent({ type, state_key: key, room_id: roomId, sender: OWNER, content });
        event.event.event_id = `$${++nextId}`;
        const room = rooms.get(roomId)!;
        room.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, room.currentState, null);
    }

    function makeRoom(roomId: string, space: boolean): Room {
        const room = new Room(roomId, client, OWNER);
        rooms.set(roomId, room);
        set(roomId, EventType.RoomCreate, { room_version: "11", ...(space ? { type: "m.space" } : {}) });
        set(roomId, EventType.RoomMember, { membership: "join" }, OWNER);
        room.updateMyMembership("join");
        return room;
    }

    /** A message's HTML as Aether shows it: sanitised, then with its role mentions drawn. */
    const show = (html: string): ReturnType<typeof render> =>
        render(
            <div>
                {parse(sanitizeHtml(html, sanitizeHtmlParams), {
                    replace: combineRenderers(roleMentionRenderer)({ isHtml: true, room: rooms.get(TEXT) }),
                })}
            </div>,
        );

    beforeEach(() => {
        client = stubClient();
        rooms = new Map();
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        RoleStore.instance.watch(client);
        makeRoom(SPACE, true);
        makeRoom(TEXT, false);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Raid Team", position: 1, colours: { primary: "#ff8800" } }, "raid");
    });

    afterEach(() => {
        RoleStore.instance.stop();
        vi.restoreAllMocks();
    });

    it("draws the role as it is now, in its colour, and follows changes to it", () => {
        const { container } = show('go <span data-aether-role="raid" onclick="x()">@Raiders</span>!');
        const pill = container.querySelector<HTMLElement>(".mx_RolePill")!;
        expect(pill.textContent).toBe("@Raid Team");
        expect(pill.style.getPropertyValue("--mx-role-colour")).toBe("#ff8800");
        expect(pill.getAttribute("onclick")).toBeNull();

        act(() => set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Raid Squad", position: 1 }, "raid"));
        expect(pill.textContent).toBe("@Raid Squad");
        expect(pill.style.getPropertyValue("--mx-role-colour")).toBe("");

        act(() => set(SPACE, ROLE_EVENT_TYPE, {}, "raid"));
        expect(container.textContent).toBe("go @Raiders!");
    });

    it("leaves a span naming no usable role as text", () => {
        const { container } = show(
            '<span data-aether-role="no such role">@x</span> <span data-aether-role="">@y</span>',
        );
        expect(container.querySelector(".mx_RolePill")).toBeNull();
        expect(container.textContent).toBe("@x @y");
    });
});
