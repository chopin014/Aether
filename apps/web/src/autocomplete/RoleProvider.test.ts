// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type React from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { stubClient, mkStubRoom } from "test-utils";
import RoleProvider from "./RoleProvider";
import { type PillCompletion } from "./Components";
import SettingsStore from "../settings/SettingsStore";
import { mentionableRoles } from "../roles/roleMentions";
import { type Role } from "../roles/roleEvents";

vi.mock("../roles/roleMentions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../roles/roleMentions")>()),
    mentionableRoles: vi.fn(),
}));

const role = (id: string, name: string, colour?: string): Role => ({
    id,
    name,
    position: 1,
    colours: colour ? { primary: colour } : undefined,
    hoist: false,
    mentionable: true,
    permissions: new Set(),
    unknownPermissions: [],
});

describe("RoleProvider", () => {
    let room: Room;
    let desktopShell: boolean;
    let richTextEditor: boolean;

    const complete = (text: string): ReturnType<RoleProvider["getCompletions"]> =>
        new RoleProvider(room).getCompletions(text, { beginning: true, start: text.length, end: text.length });

    beforeEach(() => {
        const client = stubClient();
        room = mkStubRoom("!text:test", "text", client);
        desktopShell = true;
        richTextEditor = false;
        vi.spyOn(SettingsStore, "getValue").mockImplementation(
            (name) =>
                (name === "feature_desktop_shell" && desktopShell) ||
                (name === "feature_wysiwyg_composer" && richTextEditor),
        );
        vi.mocked(mentionableRoles).mockReturnValue([
            { role: role("mods", "Mods", "#ff0000"), notifies: 1 },
            { role: role("raid", "Raid Team"), notifies: 3 },
        ]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("lists the roles the user may notify for a lone @, and narrows them by name", async () => {
        const all = await complete("@");
        expect(all.map((c) => [c.completion, c.completionId, c.type])).toEqual([
            ["@Mods", "mods", "role"],
            ["@Raid Team", "raid", "role"],
        ]);
        // As in Discord: "@Name" in the role's colours, then what mentioning it does.
        const { title, description } = (
            all[0].component as React.ReactElement<React.ComponentProps<typeof PillCompletion>>
        ).props;
        expect((title as React.ReactElement).props).toMatchObject({
            colours: { primary: "#ff0000" },
            children: "@Mods",
        });
        expect(description).toBe("Notify users with this role who have permission to view this channel.");

        const narrowed = await complete("@tea");
        expect(narrowed.map((c) => c.completionId)).toEqual(["raid"]);
        expect(narrowed[0].completion).toBe("@Raid Team");
        expect(await complete("hello")).toEqual([]);
    });

    it("suggests nothing outside the desktop shell, whose servers have roles", async () => {
        desktopShell = false;
        expect(await complete("@")).toEqual([]);
    });

    it("suggests nothing to the rich text editor, which can't send a role mention", async () => {
        richTextEditor = true;
        expect(await complete("@")).toEqual([]);
    });
});
