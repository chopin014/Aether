/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "test-utils-rtl";
import * as TestUtils from "test-utils";
import { type MatrixClient, Room, RoomMember } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import MatrixClientContext from "../../../contexts/MatrixClientContext";
import { SDKContext } from "../../../contexts/SDKContext";
import { SDKContextClass } from "../../../contexts/SDKContextClass";
import { setActivitySource } from "../../../activities/presence/currentActivitySource";
import { InMemoryActivitySource } from "../../../activities/presence/InMemoryActivitySource";
import { buildDemoGames, buildDemoRecent } from "../../../activities/presence/demoActivities";
import { ActivityKind, type UserActivity } from "../../../activities/presence/UserActivity";
import { VoiceActivityIndex } from "../../../profile/voiceActivity";
import SettingsStore from "../../../settings/SettingsStore";
import { profileGames, UserActivitySlot, useHideActivityMenuItem } from "./UserActivitySlot";
import { ProfileGamesSlot } from "./ProfileGamesSlot";
import { RichProfileStore } from "../../../profile/RichProfileStore";
import { EMPTY_RICH_PROFILE, RICH_PROFILE_FIELD } from "../../../profile/richProfile";
import { MemberListActivitySection } from "./MemberListActivitySection";
import { ActiveNowSection } from "./ActiveNowSection";
import { ActivityPrivacySettings } from "../settings/tabs/user/ActivityPrivacySettings";
import { RegisteredGamesSettings } from "../settings/tabs/user/RegisteredGamesSettings";

function activity(name: string): UserActivity {
    return {
        id: name,
        kind: ActivityKind.Playing,
        name,
        startedAt: Date.now() - 60_000,
        origin: "detected",
        join: { kind: "ask" },
        updatedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
    };
}

describe("activity components", () => {
    let client: MatrixClient;
    let source: InMemoryActivitySource;

    beforeEach(() => {
        client = TestUtils.stubClient();
        source = new InMemoryActivitySource();
        setActivitySource(source);
    });

    afterEach(() => {
        setActivitySource(undefined);
        vi.restoreAllMocks();
    });

    function wrap(node: React.ReactNode): React.ReactElement {
        return (
            <MatrixClientContext.Provider value={client}>
                <SDKContext.Provider value={SDKContextClass.instance}>{node}</SDKContext.Provider>
            </MatrixClientContext.Provider>
        );
    }

    describe("UserActivitySlot", () => {
        it("shows someone's game and asks to join through a message", async () => {
            source.setActivities("@ana:x", [activity("VALORANT")]);
            const message = vi.fn();
            const onHasContent = vi.fn();
            render(
                <UserActivitySlot
                    client={client}
                    userId="@ana:x"
                    displayName="Ana"
                    variant="popout"
                    message={message}
                    onHasContent={onHasContent}
                />,
            );
            expect(screen.getByText("VALORANT")).toBeInTheDocument();
            expect(onHasContent).toHaveBeenLastCalledWith(true);
            screen.getByRole("button", { name: "Ask to join" }).click();
            expect(message).toHaveBeenCalledWith(expect.stringContaining("VALORANT"));
        });

        it("reports when the full profile has nothing to show", () => {
            const onHasContent = vi.fn();
            render(
                <UserActivitySlot
                    client={client}
                    userId="@ana:x"
                    displayName="Ana"
                    variant="profile"
                    message={vi.fn()}
                    onHasContent={onHasContent}
                />,
            );
            expect(onHasContent).toHaveBeenLastCalledWith(false);
            act(() => source.setRecent("@ana:x", buildDemoRecent(Date.now())));
            expect(onHasContent).toHaveBeenLastCalledWith(true);
            expect(screen.getByText("Recent activity")).toBeInTheDocument();
        });
    });

    describe("ProfileGamesSlot", () => {
        it("shows the games on someone's board and reports when there are some", () => {
            const store = RichProfileStore.forClient(client);
            const onHasContent = vi.fn();
            render(<ProfileGamesSlot client={client} userId="@ana:x" onHasContent={onHasContent} />);
            expect(onHasContent).toHaveBeenLastCalledWith(false);
            act(() =>
                store.set("@ana:x", {
                    [RICH_PROFILE_FIELD]: { favourite_game: { name: "Hades", comment: "One more run" } },
                }),
            );
            expect(onHasContent).toHaveBeenLastCalledWith(true);
            expect(screen.getByRole("region", { name: "Favourite game" })).toBeInTheDocument();
            expect(screen.getByText("One more run")).toBeInTheDocument();
        });

        it("puts the favourite first in the popout strip, each game once", () => {
            expect(
                profileGames({
                    ...EMPTY_RICH_PROFILE,
                    favouriteGame: { name: "Hades", id: "Q1" },
                    games: [{ name: "Celeste" }, { name: "Hades", id: "Q1" }],
                })?.map((g) => g.name),
            ).toEqual(["Hades", "Celeste"]);
            expect(profileGames(EMPTY_RICH_PROFILE)).toBeUndefined();
        });
    });

    describe("useHideActivityMenuItem", () => {
        function Probe({ userId, enabled }: { userId: string; enabled: boolean }): React.ReactElement {
            const item = useHideActivityMenuItem(client, userId, "Ana", enabled);
            return item ? (
                <button type="button" onClick={item.onSelect}>
                    {item.label}
                </button>
            ) : (
                <span>none</span>
            );
        }

        it("hides the viewer's activity from someone and shows it again", () => {
            render(<Probe userId="@ana:x" enabled />);
            act(() => screen.getByRole("button", { name: "Hide my activity from Ana" }).click());
            expect(source.getPrivacy().hiddenFrom).toEqual(["@ana:x"]);
            act(() => screen.getByRole("button", { name: "Show my activity to Ana" }).click());
            expect(source.getPrivacy().hiddenFrom).toEqual([]);
        });

        it("offers nothing on your own profile or with the feature off", () => {
            const { unmount } = render(<Probe userId={client.getSafeUserId()} enabled />);
            expect(screen.getByText("none")).toBeInTheDocument();
            unmount();
            render(<Probe userId="@ana:x" enabled={false} />);
            expect(screen.getByText("none")).toBeInTheDocument();
        });
    });

    describe("MemberListActivitySection", () => {
        it("groups the channel's members by what they are doing", () => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(((name: string) =>
                name === "Activities.memberListHiddenSpaces"
                    ? []
                    : name === "Activities.memberListCollapsed") as never);
            const room = new Room("!room:x", client, client.getSafeUserId());
            vi.spyOn(room, "getMember").mockImplementation((id) =>
                id === "@ana:x" || id === "@bob:x"
                    ? Object.assign(new RoomMember(room.roomId, id), { membership: KnownMembership.Join })
                    : null,
            );
            vi.mocked(client.getRoom).mockReturnValue(room);
            source.setActivities("@ana:x", [activity("Deep Rock Galactic")]);
            source.setActivities("@bob:x", [activity("Deep Rock Galactic")]);
            render(wrap(<MemberListActivitySection roomId="!room:x" />));
            expect(screen.getByRole("heading", { name: "Activity — 2" })).toBeInTheDocument();
            expect(screen.getByText("2 people")).toBeInTheDocument();
        });

        it("renders nothing for an unknown room", () => {
            vi.mocked(client.getRoom).mockReturnValue(null);
            const { container } = render(wrap(<MemberListActivitySection roomId="!gone:x" />));
            expect(container).toBeEmptyDOMElement();
        });
    });

    describe("ActiveNowSection", () => {
        it("says it is quiet when no friend is doing anything", () => {
            vi.spyOn(VoiceActivityIndex.instance, "roomOf").mockReturnValue(undefined);
            render(wrap(<ActiveNowSection />));
            expect(screen.getByText("It's quiet for now…")).toBeInTheDocument();
        });
    });

    describe("settings tabs", () => {
        it("shows the activity privacy page with a preview", () => {
            vi.spyOn(SDKContextClass.instance.spaceStore, "spacePanelSpaces", "get").mockReturnValue([]);
            render(wrap(<ActivityPrivacySettings />));
            expect(screen.getByRole("switch", { name: "Share my activity" })).toBeChecked();
            expect(screen.getByText("Deep Rock Galactic")).toBeInTheDocument();
        });

        it("shows the registered games page", () => {
            const { games } = buildDemoGames(Date.now());
            source.setRegisteredGames(games);
            render(wrap(<RegisteredGamesSettings />));
            expect(screen.getByText("Counter-Strike 2")).toBeInTheDocument();
        });
    });
});
