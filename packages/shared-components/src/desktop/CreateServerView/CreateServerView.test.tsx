/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { CreateServerView, type CreateServerViewSnapshot } from "./CreateServerView";
import { MockViewModel } from "../../core/viewmodel";

function renderFlow(snapshot: Partial<CreateServerViewSnapshot> = {}) {
    const vm = Object.assign(
        new MockViewModel<CreateServerViewSnapshot>({
            step: "start",
            canChooseAudience: true,
            canExplore: true,
            audience: "friends",
            name: "Alice's server",
            joinAddress: "",
            importLink: "",
            busy: false,
            ...snapshot,
        }),
        {
            startCreate: vi.fn(),
            startJoin: vi.fn(),
            chooseAudience: vi.fn(),
            back: vi.fn(),
            setName: vi.fn(),
            setAvatar: vi.fn(),
            create: vi.fn(),
            setJoinAddress: vi.fn(),
            join: vi.fn(),
            explore: vi.fn(),
            startImport: vi.fn(),
            setImportLink: vi.fn(),
            loadImport: vi.fn(),
            setAudience: vi.fn(),
            runImport: vi.fn(),
            retryImport: vi.fn(),
        },
    );
    render(<CreateServerView vm={vm} />);
    return vm;
}

describe("CreateServerView", () => {
    it("offers to create, join or explore on the first screen", async () => {
        const vm = renderFlow();
        expect(screen.getByRole("heading", { name: "Create your server" })).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: /Create my own/ }));
        expect(vm.startCreate).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Join a server" }));
        expect(vm.startJoin).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Explore public servers" }));
        expect(vm.explore).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: /Import from Discord/ }));
        expect(vm.startImport).toHaveBeenCalled();
    });

    it("hides Explore when the homeserver cannot list public servers", () => {
        renderFlow({ canExplore: false });
        expect(screen.queryByRole("button", { name: "Explore public servers" })).not.toBeInTheDocument();
    });

    it("asks who the server is for, with a way to skip", async () => {
        const vm = renderFlow({ step: "audience" });
        await userEvent.click(screen.getByRole("button", { name: /For a club or community/ }));
        expect(vm.chooseAudience).toHaveBeenCalledWith("community");
        await userEvent.click(screen.getByRole("button", { name: "skip this question" }));
        expect(vm.chooseAudience).toHaveBeenLastCalledWith("friends");
        await userEvent.click(screen.getByRole("button", { name: "Back" }));
        expect(vm.back).toHaveBeenCalled();
    });

    it("names the server, picks an icon and creates it", async () => {
        const vm = renderFlow({ step: "customise" });
        expect(screen.getByRole("heading", { name: "Customise your server" })).toBeVisible();
        const name = screen.getByRole("textbox", { name: /Server name/ });
        expect(name).toHaveValue("Alice's server");
        await userEvent.type(name, "!");
        expect(vm.setName).toHaveBeenCalledWith("Alice's server!");

        const file = new File(["icon"], "icon.png", { type: "image/png" });
        await userEvent.upload(screen.getByTestId("server-icon-input"), file);
        expect(vm.setAvatar).toHaveBeenCalledWith(file);

        await userEvent.click(screen.getByRole("button", { name: "Create" }));
        expect(vm.create).toHaveBeenCalled();
    });

    it("shows the chosen icon, progress and errors", () => {
        renderFlow({
            step: "customise",
            avatarUrl: "blob:icon",
            busy: true,
            progress: "Setting up channels…",
            error: "Could not create",
        });
        expect(screen.getByRole("button", { name: "Upload server icon" }).querySelector("img")).toHaveAttribute(
            "src",
            "blob:icon",
        );
        expect(screen.getByRole("status")).toHaveTextContent("Setting up channels…");
        expect(screen.getByRole("alert")).toHaveTextContent("Could not create");
        expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
    });

    it("joins with a typed invite", async () => {
        const vm = renderFlow({ step: "join", joinAddress: "#aether:matrix.org", error: "Bad invite" });
        expect(screen.getByRole("alert")).toHaveTextContent("Bad invite");
        await userEvent.type(screen.getByRole("textbox", { name: /Invite link/ }), "x");
        expect(vm.setJoinAddress).toHaveBeenCalledWith("#aether:matrix.orgx");
        await userEvent.click(screen.getByRole("button", { name: "Join a server" }));
        expect(vm.join).toHaveBeenCalled();
    });

    it("takes a Discord template link", async () => {
        const vm = renderFlow({ step: "import", error: "Not a template" });
        expect(screen.getByRole("heading", { name: "Import from Discord" })).toBeVisible();
        expect(screen.getByRole("alert")).toHaveTextContent("Not a template");
        expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
        await userEvent.type(screen.getByRole("textbox", { name: /Template link/ }), "x");
        expect(vm.setImportLink).toHaveBeenCalledWith("x");
        await userEvent.click(screen.getByRole("button", { name: "Back" }));
        expect(vm.back).toHaveBeenCalled();
    });

    it("loads the typed link, showing that it is busy", async () => {
        const vm = renderFlow({ step: "import", importLink: "https://discord.new/abc" });
        await userEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(vm.loadImport).toHaveBeenCalled();
    });

    it("shows progress while loading the template", () => {
        renderFlow({ step: "import", importLink: "abc", busy: true, progress: "Loading the template…" });
        expect(screen.getByRole("status")).toHaveTextContent("Loading the template…");
        expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
    });

    it("previews what the import creates, with a name and who can join", async () => {
        const vm = renderFlow({
            step: "importPreview",
            name: "Club",
            importPreview: {
                categories: [
                    {
                        key: "top",
                        channels: [{ key: "rules", name: "rules", kind: "text", private: false, readOnly: true }],
                    },
                    {
                        key: "voice",
                        name: "Voice",
                        channels: [
                            {
                                key: "Lounge",
                                name: "Lounge",
                                kind: "voice",
                                private: true,
                                readOnly: false,
                                convertedFrom: "Stage",
                            },
                        ],
                    },
                ],
                channelCount: 2,
                roleCount: 1,
                changes: ["1 stage channel becomes a voice channel."],
                notImported: ["Server icon, banner, emoji and stickers."],
            },
        });
        expect(screen.getByRole("heading", { name: "Review your server" })).toBeVisible();
        expect(screen.getByText(/2 channels · 1 role saved for later/)).toBeVisible();
        const channels = screen.getByRole("group", { name: "Channels to create" });
        for (const text of ["rules", "Moderators post", "Voice", "Lounge", "Stage"]) {
            expect(within(channels).getByText(text)).toBeVisible();
        }
        expect(screen.getByRole("img", { name: "Private" })).toBeVisible();
        expect(screen.getByRole("heading", { name: "What changes" })).toBeVisible();
        expect(screen.getByText("1 stage channel becomes a voice channel.")).toBeVisible();
        expect(screen.getByRole("heading", { name: "Not imported" })).toBeVisible();

        await userEvent.type(screen.getByRole("textbox", { name: /Server name/ }), "!");
        expect(vm.setName).toHaveBeenCalledWith("Club!");
        expect(screen.getByRole("radio", { name: /For me and my friends/ })).toBeChecked();
        await userEvent.click(screen.getByRole("radio", { name: /For a club or community/ }));
        expect(vm.setAudience).toHaveBeenCalledWith("community");
        await userEvent.click(screen.getByRole("button", { name: "Create server" }));
        expect(vm.runImport).toHaveBeenCalled();
    });

    it("leaves out who can join when only invite-only servers are allowed", () => {
        renderFlow({ step: "importPreview", canChooseAudience: false });
        expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "What changes" })).not.toBeInTheDocument();
    });

    it("shows the import's progress", () => {
        renderFlow({
            step: "importing",
            busy: true,
            importDone: 3,
            importTotal: 8,
            progress: "Creating channel 4 of 8",
        });
        expect(screen.getByRole("progressbar")).toHaveAttribute("value", "3");
        expect(screen.getByRole("status")).toHaveTextContent("Creating channel 4 of 8");
        expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    });

    it("offers to carry on after the import stops", async () => {
        const vm = renderFlow({
            step: "importing",
            importDone: 5,
            importTotal: 8,
            canRetryImport: true,
            error: "Stopped",
        });
        expect(screen.getByRole("alert")).toHaveTextContent("Stopped");
        await userEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(vm.retryImport).toHaveBeenCalled();
    });
});
