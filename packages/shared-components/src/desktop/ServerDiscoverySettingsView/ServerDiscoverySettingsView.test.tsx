/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import {
    ServerDiscoverySettingsView,
    type ServerDiscoverySettingsViewActions,
    type ServerDiscoverySettingsViewSnapshot,
} from "./ServerDiscoverySettingsView";

const base: ServerDiscoverySettingsViewSnapshot = {
    homeserver: "example.org",
    listing: "listed",
    canEdit: true,
    address: "#night-owls:example.org",
    hasIcon: true,
    hasDescription: true,
    isPublic: true,
    hiddenFromCrawlers: false,
    crawlRequest: "idle",
    crawlCoolingDown: false,
};

function makeViewModel(
    snapshot: Partial<ServerDiscoverySettingsViewSnapshot> = {},
): MockViewModel<ServerDiscoverySettingsViewSnapshot> & ServerDiscoverySettingsViewActions {
    return Object.assign(new MockViewModel<ServerDiscoverySettingsViewSnapshot>({ ...base, ...snapshot }), {
        createAddress: vi.fn(),
        setListed: vi.fn(),
        setHiddenFromCrawlers: vi.fn(),
        askCrawler: vi.fn(),
        editProfile: vi.fn(),
        refresh: vi.fn(),
    });
}

describe("ServerDiscoverySettingsView", () => {
    it("shows a listed server with every check met", async () => {
        const vm = makeViewModel();
        render(<ServerDiscoverySettingsView vm={vm} />);

        expect(screen.getAllByRole("status")[0].textContent).toContain("Listed in example.org’s directory");
        expect(screen.getByText("#night-owls:example.org")).toBeInTheDocument();
        expect(screen.getAllByRole("img", { name: "Done" })).toHaveLength(6);
        expect(screen.queryByRole("img", { name: "Missing" })).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "Unlist" }));
        expect(vm.setListed).toHaveBeenCalledWith(false);
    });

    it("offers fixes for what is missing", async () => {
        const vm = makeViewModel({ listing: "not_listed", address: undefined, hasIcon: false, hasDescription: false });
        render(<ServerDiscoverySettingsView vm={vm} />);

        expect(screen.getAllByRole("status")[0].textContent).toContain("Not listed");
        expect(screen.getAllByRole("img", { name: "Missing" })).toHaveLength(4);

        await userEvent.click(screen.getByRole("button", { name: "Create address" }));
        expect(vm.createAddress).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "List" }));
        expect(vm.setListed).toHaveBeenCalledWith(true);
        await userEvent.click(screen.getByRole("button", { name: "Add icon" }));
        await userEvent.click(screen.getByRole("button", { name: "Add description" }));
        expect(vm.editProfile).toHaveBeenCalledTimes(2);
    });

    it("explains a refusal and links to matrix.org's form", () => {
        render(
            <ServerDiscoverySettingsView
                vm={makeViewModel({
                    homeserver: "matrix.org",
                    listing: "refused",
                    directoryApplicationUrl: "https://matrix.org/homeserver/room-directory/",
                })}
            />,
        );

        expect(screen.getAllByRole("status")[0].textContent).toContain("matrix.org doesn’t allow listing");
        expect(screen.getByText(/People can still join with an invite link/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Ask matrix.org to list it" })).toHaveAttribute(
            "href",
            "https://matrix.org/homeserver/room-directory/",
        );
        expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });

    it("leaves out the form link for other homeservers", () => {
        render(<ServerDiscoverySettingsView vm={makeViewModel({ listing: "refused" })} />);
        expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });

    it("lets the person retry when the homeserver didn't answer", async () => {
        const vm = makeViewModel({ listing: "unknown" });
        render(<ServerDiscoverySettingsView vm={vm} />);

        expect(screen.getAllByRole("status")[0].textContent).toContain("Couldn’t check the directory");
        await userEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(vm.refresh).toHaveBeenCalled();
    });

    it("hides and shows the server to crawlers", async () => {
        const vm = makeViewModel({ hiddenFromCrawlers: true });
        render(<ServerDiscoverySettingsView vm={vm} />);

        const toggle = screen.getByRole("switch", { name: "Hide from crawlers" });
        expect(toggle).toBeChecked();
        await userEvent.click(toggle);
        expect(vm.setHiddenFromCrawlers).toHaveBeenCalledWith(false);
        await userEvent.click(screen.getByRole("button", { name: "Allow crawlers" }));
        expect(vm.setHiddenFromCrawlers).toHaveBeenCalledTimes(2);
    });

    it("asks the crawler and reports the result", async () => {
        const vm = makeViewModel();
        const { rerender } = render(<ServerDiscoverySettingsView vm={vm} />);

        await userEvent.click(screen.getByRole("button", { name: "Ask the crawler to look again" }));
        expect(vm.askCrawler).toHaveBeenCalled();

        rerender(<ServerDiscoverySettingsView vm={makeViewModel({ crawlRequest: "sending" })} />);
        expect(screen.getByText("Asking…")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Ask the crawler to look again" })).toBeDisabled();

        const sent = makeViewModel({ crawlRequest: "sent", crawlCoolingDown: true });
        rerender(<ServerDiscoverySettingsView vm={sent} />);
        expect(screen.getByText(/Asked. The server should appear/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Ask the crawler to look again" })).toBeDisabled();

        rerender(<ServerDiscoverySettingsView vm={makeViewModel({ crawlRequest: "failed" })} />);
        expect(screen.getByText("The crawler didn’t accept the request. Try again later.")).toBeInTheDocument();
    });

    it("shows the cooldown after a request from an earlier visit", () => {
        render(<ServerDiscoverySettingsView vm={makeViewModel({ crawlCoolingDown: true })} />);
        expect(screen.getByText(/You can ask again an hour after the last request/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Ask the crawler to look again" })).toBeDisabled();
    });

    it("reports a failed change", () => {
        render(<ServerDiscoverySettingsView vm={makeViewModel({ error: "listing" })} />);
        expect(screen.getByRole("alert").textContent).toContain("Couldn’t change the listing on example.org");
    });

    it("disables changes for people who may not make them", () => {
        render(
            <ServerDiscoverySettingsView
                vm={makeViewModel({ canEdit: false, listing: "not_listed", address: undefined, hasIcon: false })}
            />,
        );

        expect(screen.getByRole("button", { name: "Create address" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "List" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Add icon" })).toBeDisabled();
        expect(screen.getByRole("switch", { name: "Hide from crawlers" })).toBeDisabled();
    });

    it("waits while a change is being made", () => {
        render(<ServerDiscoverySettingsView vm={makeViewModel({ busy: "listing" })} />);
        expect(screen.getByRole("button", { name: "Unlist" })).toBeDisabled();
        expect(screen.getByRole("switch", { name: "Hide from crawlers" })).toBeDisabled();
    });
});
