// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, fireEvent, render, screen, within } from "test-utils-rtl";
import parse from "html-react-parser";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { sanitizeHtml } from "@element-hq/element-web-shared-utils";

import { stubClient } from "test-utils";
import { combineRenderers, roleMentionRenderer } from "./index";
import { sanitizeHtmlParams } from "../Linkify";
import { RoleStore } from "../roles/RoleStore";
import { ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "../roles/roleEvents";

const OWNER = "@owner:test";
const ALICE = "@alice:test";
const BOB = "@bob:test";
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

        // Deleted, it is plain text, as on Discord, with the name it was sent with.
        act(() => set(SPACE, ROLE_EVENT_TYPE, {}, "raid"));
        expect(container.textContent).toBe("go @Raiders!");
        expect(container.querySelector(".mx_RolePill")).toBeNull();
    });

    it("opens the role's members when clicked, as Discord's role popout", () => {
        // The owner's grants count once the power levels say who owns the server.
        set(SPACE, EventType.RoomPowerLevels, { users: { [OWNER]: 100 } });
        for (const [userId, name] of [
            [BOB, "Bob"],
            [ALICE, "Alice"],
        ]) {
            set(SPACE, EventType.RoomMember, { membership: "join", displayname: name }, userId);
            set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `raid:${userId}`);
        }
        const { container } = show('<span data-aether-role="raid">@Raid Team</span>');
        const pill = within(container).getByRole("button", { name: "@Raid Team" });
        fireEvent.click(pill);
        const popout = screen.getByRole("dialog", { name: "Raid Team — 2" });
        expect(within(popout).getByRole("heading").textContent).toBe("Raid Team — 2");
        expect(
            within(popout)
                .getAllByRole("option")
                .map((row) => row.textContent),
        ).toEqual([expect.stringContaining("Alice"), expect.stringContaining("Bob")]);
        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("leaves a span naming no usable role as text", () => {
        const { container } = show(
            '<span data-aether-role="no such role">@x</span> <span data-aether-role="">@y</span>',
        );
        expect(container.querySelector(".mx_RolePill")).toBeNull();
        expect(container.textContent).toBe("@x @y");
    });
});
