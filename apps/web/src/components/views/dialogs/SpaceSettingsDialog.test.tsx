// @vitest-environment happy-dom
/*
Copyright 2026 chopin014

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "test-utils-rtl";
import userEvent from "@testing-library/user-event";
import { EventType, JoinRule, type MatrixClient, MatrixEvent, Room, Visibility } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import SpaceSettingsDialog from "./SpaceSettingsDialog";
import DMRoomMap from "../../../utils/DMRoomMap";
import { SlidingSyncManager } from "../../../SlidingSyncManager";

describe("<SpaceSettingsDialog />", () => {
    let client: MatrixClient;
    let space: Room;

    beforeEach(() => {
        client = stubClient();
        vi.spyOn(DMRoomMap, "shared").mockReturnValue({ getUserIdForRoomId: vi.fn() } as unknown as DMRoomMap);
        space = new Room("!server:example.org", client, client.getSafeUserId());
        space.name = "Garden";
    });

    it("keeps the Space subscribed while its settings are open", async () => {
        // Under sliding sync, a Space nobody has looked at has only what the server rail shows.
        const holds: string[] = [];
        vi.spyOn(SlidingSyncManager.instance, "holdRoom").mockImplementation((roomId) => {
            holds.push(roomId);
            return () => holds.splice(holds.indexOf(roomId), 1);
        });
        const { unmount } = render(<SpaceSettingsDialog matrixClient={client} space={space} onFinished={vi.fn()} />);
        await screen.findByText("Settings - Garden");
        expect(holds).toEqual(["!server:example.org"]);

        unmount();
        expect(holds).toEqual([]);
    });

    describe("Discovery", () => {
        const state = (type: string, content: object): MatrixEvent =>
            new MatrixEvent({ type, state_key: "", room_id: space.roomId, sender: "@userId:matrix.org", content });

        beforeEach(() => {
            vi.mocked(client.getRoomDirectoryVisibility).mockResolvedValue({ visibility: Visibility.Public });
        });

        it("shows the tab for a public server and opens General to add what is missing", async () => {
            space.currentState.setStateEvents([state(EventType.RoomJoinRules, { join_rule: JoinRule.Public })]);
            render(<SpaceSettingsDialog matrixClient={client} space={space} onFinished={vi.fn()} />);

            await userEvent.click(screen.getByRole("tab", { name: "Discovery" }));
            expect(await screen.findByText("Listed in matrix.org’s directory")).toBeInTheDocument();

            await userEvent.click(screen.getByRole("button", { name: "Add icon" }));
            expect(screen.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
        });

        it("hides the tab from people who may not list the server", () => {
            space.currentState.setStateEvents([
                state(EventType.RoomJoinRules, { join_rule: JoinRule.Public }),
                state(EventType.RoomPowerLevels, { users: { "@userId:matrix.org": 0 }, state_default: 50 }),
            ]);
            render(<SpaceSettingsDialog matrixClient={client} space={space} onFinished={vi.fn()} />);
            expect(screen.queryByRole("tab", { name: "Discovery" })).not.toBeInTheDocument();
        });

        it("hides the tab once the server is no longer public", async () => {
            space.currentState.setStateEvents([state(EventType.RoomJoinRules, { join_rule: JoinRule.Public })]);
            render(<SpaceSettingsDialog matrixClient={client} space={space} onFinished={vi.fn()} />);
            await userEvent.click(screen.getByRole("tab", { name: "Discovery" }));

            act(() => {
                space.currentState.setStateEvents([state(EventType.RoomJoinRules, { join_rule: JoinRule.Invite })]);
            });
            expect(screen.queryByRole("tab", { name: "Discovery" })).not.toBeInTheDocument();
            expect(screen.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
        });
    });
});
