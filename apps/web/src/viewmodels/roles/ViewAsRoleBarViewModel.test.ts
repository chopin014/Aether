// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { ViewAsRoleBarViewModel } from "./ViewAsRoleBarViewModel";
import { RoleStore } from "../../roles/RoleStore";
import { ROLE_EVENT_TYPE } from "../../roles/roleEvents";
import { ViewAsRoleStore } from "../../roles/ViewAsRoleStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { SpaceSettingsTab } from "../../components/views/dialogs/SpaceSettingsDialog";

const OWNER = "@owner:test";
const SPACE = "!space:test";

describe("ViewAsRoleBarViewModel", () => {
    let client: MatrixClient;
    let space: Room;
    let vm: ViewAsRoleBarViewModel;
    let nextId = 0;

    function set(type: string, content: object, key = ""): void {
        const event = new MatrixEvent({ type, state_key: key, room_id: SPACE, sender: OWNER, content });
        event.event.event_id = `$${++nextId}`;
        space.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, space.currentState, null);
    }

    beforeEach(() => {
        client = stubClient();
        space = new Room(SPACE, client, OWNER);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id === SPACE ? space : null));
        RoleStore.instance.watch(client);
        set(EventType.RoomCreate, { room_version: "11", type: "m.space" });
        set(EventType.RoomPowerLevels, { users: { [OWNER]: 100 } });
        set(ROLE_EVENT_TYPE, { v: 1, name: "Mods", position: 2, colours: { primary: "#e67e22" } }, "mods");
        set(ROLE_EVENT_TYPE, { v: 1, name: "Raid Team", position: 1 }, "raid");
        ViewAsRoleStore.instance.start(SPACE, ["mods"]);
        vm = new ViewAsRoleBarViewModel({ space });
    });

    afterEach(() => {
        vm.dispose();
        ViewAsRoleStore.instance.stop();
        RoleStore.instance.stop();
        vi.restoreAllMocks();
    });

    it("lists the server's roles, marking the ones it is viewed as, and follows changes", () => {
        expect(vm.getSnapshot().roles).toEqual([
            { id: "mods", name: "Mods", colours: { primary: "#e67e22" }, selected: true },
            { id: "raid", name: "Raid Team", colours: undefined, selected: false },
        ]);
        vm.toggleRole("raid");
        expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual(["mods", "raid"]);
        vm.toggleRole("mods");
        expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual(["raid"]);
        expect(vm.getSnapshot().roles.map((role) => role.selected)).toEqual([false, true]);

        set(ROLE_EVENT_TYPE, { v: 1, name: "Raiders", position: 1 }, "raid");
        expect(vm.getSnapshot().roles[1].name).toBe("Raiders");
    });

    it("goes back to the Roles settings, or simply stops", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        vm.backToRoles();
        expect(ViewAsRoleStore.instance.current).toBeUndefined();
        expect(dispatch).toHaveBeenCalledWith({
            action: Action.OpenSpaceSettings,
            space,
            initialTabId: SpaceSettingsTab.ServerRoles,
        });

        ViewAsRoleStore.instance.start(SPACE, []);
        vm.exit();
        expect(ViewAsRoleStore.instance.current).toBeUndefined();
    });
});
