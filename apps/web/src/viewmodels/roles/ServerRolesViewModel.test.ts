// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { ServerRolesViewModel } from "./ServerRolesViewModel";
import { RoleStore } from "../../roles/RoleStore";
import { CHANNEL_PERMISSIONS_EVENT_TYPE, ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "../../roles/roleEvents";
import { ViewAsRoleStore } from "../../roles/ViewAsRoleStore";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import DMRoomMap from "../../utils/DMRoomMap";

const OWNER = "@owner:test";
const MOD = "@mod:test";
const BOB = "@bob:test";
const SPACE = "!space:test";
const TEXT = "!text:test";
const STAFF = "!staff:test";

describe("ServerRolesViewModel", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let me: string;
    let vm: ServerRolesViewModel;
    let writes: Array<{ roomId: string; type: string; key: string; content: Record<string, unknown> }>;
    let nextId = 0;

    function set(roomId: string, type: string, content: object, key = "", sender = me): MatrixEvent {
        const event = new MatrixEvent({
            type,
            state_key: key,
            room_id: roomId,
            sender,
            content,
            event_id: `$${++nextId}`,
        });
        const room = rooms.get(roomId)!;
        room.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, room.currentState, null);
        return event;
    }

    function makeRoom(roomId: string, space: boolean, name: string): void {
        const room = new Room(roomId, client, me);
        rooms.set(roomId, room);
        set(roomId, EventType.RoomCreate, { room_version: "11", ...(space ? { type: "m.space" } : {}) }, "", OWNER);
        for (const user of [OWNER, MOD, BOB]) set(roomId, EventType.RoomMember, { membership: "join" }, user, user);
        set(
            roomId,
            EventType.RoomPowerLevels,
            { users: { [OWNER]: 100, [MOD]: 50 }, state_default: 50, kick: 50 },
            "",
            OWNER,
        );
        room.name = name;
        room.updateMyMembership("join");
    }

    function roleEvent(id: string, content: object, sender = OWNER): void {
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, ...content }, id, sender);
    }

    function give(roleId: string, userId: string, sender = OWNER): void {
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `${roleId}:${userId}`, sender);
    }

    function load(): void {
        vm = new ServerRolesViewModel({ client, space: rooms.get(SPACE)! });
    }

    const written = (type: string): typeof writes => writes.filter((w) => w.type === type);
    const levels = (roomId: string): Record<string, unknown> =>
        rooms.get(roomId)!.currentState.getStateEvents(EventType.RoomPowerLevels, "")!.getContent();

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        client = stubClient();
        me = OWNER;
        rooms = new Map();
        writes = [];
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        makeRoom(SPACE, true, "Server");
        makeRoom(TEXT, false, "general");
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT, OWNER);
        vi.spyOn(client, "sendStateEvent").mockImplementation(async (roomId, type, content, key = "") => {
            // As Synapse does: canonical JSON has no fractions.
            if (/\d\.\d/.test(JSON.stringify(content))) throw new Error("M_BAD_JSON: Bad JSON value: float");
            writes.push({ roomId, type, key, content: content as Record<string, unknown> });
            return { event_id: set(roomId, type, content as object, key).getId()! };
        });
    });

    afterEach(() => {
        vm?.dispose();
        ViewAsRoleStore.instance.stop();
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("offers to set up roles from today's power levels, keeping what everyone may do", async () => {
        load();
        expect(vm.getSnapshot()).toMatchObject({ canManage: true, canSetUp: true, roles: [] });
        expect(vm.getSnapshot().setupSummary[0]).toMatch(/Moderator/);

        vm.setUpRoles();
        await vi.waitFor(() => expect(vm.getSnapshot().busy).toBe(false));
        expect(vm.getSnapshot().canSetUp).toBe(false);
        expect(vm.getSnapshot().roles.map((r) => r.name)).toEqual(["Moderator"]);
        // The moderator keeps their level, now given by their role.
        expect((levels(TEXT).users as Record<string, number>)[MOD]).toBe(50);
        expect(levels(TEXT).kick).toBe(50);
        expect(vm.getSnapshot().status.outOfDate).toBe(0);
    });

    it("hides setup and management from people who can't manage roles", () => {
        me = BOB;
        load();
        expect(vm.getSnapshot()).toMatchObject({ canManage: false, canSetUp: false });
    });

    describe("with roles", () => {
        beforeEach(() => {
            roleEvent("everyone", { name: "", position: 0, permissions: ["send_messages", "connect"] });
            roleEvent("mod", { name: "Mod", position: 2, permissions: ["manage_roles", "kick_members"], hoist: true });
            roleEvent("helper", {
                name: "Helper",
                position: 1,
                permissions: ["pin_messages"],
                colours: { primary: "#2ecc71" },
            });
            give("mod", MOD);
        });

        it("lists roles highest first with their members", () => {
            load();
            expect(vm.getSnapshot().roles).toMatchObject([
                { id: "mod", name: "Mod", memberCount: 1, editable: true },
                { id: "helper", name: "Helper", memberCount: 0, colours: { primary: "#2ecc71" } },
            ]);
        });

        it("views the server as a role, leaving the settings for a channel the role can see", () => {
            // Viewing as a role follows the open server, so the server rail's store runs.
            DMRoomMap.makeShared(client);
            const closeSettings = vi.fn();
            vm = new ServerRolesViewModel({ client, space: rooms.get(SPACE)!, closeSettings });
            expect(vm.getSnapshot().roles.map((role) => role.viewable)).toEqual([true, true]);
            makeRoom(STAFF, false, "staff");
            set(SPACE, EventType.SpaceChild, { via: ["test"] }, STAFF, OWNER);
            set(
                STAFF,
                CHANNEL_PERMISSIONS_EVENT_TYPE,
                {
                    v: 1,
                    overwrites: [
                        { type: "role", id: "everyone", deny: ["view_channel"] },
                        { type: "role", id: "mod", allow: ["view_channel"] },
                    ],
                },
                "",
                OWNER,
            );
            vi.spyOn(SDKContextClass.instance.roomViewStore, "getRoomId").mockReturnValue(STAFF);
            // #staff comes first in the server's order, so a role that can't see it lands in #general.
            vi.spyOn(SDKContextClass.instance.spaceStore, "getChildRooms").mockReturnValue([
                rooms.get(STAFF)!,
                rooms.get(TEXT)!,
            ]);
            const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});

            // Helpers can't see #staff, which is open, so #general opens.
            vm.viewAsRole("helper");
            expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual(["helper"]);
            expect(closeSettings).toHaveBeenCalled();
            expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewRoom, room_id: TEXT }));

            // Mods can, so the channel stays open.
            dispatch.mockClear();
            vm.viewAsRole("mod");
            expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual(["mod"]);
            expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewRoom }));

            vm.viewAsRole("everyone");
            expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual([]);
        });

        it("asks to save first, as Discord does, before viewing the server as a role", () => {
            const closeSettings = vi.fn();
            vm = new ServerRolesViewModel({ client, space: rooms.get(SPACE)!, closeSettings });
            vm.openRole("helper");
            expect(vm.getSnapshot().editor?.viewable).toBe(true);
            vm.setName("Helpers");
            vm.viewAsRole("helper");
            expect(ViewAsRoleStore.instance.current).toBeUndefined();
            expect(closeSettings).not.toHaveBeenCalled();
            expect(vm.getSnapshot().editor?.nag).toBe(1);
        });

        it("lets people with Manage Roles but not Manage Server leave the server as it is", () => {
            me = MOD;
            load();
            expect(vm.getSnapshot().roles.map((role) => role.viewable)).toEqual([false, false]);
            vm.viewAsRole("helper");
            expect(ViewAsRoleStore.instance.current).toBeUndefined();
        });

        it("edits and saves a role, then carries it into the channels", async () => {
            load();
            vm.openRole("helper");
            expect(vm.getSnapshot().editor).toMatchObject({ roleId: "helper", tab: "display", dirty: false });
            vm.setName("Helpers");
            vm.setStyle("gradient");
            vm.togglePermission("kick_members", true);
            expect(vm.getSnapshot().editor).toMatchObject({
                dirty: true,
                style: "gradient",
                colours: { primary: "#9e6bff", secondary: "#9fc1ff" },
            });

            // Leaving with unsaved changes is refused, with a nudge.
            vm.closeEditor();
            expect(vm.getSnapshot().editor).toMatchObject({ roleId: "helper", nag: 1 });

            vm.save();
            await vi.waitFor(() => expect(vm.getSnapshot().status.progress).toBeUndefined());
            await vi.waitFor(() => expect(written(EventType.RoomPowerLevels).length).toBeGreaterThan(0));
            const saved = written(ROLE_EVENT_TYPE).at(-1)!;
            expect(saved).toMatchObject({ key: "helper", content: { name: "Helpers", position: 1 } });
            expect(saved.content.permissions).toEqual(expect.arrayContaining(["pin_messages", "kick_members"]));
            expect(vm.getSnapshot().editor).toMatchObject({ dirty: false, name: "Helpers" });

            vm.addMember(BOB);
            await vi.waitFor(() => expect((levels(TEXT).users as Record<string, number>)[BOB]).toBeGreaterThan(0));
            expect(written(ROLE_MEMBER_EVENT_TYPE).at(-1)).toMatchObject({ key: `helper:${BOB}`, content: { v: 1 } });
        });

        it("resets unsaved changes and refuses empty names", () => {
            load();
            vm.openRole("helper");
            vm.setName("  ");
            vm.save();
            expect(vm.getSnapshot().editor?.error).toBe("Give the role a name.");
            vm.reset();
            expect(vm.getSnapshot().editor).toMatchObject({ name: "Helper", dirty: false, error: undefined });
        });

        it("creates a role at the bottom and duplicates one just above it, in whole positions", async () => {
            load();
            vm.createRole();
            await vi.waitFor(() => expect(vm.getSnapshot().editor?.name).toBe("new role"));
            // Mod at 2 and Helper at 1 leave no whole number below Helper, so the roles are spread out first.
            expect(written(ROLE_EVENT_TYPE).map((w) => [w.key, w.content.position])).toEqual([
                ["mod", 300],
                ["helper", 200],
                [expect.any(String), 100],
            ]);
            expect(written(ROLE_EVENT_TYPE).at(-1)!.content).toMatchObject({ name: "new role", permissions: [] });
            // The moved roles keep everything else.
            expect(written(ROLE_EVENT_TYPE)[0].content).toMatchObject({ name: "Mod", hoist: true });
            expect(vm.getSnapshot().roles.map((r) => r.name)).toEqual(["Mod", "Helper", "new role"]);
            vm.closeEditor();

            writes = [];
            vm.duplicateRole("helper");
            await vi.waitFor(() => expect(written(ROLE_EVENT_TYPE).at(-1)?.content.name).toBe("Helper (copy)"));
            expect(written(ROLE_EVENT_TYPE)).toHaveLength(1);
            expect(written(ROLE_EVENT_TYPE)[0].content.position).toBe(250);
        });

        describe("when making room for a new role changes whose grants count", () => {
            beforeEach(async () => {
                // Alice, an admin, placed Ban above Mod after the moderator gave it to Bob, so the grant still counts.
                // It stops counting once an owner's move confirms the place.
                const alice = "@alice:test";
                roleEvent("admin", { name: "Admin", position: 4, permissions: ["administrator"] });
                give("admin", alice);
                roleEvent("ban", { name: "Ban", position: 3, permissions: ["ban_members"] }, alice);
                give("ban", BOB, MOD);
                load();
                vm.applyNow();
                await vi.waitFor(() => expect(levels(TEXT).users).toHaveProperty(BOB));
                await vi.waitFor(() => expect(vm.getSnapshot().status.progress).toBeUndefined());
            });

            it("brings the channels in line", async () => {
                vm.createRole();
                await vi.waitFor(() => expect(vm.getSnapshot().editor?.name).toBe("new role"));
                await vi.waitFor(() => expect(vm.getSnapshot().busy).toBe(false));
                expect(RoleStore.instance.rolesOf(rooms.get(SPACE)!).rolesOf(BOB)).toEqual([]);
                expect(levels(TEXT).users).not.toHaveProperty(BOB);
            });

            it("brings them in line even if the settings close meanwhile", async () => {
                vm.createRole();
                vm.dispose();
                await vi.waitFor(() => expect(levels(TEXT).users).not.toHaveProperty(BOB));
            });

            it("brings them in line even if the moves don't come back through sync in time", async () => {
                const send = vi.mocked(client.sendStateEvent).getMockImplementation()!;
                vi.mocked(client.sendStateEvent).mockImplementation(async (...args) =>
                    (args[1] as string) === ROLE_EVENT_TYPE ? { event_id: `$late${++nextId}` } : send(...args),
                );
                vm.createRole();
                await vi.advanceTimersByTimeAsync(11_000);
                await vi.waitFor(() => expect(vm.getSnapshot().busy).toBe(false));
                expect(levels(TEXT).users).not.toHaveProperty(BOB);
            });
        });

        it("moves only the dragged role when there is room above its new neighbour", async () => {
            load();
            vm.reorderRoles(["helper", "mod"]);
            await vi.waitFor(() => expect(written(ROLE_EVENT_TYPE)).toHaveLength(1));
            expect(written(ROLE_EVENT_TYPE)[0]).toMatchObject({
                key: "helper",
                content: { name: "Helper", position: 3 },
            });
        });

        it("spreads the roles out when a dragged role has no room between its new neighbours", async () => {
            roleEvent("vip", { name: "VIP", position: 3, permissions: [] });
            load();
            vm.reorderRoles(["mod", "helper", "vip"]);
            await vi.waitFor(() => expect(vm.getSnapshot().roles.map((r) => r.id)).toEqual(["mod", "helper", "vip"]));
            const positions = Object.fromEntries(written(ROLE_EVENT_TYPE).map((w) => [w.key, w.content.position]));
            expect(positions).toEqual({ mod: 300, helper: 200, vip: 100 });
        });

        it("brings the channels in line with the moves that went through when one is refused", async () => {
            give("helper", BOB);
            roleEvent("vip", { name: "VIP", position: 3, permissions: [] });
            load();
            vm.applyNow();
            await vi.waitFor(() => expect(levels(TEXT).users).toHaveProperty(BOB));
            await vi.waitFor(() => expect(vm.getSnapshot().status.progress).toBeUndefined());
            const users = (): Record<string, number> => levels(TEXT).users as Record<string, number>;
            expect(users()[MOD]).toBeGreaterThan(users()[BOB]);

            const send = vi.mocked(client.sendStateEvent).getMockImplementation()!;
            vi.mocked(client.sendStateEvent).mockImplementation(async (...args) => {
                if ((args[1] as string) === ROLE_EVENT_TYPE && args[3] === "mod") throw new Error("M_FORBIDDEN");
                return send(...args);
            });
            writes = [];
            // There is no room between VIP and Mod, so Helper moves up and Mod down, which is refused.
            vm.reorderRoles(["vip", "helper", "mod"]);
            await vi.waitFor(() => expect(vm.getSnapshot().busy).toBe(false));
            expect(written(ROLE_EVENT_TYPE).map((w) => w.key)).toEqual(["helper"]);
            expect(vm.getSnapshot().status.error).toBe(
                "The homeserver didn't accept the change. Check your connection and try again.",
            );
            // Helper now ranks above Mod, and the channel follows.
            expect(vm.getSnapshot().roles.map((r) => r.id)).toEqual(["vip", "helper", "mod"]);
            expect(users()[BOB]).toBeGreaterThan(users()[MOD]);
        });

        it("refuses a moderator's move that would take a permission away from the role", async () => {
            roleEvent("mod", { name: "Mod", position: 10, permissions: ["manage_roles", "kick_members"] });
            roleEvent("low", { name: "Low", position: 5, permissions: ["kick_members"] });
            me = MOD;
            load();
            // Helper grants Pin Messages, which the moderator doesn't have.
            vm.reorderRoles(["mod", "helper", "low"]);
            expect(vm.getSnapshot().status.error).toMatch(/^You can't move this role/);
            expect(written(ROLE_EVENT_TYPE)).toHaveLength(0);

            roleEvent("helper", { name: "Helper", position: 1, permissions: ["kick_members"] });
            vm.reorderRoles(["mod", "helper", "low"]);
            await vi.waitFor(() => expect(vm.getSnapshot().roles.map((r) => r.id)).toEqual(["mod", "helper", "low"]));
            expect(written(ROLE_EVENT_TYPE).map((w) => w.key)).toEqual(["helper"]);
        });

        it("deletes a role and closes its editor", async () => {
            load();
            vm.openRole("helper");
            vm.deleteRole("helper");
            await vi.waitFor(() => expect(vm.getSnapshot().roles.map((r) => r.id)).toEqual(["mod"]));
            expect(written(ROLE_EVENT_TYPE).at(-1)).toMatchObject({ key: "helper", content: {} });
            expect(vm.getSnapshot().editor).toBeUndefined();
        });

        it("limits a moderator to roles below their own and permissions they hold", async () => {
            me = MOD;
            load();
            expect(vm.getSnapshot()).toMatchObject({ canManage: true, canSetUp: false });
            expect(vm.getSnapshot().roles.map((r) => r.editable)).toEqual([false, true]);

            vm.openRole("mod");
            expect(vm.getSnapshot().editor?.lockedReason).toBe("You can only edit roles below your highest role.");
            vm.setName("Boss");
            expect(vm.getSnapshot().editor?.dirty).toBe(false);
            vm.openRole("helper");
            const permissions = vm.getSnapshot().editor!.permissionGroups.flatMap((g) => g.permissions);
            expect(permissions.find((p) => p.id === "kick_members")).toMatchObject({ lockedReason: undefined });
            expect(permissions.find((p) => p.id === "ban_members")?.lockedReason).toBe(
                "You can only grant or remove permissions you have yourself.",
            );
            vm.togglePermission("ban_members", true);
            expect(vm.getSnapshot().editor?.dirty).toBe(false);

            // Lifting a role above their own is refused without writing anything.
            vm.reorderRoles(["helper", "mod"]);
            expect(vm.getSnapshot().status.error).toBe("You can only move roles below your highest role.");
            expect(written(ROLE_EVENT_TYPE)).toHaveLength(0);
        });

        it("reports channels whose levels don't match the roles and brings them up to date", async () => {
            load();
            await vi.advanceTimersByTimeAsync(600);
            // The roles were written straight to state, so the channels still have their old levels.
            expect(vm.getSnapshot().status.outOfDate).toBeGreaterThan(0);
            vm.applyNow();
            await vi.waitFor(() => expect(written(EventType.RoomPowerLevels).length).toBeGreaterThan(0));
            await vi.advanceTimersByTimeAsync(600);
            expect(vm.getSnapshot().status).toMatchObject({ outOfDate: 0, error: undefined, progress: undefined });
        });

        it("tells the user about channels whose levels they can't change, and leaves them out of the count", async () => {
            // Only owners may change the channel's levels.
            set(
                TEXT,
                EventType.RoomPowerLevels,
                {
                    users: { [OWNER]: 100, [MOD]: 50 },
                    state_default: 50,
                    kick: 50,
                    events: { [EventType.RoomPowerLevels]: 100 },
                },
                "",
                OWNER,
            );
            me = MOD;
            load();
            await vi.advanceTimersByTimeAsync(600);
            expect(vm.getSnapshot().status.notes).toContain(
                "general: you can't change permissions in this channel. Ask an owner to update the roles.",
            );
            vm.applyNow();
            await vi.advanceTimersByTimeAsync(600);
            expect(written(EventType.RoomPowerLevels).filter((w) => w.roomId === TEXT)).toEqual([]);
        });

        it("checks role icons before uploading them", async () => {
            load();
            vm.openRole("helper");
            vm.uploadIcon(new File(["x"], "icon.txt", { type: "text/plain" }));
            expect(vm.getSnapshot().editor?.error).toBe("Role icons must be images.");
            vm.uploadIcon(new File([new Uint8Array(300 * 1024)], "big.png", { type: "image/png" }));
            expect(vm.getSnapshot().editor?.error).toBe("Role icons must be smaller than 256 KB.");
            vi.spyOn(client, "uploadContent").mockResolvedValue({ content_uri: "mxc://test/icon" });
            vm.uploadIcon(new File(["png"], "icon.png", { type: "image/png" }));
            await vi.waitFor(() => expect(vm.getSnapshot().editor?.icon).toBeDefined());
            expect(vm.getSnapshot().editor?.dirty).toBe(true);
            vm.setEmojiIcon("🛡️");
            expect(vm.getSnapshot().editor?.icon).toEqual({ emoji: "🛡️" });
        });
    });
});
