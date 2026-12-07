/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import {
    RemotePlayDetachedStatus,
    RemotePlayRequests,
    RemotePlayTileOverlay,
    type RemotePlayViewActions,
    type RemotePlayViewSnapshot,
} from "./RemotePlayView";

const bob = { userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" };
const carol = { userId: "@carol:example.org", displayName: "Carol", initialLetter: "C" };

function makeVm(overrides: Partial<RemotePlayViewSnapshot> = {}) {
    const actions: RemotePlayViewActions = {
        startHosting: vi.fn(),
        installDriver: vi.fn(),
        stopHosting: vi.fn(),
        setOpen: vi.fn(),
        setPaused: vi.fn(),
        allow: vi.fn(),
        decline: vi.fn(),
        removePlayer: vi.fn(),
        requestToPlay: vi.fn(),
        showShares: vi.fn(() => () => {}),
        watchStageWindow: vi.fn(() => () => {}),
        cancelRequest: vi.fn(),
        leaveGame: vi.fn(),
        dismiss: vi.fn(),
    };
    const vm = Object.assign(
        new MockViewModel<RemotePlayViewSnapshot>({ host: null, requests: [], guests: {}, ...overrides }),
        actions,
    );
    return vm;
}

const hostOn = (players = [{ ...bob, grantId: "g1", seat: 2, phase: "active" as const }]) =>
    ({ kind: "on", open: true, paused: false, seats: 4, players }) as const;

describe("RemotePlayRequests", () => {
    it("asks the host about each request and answers it", async () => {
        const vm = makeVm({
            host: hostOn([]),
            requests: [
                { ...bob, id: "r1", trust: "signed" },
                { ...carol, id: "r2", trust: "verified" },
            ],
        });
        render(<RemotePlayRequests vm={vm} />);
        const cards = screen.getAllByTestId("remote-play-request");
        expect(cards).toHaveLength(2);
        expect(screen.getByText("Bob wants to play")).toBeInTheDocument();
        expect(screen.getAllByText("They'll join your game as player 2, with their own controller.")).toHaveLength(2);

        await userEvent.click(screen.getAllByRole("button", { name: "Let them play" })[0]);
        expect(vm.allow).toHaveBeenCalledWith("r1");
        await userEvent.click(screen.getAllByRole("button", { name: "Decline" })[1]);
        expect(vm.decline).toHaveBeenCalledWith("r2");
    });

    it("warns about an unverified device", () => {
        const vm = makeVm({ requests: [{ ...bob, id: "r1", trust: "unverified" }] });
        render(<RemotePlayRequests vm={vm} />);
        expect(
            within(screen.getByRole("note")).getByText(
                "This device of Bob isn't verified. Only let it play if you're expecting them.",
            ),
        ).toBeInTheDocument();
    });

    it("shows nothing without requests", () => {
        const { container } = render(<RemotePlayRequests vm={makeVm()} />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe("RemotePlayTileOverlay on the host's own share", () => {
    it("offers to let others play", async () => {
        const vm = makeVm({ host: { kind: "off", unavailable: null, starting: false, driver: null } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        await userEvent.click(screen.getByRole("button", { name: "Let others play" }));
        expect(vm.startHosting).toHaveBeenCalled();
    });

    it("explains why it cannot", () => {
        const vm = makeVm({ host: { kind: "off", unavailable: "missing_driver", starting: false, driver: null } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        const button = screen.getByRole("button", { name: "Let others play" });
        expect(button).toBeDisabled();
        expect(button).toHaveAccessibleDescription("Needs the virtual controller driver on Windows");
    });

    it("sets up the missing driver in one click, saying what it does", async () => {
        const vm = makeVm({ host: { kind: "off", unavailable: "missing_driver", starting: false, driver: "ready" } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        const button = screen.getByRole("button", { name: "Set up controllers" });
        expect(button).toHaveAccessibleDescription(
            "One-time setup so others can play with their own controllers. Windows will ask for permission.",
        );
        await userEvent.click(button);
        expect(vm.installDriver).toHaveBeenCalled();
        expect(vm.startHosting).not.toHaveBeenCalled();
    });

    it("shows the driver install under way, a needed restart and a failure to retry", async () => {
        const overlay = (driver: "installing" | "restart" | "failed") => {
            const vm = makeVm({ host: { kind: "off", unavailable: "missing_driver", starting: false, driver } });
            const view = render(
                <RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />,
            );
            return { vm, unmount: view.unmount };
        };

        let shown = overlay("installing");
        expect(screen.getByRole("button", { name: "Installing the controller driver…" })).toBeDisabled();
        shown.unmount();

        shown = overlay("restart");
        const restart = screen.getByRole("button", { name: "Restart Windows to finish" });
        expect(restart).toBeDisabled();
        expect(restart).toHaveAccessibleDescription(
            "The controller driver is installed. Restart Windows, then let others play.",
        );
        shown.unmount();

        shown = overlay("failed");
        const retry = screen.getByRole("button", { name: "Try setup again" });
        expect(retry).toHaveAccessibleDescription("The controller driver couldn't be installed.");
        await userEvent.click(retry);
        expect(shown.vm.installDriver).toHaveBeenCalled();
    });

    it("lets the host try again after a problem they can fix", async () => {
        const vm = makeVm({ host: { kind: "off", unavailable: "helper_failed", starting: false, driver: null } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        const button = screen.getByRole("button", { name: "Let others play" });
        expect(button).toHaveAccessibleDescription(expect.any(String));
        await userEvent.click(button);
        expect(vm.startHosting).toHaveBeenCalled();
    });

    it("lists seats and lets the host remove, pause, close and stop", async () => {
        const vm = makeVm({ host: hostOn() });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        await userEvent.click(screen.getByRole("button", { name: "Players 2/4" }));
        const menu = screen.getByRole("dialog", { name: "Players" });
        expect(within(menu).getByText("You (host)")).toBeInTheDocument();
        expect(within(menu).getByText("Bob")).toBeInTheDocument();
        expect(screen.getAllByText("Open seat")).toHaveLength(2);

        await userEvent.click(screen.getByRole("button", { name: "Remove Bob" }));
        expect(vm.removePlayer).toHaveBeenCalledWith("g1");
        await userEvent.click(screen.getByRole("button", { name: "Pause input" }));
        expect(vm.setPaused).toHaveBeenCalledWith(true);
        await userEvent.click(screen.getByRole("switch", { name: "Let people ask to play" }));
        expect(vm.setOpen).toHaveBeenCalledWith(false);
        await userEvent.click(screen.getByRole("button", { name: "Stop" }));
        expect(vm.stopHosting).toHaveBeenCalled();
    });

    it("shows nothing unless sharing", () => {
        const { container } = render(
            <RemotePlayTileOverlay vm={makeVm()} share="@alice:example.org:ALICE" displayName="Alice" local />,
        );
        expect(container).toBeEmptyDOMElement();
    });
});

describe("RemotePlayTileOverlay on someone else's share", () => {
    const renderGuest = (guests: RemotePlayViewSnapshot["guests"]) => {
        const vm = makeVm({ guests });
        render(<RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} />);
        return vm;
    };

    it("invites a guest with a controller to press a button, or ask", async () => {
        const vm = renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: true,
                pressToJoin: true,
                busy: false,
            },
        });
        expect(screen.getByText("Press any button on your controller to play")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Ask to play" }));
        expect(vm.requestToPlay).toHaveBeenCalledWith(bob.userId);
    });

    it("does not promise that a button press joins when another game is on offer too", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: true,
                pressToJoin: false,
                busy: false,
            },
        });
        expect(screen.queryByText("Press any button on your controller to play")).not.toBeInTheDocument();
        expect(screen.getByText("Play Bob's game with your controller")).toBeInTheDocument();
    });

    it("offers no button while this device asks to play, or plays, another game", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: true,
                pressToJoin: false,
                busy: true,
            },
        });
        expect(screen.getByText("Bob is taking players too")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Ask to play" })).not.toBeInTheDocument();
    });

    it("asks for a controller when none is connected", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: false,
                pressToJoin: false,
                busy: false,
            },
        });
        expect(screen.getByText("Connect a controller to play with Bob")).toBeInTheDocument();
    });

    it("shows nothing for a closed game", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: false,
                full: false,
                hasController: true,
                pressToJoin: true,
                busy: false,
            },
        });
        expect(screen.queryByTestId("remote-play-offer")).not.toBeInTheDocument();
    });

    it("waits for the host, and can take the request back", async () => {
        const vm = renderGuest({ [bob.userId]: { kind: "requesting", hostName: "Bob" } });
        expect(screen.getByText("Waiting for Bob to let you in…")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancelRequest).toHaveBeenCalled();
    });

    it("shows the player number, latency and what to do next", async () => {
        const vm = renderGuest({
            [bob.userId]: {
                kind: "playing",
                hostName: "Bob",
                seat: 3,
                status: "waiting",
                roundTripMs: 23.4,
                controllerConnected: true,
                stalled: false,
                reconnecting: false,
            },
        });
        expect(screen.getByText("Player 3")).toBeInTheDocument();
        expect(screen.getByText("23 ms")).toBeInTheDocument();
        expect(screen.getByText("Let go of every button to start")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Stop playing" }));
        expect(vm.leaveGame).toHaveBeenCalled();
    });

    it("warns when the controller is unplugged", () => {
        renderGuest({
            [bob.userId]: {
                kind: "playing",
                hostName: "Bob",
                seat: 2,
                status: "applying",
                roundTripMs: 20,
                controllerConnected: false,
                stalled: false,
                reconnecting: false,
            },
        });
        expect(screen.getByText("Controller disconnected")).toBeInTheDocument();
        expect(screen.queryByText("20 ms")).not.toBeInTheDocument();
    });

    it("says it is reconnecting rather than blaming the host when this device's connection drops", () => {
        renderGuest({
            [bob.userId]: {
                kind: "playing",
                hostName: "Bob",
                seat: 2,
                status: "applying",
                roundTripMs: 20,
                controllerConnected: true,
                stalled: true,
                reconnecting: true,
            },
        });
        expect(screen.getByText("Reconnecting to the call…")).toBeInTheDocument();
        expect(screen.queryByText("Connection to Bob is struggling")).not.toBeInTheDocument();
        expect(screen.queryByText("20 ms")).not.toBeInTheDocument();
    });

    it("says why a game ended", async () => {
        const vm = renderGuest({ [bob.userId]: { kind: "ended", hostName: "Bob", reason: "removed" } });
        expect(screen.getByText("Bob took your seat back")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(vm.dismiss).toHaveBeenCalledWith(bob.userId);
    });
});

describe("RemotePlayDetachedStatus", () => {
    const playing: RemotePlayViewSnapshot["guests"][string] = {
        kind: "playing",
        hostName: "Bob",
        seat: 2,
        status: "applying",
        roundTripMs: 20,
        controllerConnected: true,
        stalled: true,
        reconnecting: false,
    };

    it("keeps a game whose share left the stage in reach", async () => {
        const vm = makeVm({ guests: { [bob.userId]: playing } });
        render(<RemotePlayDetachedStatus vm={vm} shares={[]} />);
        expect(screen.getByText("Connection to Bob is struggling")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Stop playing" }));
        expect(vm.leaveGame).toHaveBeenCalled();
    });

    it("leaves a game whose share is on the stage, and offers, to their tiles", () => {
        const vm = makeVm({
            guests: {
                [bob.userId]: playing,
                [carol.userId]: {
                    kind: "offer",
                    open: true,
                    full: false,
                    hasController: true,
                    pressToJoin: true,
                    busy: false,
                },
            },
        });
        render(<RemotePlayDetachedStatus vm={vm} shares={[bob.userId]} />);
        expect(screen.queryByTestId("remote-play-detached")).not.toBeInTheDocument();
    });
});
