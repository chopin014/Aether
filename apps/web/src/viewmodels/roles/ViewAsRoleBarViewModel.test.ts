// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { ViewAsRoleBarViewModel } from "./ViewAsRoleBarViewModel";
import { RoleStore } from "../../roles/RoleStore";
import { ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "../../roles/roleEvents";
import { ViewAsRoleStore } from "../../roles/ViewAsRoleStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { SpaceSettingsTab } from "../../components/views/dialogs/SpaceSettingsDialog";

const OWNER = "@owner:test";
const ADMIN = "@admin:test";
const SPACE = "!space:test";

describe("ViewAsRoleBarViewModel", () => {
    let client: MatrixClient;
    let space: Room;
    let vm: ViewAsRoleBarViewModel;
    let me: string;
    let nextId = 0;

    function set(type: string, content: object, key = ""): void {
        const event = new MatrixEvent({ type, state_key: key, room_id: SPACE, sender: OWNER, content });
        event.event.event_id = `$${++nextId}`;
        space.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, space.currentState, null);
    }

    beforeEach(() => {
        client = stubClient();
        me = OWNER;
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        space = new Room(SPACE, client, OWNER);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id === SPACE ? space : null));
        RoleStore.instance.watch(client);
        set(EventType.RoomCreate, { room_version: "11", type: "m.space" });
        set(EventType.RoomPowerLevels, { users: { [OWNER]: 100 } });
        const admins = { v: 1, name: "Admins", position: 3, permissions: ["manage_server", "manage_roles"] };
        set(ROLE_EVENT_TYPE, admins, "admins");
        set(ROLE_EVENT_TYPE, { v: 1, name: "Mods", position: 2, colours: { primary: "#e67e22" } }, "mods");
        set(ROLE_EVENT_TYPE, { v: 1, name: "Raid Team", position: 1 }, "raid");
        set(ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `admins:${ADMIN}`);
        ViewAsRoleStore.instance.start(SPACE, ["mods"]);
    });

    afterEach(() => {
        vm.dispose();
        ViewAsRoleStore.instance.stop();
        RoleStore.instance.stop();
        vi.restoreAllMocks();
    });

    it("counts the roles viewed as, lists the ones to pick from, and follows changes", () => {
        vm = new ViewAsRoleBarViewModel({ client, space });
        expect(vm.getSnapshot()).toEqual({
            viewingCount: 1,
            roles: [
                { id: "admins", name: "Admins", colours: undefined, selected: false },
                { id: "mods", name: "Mods", colours: { primary: "#e67e22" }, selected: true },
                { id: "raid", name: "Raid Team", colours: undefined, selected: false },
            ],
            canChangeRoles: true,
        });
        vm.toggleRole("raid");
        expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual(["mods", "raid"]);
        vm.toggleRole("mods");
        expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual(["raid"]);
        expect(vm.getSnapshot().viewingCount).toBe(1);
        expect(vm.getSnapshot().roles.map((role) => role.selected)).toEqual([false, false, true]);

        set(ROLE_EVENT_TYPE, { v: 1, name: "Raiders", position: 1 }, "raid");
        expect(vm.getSnapshot().roles[2].name).toBe("Raiders");
    });

    it("offers others only their highest role and the ones below it, as Discord does", () => {
        me = ADMIN;
        vm = new ViewAsRoleBarViewModel({ client, space });
        set(ROLE_EVENT_TYPE, { v: 1, name: "Owners", position: 4 }, "owners");
        expect(vm.getSnapshot().roles.map((role) => role.id)).toEqual(["admins", "mods", "raid"]);

        // Without Manage Server they may no longer change the roles.
        set(ROLE_EVENT_TYPE, { v: 1, name: "Admins", position: 3, permissions: ["manage_roles"] }, "admins");
        expect(vm.getSnapshot().canChangeRoles).toBe(false);
    });

    it("drops a deleted role from the roles viewed as", () => {
        vm = new ViewAsRoleBarViewModel({ client, space });
        set(ROLE_EVENT_TYPE, {}, "mods");
        expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual([]);
        expect(vm.getSnapshot().viewingCount).toBe(0);
    });

    it("goes back to the Roles settings, or simply stops", () => {
        vm = new ViewAsRoleBarViewModel({ client, space });
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        vm.backToRoles();
        expect(ViewAsRoleStore.instance.current).toBeUndefined();
        expect(dispatch).toHaveBeenCalledWith({
            action: Action.OpenSpaceSettings,
            space,
            initialTabId: SpaceSettingsTab.ServerRoles,
        });

        ViewAsRoleStore.instance.start(SPACE, []);
        vm.disable();
        expect(ViewAsRoleStore.instance.current).toBeUndefined();
    });
});
