/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ProfileGamesView, type ProfileGameCard, type ProfileGamesViewSnapshot } from "./ProfileGamesView";
import { toggleProfileGameTag } from "./profileGameTags";
import { MockViewModel } from "../../core/viewmodel";

const game = (name: string, extra: Partial<ProfileGameCard> = {}): ProfileGameCard => ({ key: name, name, ...extra });

function renderGames(snapshot: Partial<ProfileGamesViewSnapshot>): void {
    const vm = new MockViewModel<ProfileGamesViewSnapshot>({ rotation: [], liked: [], wantToPlay: [], ...snapshot });
    render(<ProfileGamesView vm={vm} />);
}

describe("ProfileGamesView", () => {
    it("shows nothing when no game is set", () => {
        const { container } = render(
            <ProfileGamesView vm={new MockViewModel({ rotation: [], liked: [], wantToPlay: [] })} />,
        );
        expect(container).toBeEmptyDOMElement();
    });

    it("shows the favourite game with its comment and tags", () => {
        renderGames({
            favourite: game("Factorio", {
                coverUrl: "https://example.org/c.jpg",
                comment: "The factory must grow",
                tags: ["expert", "obsessed"],
            }),
        });
        const widget = screen.getByRole("region", { name: "Favourite game" });
        expect(widget.textContent).toContain("Factorio");
        expect(widget.textContent).toContain("The factory must grow");
        expect(widget.textContent).toContain("Expert");
        expect(widget.textContent).toContain("Obsessed");
        expect(widget.querySelector("img")).toHaveAttribute("src", "https://example.org/c.jpg");
    });

    it("falls back to the game's name when there is no cover art", () => {
        renderGames({ wantToPlay: [game("Hades")] });
        const widget = screen.getByRole("region", { name: "Want to play" });
        expect(widget.querySelector("img")).toBeNull();
        expect(widget.textContent).toContain("Hades");
    });

    it("marks the game being played and games the viewer shares", () => {
        renderGames({ liked: [game("Hades", { playing: true }), game("Celeste", { inCommon: true })] });
        const widget = screen.getByRole("region", { name: "Games I like" });
        expect(widget.textContent).toContain("Playing");
        expect(screen.getByTitle("You like it too")).toHaveTextContent("You too");
    });

    it("collapses long lists until asked", async () => {
        renderGames({ liked: Array.from({ length: 11 }, (_, i) => game(`Game ${i}`)) });
        const widget = screen.getByRole("region", { name: "Games I like" });
        expect(widget.querySelectorAll("li")).toHaveLength(8);
        await userEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
        expect(widget.querySelectorAll("li")).toHaveLength(11);
        expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
    });

    it("shows two games in rotation, then the rest on request", async () => {
        renderGames({ rotation: [game("Alpha"), game("Beta"), game("Gamma")] });
        expect(screen.queryByText("Gamma")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
        expect(screen.getByText("Gamma")).toBeInTheDocument();
    });
});

describe("toggleProfileGameTag", () => {
    it("keeps one skill level but any number of other tags, in display order", () => {
        expect(toggleProfileGameTag(["casual"], "expert")).toEqual(["expert"]);
        expect(toggleProfileGameTag(["love_it"], "obsessed")).toEqual(["obsessed", "love_it"]);
        expect(toggleProfileGameTag(["expert", "love_it"], "love_it")).toEqual(["expert"]);
    });
});
