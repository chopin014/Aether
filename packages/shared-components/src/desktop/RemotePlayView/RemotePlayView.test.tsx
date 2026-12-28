import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import {
    RemotePlayControlBanner,
    RemotePlayDetachedStatus,
    RemotePlayRequests,
    RemotePlayTileName,
    RemotePlayTileOverlay,
    type RemotePlayDirect,
    type RemotePlayPlayerEntry,
    type RemotePlayStage,
    type RemotePlayViewActions,
    type RemotePlayViewSnapshot,
} from "./RemotePlayView";

import { picturePoint } from "./RemotePlayGame";

const bob = { userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" };
/** A direct connection before its first figures. */
const NO_FIGURES: RemotePlayDirect = {
    fps: null,
    rttMs: null,
    kbps: null,
    codec: null,
    width: null,
    height: null,
    decodeMs: null,
    encodeMs: null,
    lossPercent: null,
    bufferMs: null,
    relayed: null,
    limitedBy: null,
};
const SHORTCUT_HINT = "Show or hide connection details (Ctrl+Alt+S)";

/** The connection figures shown, by their labels. */
const figuresOf = (stats: HTMLElement): Record<string, string | null> =>
    Object.fromEntries(
        [...stats.querySelectorAll("div")].map((row) => [
            row.querySelector("dt")!.textContent,
            row.querySelector("dd")!.textContent,
        ]),
    );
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
        setPlayerPermission: vi.fn(),
        setClipboardEnabled: vi.fn(),
        takeBackControl: vi.fn(),
        requestToPlay: vi.fn(),
        setPadType: vi.fn(),
        requestControl: vi.fn(),
        setControlCaptured: vi.fn(),
        controlKey: vi.fn(),
        controlButton: vi.fn(),
        controlMove: vi.fn(),
        controlPoint: vi.fn(),
        controlWheel: vi.fn(),
        setVoiceOverlay: vi.fn(),
        toggleStatsOverlay: vi.fn(),
        setStreamSettings: vi.fn(),
        attachPicture: vi.fn(),
        watchStageWindow: vi.fn(() => () => {}),
        cancelRequest: vi.fn(),
        leaveGame: vi.fn(),
        dismiss: vi.fn(),
    };
    let snapshot: RemotePlayViewSnapshot = {
        host: null,
        requests: [],
        guests: {},
        voiceOverlay: "speaking",
        statsOverlay: false,
        padType: "xbox360",
        shareComputer: "off",
        ...overrides,
    };
    const listeners = new Set<() => void>();
    const vm = Object.assign(
        {
            getSnapshot: () => snapshot,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => void listeners.delete(listener);
            },
            /** Changes what the view model shows, as a real one does. */
            setSnapshot: (next: RemotePlayViewSnapshot) => {
                snapshot = next;
                act(() => listeners.forEach((listener) => listener()));
            },
        },
        actions,
    );
    return vm;
}

const noControl = { control: false, controlBlocked: null, confirming: false } as const;

const hostOn = (
    players: RemotePlayPlayerEntry[] = [
        { ...bob, grantId: "g1", seat: 2, phase: "active", control: false, direct: null },
    ],
    tookBackFrom: string | null = null,
) =>
    ({
        kind: "on",
        open: true,
        paused: false,
        seats: 4,
        players,
        tookBackFrom,
        stream: { frameRate: 60, maxHeight: null, maxKbps: null, codec: null },
        codecs: ["H264", "AV1", "VP8"],
    }) as const;

describe("RemotePlayTileName", () => {
    const renderName = (vm: ReturnType<typeof makeVm>, local: boolean) =>
        render(
            <RemotePlayTileName vm={vm} share={bob.userId} displayName="Bob" local={local} textClassName="name">
                <span>Bob&apos;s stream</span>
            </RemotePlayTileName>,
        );

    it("names the host's own shared computer", () => {
        renderName(makeVm({ host: hostOn([]) }), true);
        expect(screen.getByText("Your computer")).toBeInTheDocument();
    });

    it("names someone else's shared computer, so people know they can join in", () => {
        const offer = {
            kind: "offer",
            open: true,
            full: false,
            hasController: true,
            busy: false,
            control: false,
        } as const;
        renderName(makeVm({ guests: { [bob.userId]: offer } }), false);
        expect(screen.getByText("Bob's computer")).toBeInTheDocument();
    });

    it("keeps a plain screen share's name", () => {
        renderName(
            makeVm({
                host: { kind: "off", unavailable: null, starting: false, driver: null },
                guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "stopped" } },
            }),
            false,
        );
        expect(screen.getByText("Bob's stream")).toBeInTheDocument();
        expect(screen.queryByText("Bob's computer")).not.toBeInTheDocument();
    });
});

describe("RemotePlayRequests", () => {
    it("asks the host about each request and answers it", async () => {
        const vm = makeVm({
            host: hostOn([]),
            requests: [
                { ...bob, id: "r1", trust: "signed", ...noControl },
                { ...carol, id: "r2", trust: "verified", ...noControl },
            ],
        });
        render(<RemotePlayRequests vm={vm} />);
        const cards = screen.getAllByTestId("remote-play-request");
        expect(cards).toHaveLength(2);
        expect(screen.getByText("Bob wants to join in")).toBeInTheDocument();
        expect(screen.getAllByText("They'll join your game as player 2, with their own controller.")).toHaveLength(2);

        await userEvent.click(screen.getAllByRole("button", { name: "Let them in" })[0]);
        expect(vm.allow).toHaveBeenCalledWith("r1", false);
        await userEvent.click(screen.getAllByRole("button", { name: "Decline" })[1]);
        expect(vm.decline).toHaveBeenCalledWith("r2");
    });

    it("warns about an unverified device", () => {
        const vm = makeVm({ requests: [{ ...bob, id: "r1", trust: "unverified", ...noControl }] });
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
    it("leaves letting others play to the share options when nothing went wrong", () => {
        const vm = makeVm({ host: { kind: "off", unavailable: null, starting: false, driver: null } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        expect(screen.queryByRole("button", { name: "Let others play" })).not.toBeInTheDocument();
    });

    it("says when it is starting", () => {
        const vm = makeVm({ host: { kind: "off", unavailable: null, starting: true, driver: null } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        expect(screen.getByRole("button", { name: "Setting up controllers…" })).toBeDisabled();
    });

    it("explains why it cannot", () => {
        const vm = makeVm({ host: { kind: "off", unavailable: "missing_driver", starting: false, driver: null } });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        const button = screen.getByRole("button", { name: "Let others play" });
        expect(button).toBeDisabled();
        expect(button).toHaveAccessibleDescription("Needs the virtual controller driver on Windows");
        expect(screen.getByText("Needs the virtual controller driver on Windows")).toBeVisible();
    });

    it("says nothing about it when the host chose not to let others play", () => {
        const vm = makeVm({
            letOthersPlay: false,
            host: { kind: "off", unavailable: "missing_driver", starting: false, driver: null },
        });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        expect(screen.queryByRole("button", { name: "Let others play" })).not.toBeInTheDocument();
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

    it("shows the host how the game reaches each player", async () => {
        const carol = { userId: "@carol:example.org", displayName: "Carol", initialLetter: "C" };
        const dave = { userId: "@dave:example.org", displayName: "Dave", initialLetter: "D" };
        const sending = {
            ...NO_FIGURES,
            fps: 60,
            kbps: 12_000,
            codec: "H264",
            rttMs: 5,
            encodeMs: 3.04,
            lossPercent: 2,
        };
        const vm = makeVm({
            host: hostOn([
                { ...bob, grantId: "g1", seat: 2, phase: "active", control: false, direct: sending },
                {
                    ...carol,
                    grantId: "g2",
                    seat: 3,
                    phase: "active",
                    control: false,
                    direct: { ...sending, relayed: true },
                },
                { ...dave, grantId: "g3", seat: 4, phase: "active", control: false, direct: null },
            ]),
        });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        await userEvent.click(screen.getByTestId("remote-play-host-menu"));
        const [toBob, toCarol, toDave] = screen.getAllByTestId("remote-play-seat-link");
        expect(toBob).toHaveTextContent("Direct");
        expect(toBob).toHaveAttribute(
            "title",
            "Direct · 60 fps · H264 · 12.0 Mbps · network 5 ms · encode 3.0 ms · 2.0% lost",
        );
        expect(toCarol).toHaveTextContent("Relayed");
        expect(toDave).toHaveTextContent("Through the call");
        expect(toDave).toHaveAttribute(
            "title",
            "The game reaches Dave through the call server: a direct connection could not be made yet",
        );
    });

    it("lets the host set how the game is sent, folded away until wanted", async () => {
        const vm = makeVm({ host: hostOn() });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        await userEvent.click(screen.getByTestId("remote-play-host-menu"));
        const disclosure = screen.getByRole("button", { name: "Stream quality" });
        expect(disclosure).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByRole("combobox", { name: "Frame rate" })).not.toBeInTheDocument();
        await userEvent.click(disclosure);
        expect(disclosure).toHaveAttribute("aria-expanded", "true");

        const frameRate = screen.getByRole("combobox", { name: "Frame rate" });
        expect(frameRate).toHaveValue("60");
        await userEvent.selectOptions(frameRate, "120 fps");
        expect(vm.setStreamSettings).toHaveBeenLastCalledWith({ frameRate: 120 });
        await userEvent.selectOptions(screen.getByRole("combobox", { name: "Resolution" }), "720p");
        expect(vm.setStreamSettings).toHaveBeenLastCalledWith({ maxHeight: 720 });
        await userEvent.selectOptions(screen.getByRole("combobox", { name: "Bitrate" }), "30 Mbps");
        expect(vm.setStreamSettings).toHaveBeenLastCalledWith({ maxKbps: 30_000 });
        const codec = screen.getByRole("combobox", { name: "Codec" });
        expect(
            within(codec)
                .getAllByRole("option")
                .map((option) => option.textContent),
        ).toEqual(["Automatic", "H264", "AV1", "VP8"]);
        await userEvent.selectOptions(codec, "AV1");
        expect(vm.setStreamSettings).toHaveBeenLastCalledWith({ codec: "AV1" });
        await userEvent.selectOptions(codec, "Automatic");
        expect(vm.setStreamSettings).toHaveBeenLastCalledWith({ codec: null });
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

    it("lets the host change each guest permission with the keyboard", async () => {
        const user = userEvent.setup();
        const vm = makeVm({
            host: hostOn([
                {
                    ...bob,
                    grantId: "g1",
                    seat: 2,
                    phase: "active",
                    control: true,
                    direct: null,
                    permissions: { controller: true, keyboard: false, mouse: true, clipboard: false },
                    canChangeControl: true,
                    canShareClipboard: true,
                },
            ]),
        });
        render(<RemotePlayTileOverlay vm={vm} share="host" displayName="Alice" local />);
        await user.click(screen.getByRole("button", { name: "Players 2/4" }));
        const group = within(screen.getByRole("group", { name: "Permissions for Bob" }));
        const pad = group.getByRole("switch", { name: "Controller" });
        expect(pad).toBeChecked();
        expect(group.getByRole("switch", { name: "Mouse" })).toBeChecked();
        expect(group.getByRole("switch", { name: "Keyboard" })).not.toBeChecked();
        expect(group.getByRole("switch", { name: "Clipboard" })).not.toBeChecked();
        pad.focus();
        await user.keyboard("[Space]");
        await user.tab();
        await user.keyboard("[Space]");
        expect(vm.setPlayerPermission).toHaveBeenNthCalledWith(1, "g1", "controller", false);
        expect(vm.setPlayerPermission).toHaveBeenNthCalledWith(2, "g1", "keyboard", true);
    });

    it("keeps the player permission menu within a short screen share", async () => {
        const vm = makeVm({
            host: hostOn([
                {
                    ...bob,
                    grantId: "g1",
                    seat: 2,
                    phase: "active",
                    control: true,
                    direct: null,
                    permissions: { controller: true, keyboard: false, mouse: true, clipboard: false },
                    canChangeControl: true,
                    canShareClipboard: true,
                },
            ]),
        });
        render(
            <div
                data-testid="share-tile"
                style={
                    {
                        "position": "relative",
                        "width": 400,
                        "height": 220,
                        "overflow": "hidden",
                        "--cpd-space-1x": "4px",
                        "--cpd-space-2x": "8px",
                        "--cpd-space-3x": "12px",
                        "--cpd-space-8x": "32px",
                        "--cpd-space-9x": "36px",
                        "--cpd-space-16x": "64px",
                    } as React.CSSProperties
                }
            >
                <RemotePlayTileOverlay vm={vm} share="host" displayName="Alice" local />
            </div>,
        );
        await userEvent.click(screen.getByRole("button", { name: "Players 2/4" }));
        const tile = screen.getByTestId("share-tile").getBoundingClientRect();
        const menu = screen.getByRole("dialog", { name: "Players" });
        expect(menu.getBoundingClientRect().top).toBeGreaterThanOrEqual(tile.top);
        expect(menu.getBoundingClientRect().bottom).toBeLessThanOrEqual(tile.bottom);
        expect(menu.scrollHeight).toBeGreaterThan(menu.clientHeight);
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

    it("invites a guest with a controller to join in from its button", async () => {
        const vm = renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: true,
                busy: false,
                control: false,
            },
        });
        expect(screen.getByText("Bob is sharing their computer")).toBeInTheDocument();
        expect(screen.queryByText(/Press any button/)).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        expect(vm.requestToPlay).toHaveBeenCalledWith(bob.userId);
    });

    it("offers no button while this device asks to play, or plays, another game", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: true,
                busy: true,
                control: false,
            },
        });
        expect(screen.getByText("Bob is taking players too")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Join in" })).not.toBeInTheDocument();
    });

    it("asks for a controller when none is connected", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: false,
                busy: false,
                control: false,
            },
        });
        expect(screen.getByText("Bob is sharing their computer. Connect a controller to join in.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Join in" })).not.toBeInTheDocument();
    });

    it("shows nothing for a closed game", () => {
        renderGuest({
            [bob.userId]: {
                kind: "offer",
                open: false,
                full: false,
                hasController: true,
                busy: false,
                control: false,
            },
        });
        expect(screen.queryByTestId("remote-play-offer")).not.toBeInTheDocument();
    });

    it("waits for the host, and can take the request back", async () => {
        const vm = renderGuest({ [bob.userId]: { kind: "requesting", hostName: "Bob", control: false } });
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
                control: false,
                captured: false,
                direct: null,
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
                control: false,
                captured: false,
                direct: null,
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
                control: false,
                captured: false,
                direct: null,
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
        control: false,
        captured: false,
        direct: null,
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
                    busy: false,
                    control: false,
                },
            },
        });
        render(<RemotePlayDetachedStatus vm={vm} shares={[bob.userId]} />);
        expect(screen.queryByTestId("remote-play-detached")).not.toBeInTheDocument();
    });
});

describe("keyboard and mouse control, for the host", () => {
    const ask = {
        ...bob,
        id: "r1",
        trust: "verified" as const,
        control: true,
        controlBlocked: null,
        confirming: false,
    };

    it("says what control means and how to take it back, and answers with or without it", async () => {
        const vm = makeVm({ host: hostOn([]), requests: [ask] });
        render(<RemotePlayRequests vm={vm} />);
        const card = screen.getByRole("alertdialog", { name: "Bob wants to control your computer" });
        expect(card).toHaveAccessibleDescription(
            "They'll use your keyboard and mouse, and can play with a controller too.",
        );
        expect(
            within(within(card).getByRole("note")).getByText(
                "With control they can do anything you can, like opening apps and files. Take it back at any time with Ctrl+Alt+Shift+Esc.",
            ),
        ).toBeInTheDocument();
        await userEvent.click(within(card).getByRole("button", { name: "Controller only" }));
        expect(vm.allow).toHaveBeenLastCalledWith("r1", false);
        await userEvent.click(within(card).getByRole("button", { name: "Allow control" }));
        expect(vm.allow).toHaveBeenLastCalledWith("r1", true);
    });

    it("offers only a controller when control cannot be given, and says why", () => {
        const vm = makeVm({
            host: hostOn([]),
            requests: [
                { ...ask, trust: "unverified", controlBlocked: "unverified" },
                { ...ask, ...carol, id: "r2", controlBlocked: "taken" },
            ],
        });
        render(<RemotePlayRequests vm={vm} />);
        expect(screen.queryByRole("button", { name: "Allow control" })).not.toBeInTheDocument();
        expect(screen.getAllByRole("button", { name: "Let them in" })).toHaveLength(2);
        expect(
            screen.getByText("Control needs a verified device. Bob can still play with a controller."),
        ).toBeInTheDocument();
        expect(
            screen.getByText("Someone else has control right now. Carol can still play with a controller."),
        ).toBeInTheDocument();
    });

    it("waits for the desktop app's own question", () => {
        const vm = makeVm({ host: hostOn([]), requests: [{ ...ask, confirming: true }] });
        render(<RemotePlayRequests vm={vm} />);
        expect(within(screen.getByRole("status")).getByText("Confirm in the window Aether opened")).toBeInTheDocument();
        expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("shows who controls the computer, takes it back, and says so after", async () => {
        const controlled = hostOn([{ ...bob, grantId: "g1", seat: 2, phase: "active", control: true, direct: null }]);
        const vm = makeVm({ host: controlled });
        const { rerender } = render(<RemotePlayControlBanner vm={vm} />);
        const banner = screen.getByRole("region", { name: "Remote control" });
        expect(within(banner).getByText("Bob is controlling your computer")).toBeInTheDocument();
        expect(within(banner).getByText("Press Ctrl+Alt+Shift+Esc anywhere to take it back")).toBeInTheDocument();
        await userEvent.click(within(banner).getByRole("button", { name: "Take back control" }));
        expect(vm.takeBackControl).toHaveBeenCalled();

        vm.setSnapshot({ ...vm.getSnapshot(), host: hostOn([], "Bob") });
        rerender(<RemotePlayControlBanner vm={vm} />);
        expect(within(screen.getByRole("status")).getByText("You took back control from Bob")).toBeInTheDocument();
    });

    it("shows nothing while nobody has control", () => {
        const { container } = render(<RemotePlayControlBanner vm={makeVm({ host: hostOn() })} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("marks the player with control in the seat list", async () => {
        const vm = makeVm({
            host: hostOn([{ ...bob, grantId: "g1", seat: 2, phase: "active", control: true, direct: null }]),
        });
        render(<RemotePlayTileOverlay vm={vm} share="@alice:example.org:ALICE" displayName="Alice" local />);
        await userEvent.click(screen.getByRole("button", { name: "Players 2/4" }));
        expect(screen.getByRole("img", { name: "Has your keyboard and mouse" })).toBeInTheDocument();
    });
});

describe("keyboard and mouse control, for a guest", () => {
    const offer = (extra: object = {}): RemotePlayViewSnapshot["guests"][string] => ({
        kind: "offer",
        open: true,
        full: false,
        hasController: true,
        busy: false,
        control: true,
        ...extra,
    });
    const playing = (extra: object = {}): RemotePlayViewSnapshot["guests"][string] => ({
        kind: "playing",
        hostName: "Bob",
        seat: 2,
        status: "applying",
        roundTripMs: 20,
        controllerConnected: true,
        stalled: false,
        reconnecting: false,
        control: true,
        captured: false,
        direct: null,
        ...extra,
    });
    const stage = (extra: Partial<RemotePlayStage> = {}): RemotePlayStage => ({
        fullscreen: false,
        toggleFullscreen: vi.fn(),
        session: false,
        openSession: vi.fn(),
        showCall: vi.fn(),
        closeSession: vi.fn(),
        volumePercent: 80,
        setVolume: vi.fn(),
        micMuted: false,
        toggleMic: vi.fn(),
        deafened: false,
        toggleDeafened: vi.fn(),
        members: [
            { ...bob, id: "bob", speaking: true, muted: false, deafened: false },
            { ...carol, id: "carol", speaking: false, muted: true, deafened: false },
        ],
        ...extra,
    });
    const renderGuest = (state: RemotePlayViewSnapshot["guests"][string], withStage?: RemotePlayStage) => {
        const vm = makeVm({ guests: { [bob.userId]: state } });
        const view = render(
            <RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} stage={withStage} />,
        );
        return { vm, ...view };
    };

    it("asks how to play, with the controller type to pick, and joins with a controller", async () => {
        const { vm } = renderGuest(offer());
        const joinIn = screen.getByRole("button", { name: "Join in" });
        expect(joinIn).toHaveAttribute("aria-expanded", "false");
        await userEvent.click(joinIn);
        const sheet = screen.getByRole("dialog", { name: "Join in on Bob's computer" });
        const controller = within(sheet).getByRole("button", { name: "Play with a controller" });
        expect(controller).toHaveAccessibleDescription("Plays as Xbox 360");
        // The first choice takes the focus, so a controller or the keyboard can pick it at once.
        expect(controller).toHaveFocus();
        const picker = within(sheet).getByRole("combobox", { name: "Controller type" });
        await userEvent.selectOptions(picker, "dualshock4");
        expect(vm.setPadType).toHaveBeenCalledWith("dualshock4");
        vm.setSnapshot({ ...vm.getSnapshot(), padType: "dualshock4" });
        expect(picker).toHaveDisplayValue("DualShock 4");
        expect(controller).toHaveAccessibleDescription("Plays as DualShock 4");
        await userEvent.click(controller);
        expect(vm.requestToPlay).toHaveBeenCalledWith(bob.userId);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("lets a watching guest opt into clipboard sharing on their device", async () => {
        const { vm } = renderGuest(
            playing({
                control: false,
                controllerConnected: false,
                permissions: { controller: false, keyboard: false, mouse: false, clipboard: true },
                canShareClipboard: true,
            }),
        );
        expect(screen.getByText("Watching")).toBeInTheDocument();
        const clipboard = screen.getByRole("button", { name: "Share my clipboard" });
        expect(clipboard).toHaveAttribute("aria-pressed", "false");
        await userEvent.click(clipboard);
        expect(vm.setClipboardEnabled).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("offers to ask for control next to playing with a controller, saying who decides", async () => {
        const { vm } = renderGuest(offer());
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        const button = screen.getByRole("button", { name: "Use keyboard and mouse" });
        expect(button).toHaveAccessibleDescription(
            "Ask to use Bob's keyboard and mouse. They decide, and can take control back at any time.",
        );
        await userEvent.click(button);
        expect(vm.requestControl).toHaveBeenCalledWith(bob.userId);
        expect(vm.requestToPlay).not.toHaveBeenCalled();
    });

    it("closes the choice without asking anything", async () => {
        const { vm } = renderGuest(offer());
        const joinIn = screen.getByRole("button", { name: "Join in" });
        await userEvent.click(joinIn);
        await userEvent.keyboard("{Escape}");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(joinIn).toHaveFocus();
        await userEvent.click(joinIn);
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(vm.requestToPlay).not.toHaveBeenCalled();
        expect(vm.requestControl).not.toHaveBeenCalled();
    });

    it("shows the game alone on joining, as it is played", async () => {
        const controller = stage();
        const { vm, unmount } = renderGuest(offer({ control: false }), controller);
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        expect(controller.openSession).toHaveBeenCalledOnce();
        expect(vm.requestToPlay).toHaveBeenCalledWith(bob.userId);
        unmount();

        const keyboard = stage();
        renderGuest(offer(), keyboard);
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        await userEvent.click(screen.getByRole("button", { name: "Use keyboard and mouse" }));
        expect(keyboard.openSession).toHaveBeenCalledOnce();
    });

    it("waits for the sharer in the middle of the game session, and goes back to the call on cancel", async () => {
        const session = stage({ session: true });
        const { vm } = renderGuest({ kind: "requesting", hostName: "Bob", control: false }, session);
        expect(screen.getByRole("status")).toContainElement(screen.getByText("Waiting for Bob to let you in…"));
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancelRequest).toHaveBeenCalledOnce();
        expect(session.closeSession).toHaveBeenCalledOnce();
    });

    it("says how a game session ended, with the way back to the call", async () => {
        const session = stage({ session: true });
        const { vm } = renderGuest({ kind: "ended", hostName: "Bob", reason: "declined" }, session);
        expect(screen.getByText("Bob didn't let you in this time")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Back to the call" }));
        expect(vm.dismiss).toHaveBeenCalledWith(bob.userId);
        expect(session.closeSession).toHaveBeenCalledOnce();
    });

    it("joins in with the keyboard and mouse when no controller is connected", async () => {
        const { vm } = renderGuest(offer({ hasController: false }));
        expect(screen.getByText("Bob is sharing their computer")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        const controller = screen.getByRole("button", { name: "Play with a controller" });
        expect(controller).toBeDisabled();
        expect(controller).toHaveAccessibleDescription("Connect a controller first");
        expect(screen.queryByRole("combobox", { name: "Controller type" })).not.toBeInTheDocument();
        // The one choice there is takes the focus.
        const control = screen.getByRole("button", { name: "Use keyboard and mouse" });
        expect(control).toHaveFocus();
        await userEvent.click(control);
        expect(vm.requestControl).toHaveBeenCalledWith(bob.userId);
        expect(vm.requestToPlay).not.toHaveBeenCalled();
    });

    it("says the keyboard and mouse need this device verified, rather than asking in vain", async () => {
        const { vm } = renderGuest(offer({ controlNeedsVerifiedDevice: true }));
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        const control = screen.getByRole("button", { name: "Use keyboard and mouse" });
        expect(control).toBeDisabled();
        expect(control).toHaveAccessibleDescription(
            "Needs this device to be verified. Verify it in Settings, under Sessions.",
        );
        await userEvent.click(screen.getByRole("button", { name: "Play with a controller" }));
        expect(vm.requestToPlay).toHaveBeenCalledWith(bob.userId);
        expect(vm.requestControl).not.toHaveBeenCalled();
    });

    it("does not offer control the sharer cannot give", async () => {
        const { vm } = renderGuest(offer({ control: false }));
        await userEvent.click(screen.getByRole("button", { name: "Join in" }));
        expect(screen.queryByRole("button", { name: "Use keyboard and mouse" })).not.toBeInTheDocument();
        expect(vm.requestToPlay).toHaveBeenCalledWith(bob.userId);
    });

    it("waits for control", () => {
        renderGuest({ kind: "requesting", hostName: "Bob", control: true });
        expect(screen.getByText("Waiting for Bob to give you control…")).toBeInTheDocument();
    });

    it("says nothing about a missing controller while playing with the keyboard and mouse", () => {
        renderGuest(playing({ controllerConnected: false, status: "waiting" }));
        expect(screen.queryByText("Controller disconnected")).not.toBeInTheDocument();
        expect(screen.queryByText("Let go of every button to start")).not.toBeInTheDocument();
        expect(screen.getByText("Control")).toBeInTheDocument();
    });

    it("says the sharer took back control", () => {
        renderGuest({ kind: "ended", hostName: "Bob", reason: "reclaimed" });
        expect(screen.getByText("Bob took back control")).toBeInTheDocument();
    });

    describe("capturing", () => {
        let lockedElement: Element | null = null;
        beforeEach(() => {
            lockedElement = null;
            vi.spyOn(document, "pointerLockElement", "get").mockImplementation(() => lockedElement);
            vi.spyOn(HTMLElement.prototype, "requestPointerLock").mockImplementation(() => {
                lockedElement = screen.getByTestId("remote-play-capture");
                document.dispatchEvent(new Event("pointerlockchange"));
                return Promise.resolve();
            });
            vi.spyOn(document, "exitPointerLock").mockImplementation(() => {
                lockedElement = null;
                document.dispatchEvent(new Event("pointerlockchange"));
            });
        });
        afterEach(() => {
            vi.restoreAllMocks();
            vi.useRealTimers();
        });

        it("takes the keyboard and mouse on a click, sends them, and tells how to let go", async () => {
            const { vm } = renderGuest(playing());
            const layer = screen.getByRole("button", { name: "Click to control Bob's computer" });
            expect(layer).toHaveAccessibleDescription("Esc gives your mouse back");
            await userEvent.click(layer);
            expect(vm.setControlCaptured).toHaveBeenLastCalledWith(true);
            expect(
                within(screen.getByRole("status")).getByText("You're controlling Bob's computer"),
            ).toBeInTheDocument();
            expect(screen.getByText("Esc to release")).toBeInTheDocument();

            fireEvent.keyDown(document, { code: "KeyW" });
            fireEvent.keyDown(document, { code: "KeyW", repeat: true });
            fireEvent.keyUp(document, { code: "KeyW" });
            expect(vi.mocked(vm.controlKey).mock.calls).toEqual([
                ["KeyW", true],
                ["KeyW", false],
            ]);
            // Escape belongs to the browser here: it gives the pointer back and the game never sees it.
            fireEvent.keyDown(document, { code: "Escape" });
            expect(vm.controlKey).not.toHaveBeenCalledWith("Escape", true);

            fireEvent.mouseMove(document, { movementX: 3, movementY: -2 });
            expect(vm.controlMove).toHaveBeenCalledWith(3, -2);
            fireEvent.mouseDown(document, { button: 2 });
            expect(vm.controlButton).toHaveBeenCalledWith(2, true);
            fireEvent.wheel(document, { deltaY: 100, deltaMode: 0 });
            expect(vm.controlWheel).toHaveBeenCalledWith(0, 100, 0);

            document.exitPointerLock();
            await screen.findByRole("button", { name: "Click to control Bob's computer" });
            expect(vm.setControlCaptured).toHaveBeenLastCalledWith(false);
            fireEvent.keyDown(document, { code: "KeyA" });
            expect(vm.controlKey).not.toHaveBeenCalledWith("KeyA", true);
        });

        it("captures only the keyboard without locking or forwarding the pointer", async () => {
            const keyboardOnly = { controller: false, keyboard: true, mouse: false, clipboard: false };
            const { vm } = renderGuest(playing({ permissions: keyboardOnly }));
            const layer = screen.getByRole("button", { name: "Click to control Bob's computer" });
            expect(layer).toHaveAccessibleDescription("Press Esc to release your keyboard.");
            await userEvent.click(layer);
            expect(HTMLElement.prototype.requestPointerLock).not.toHaveBeenCalled();
            expect(vm.setControlCaptured).toHaveBeenLastCalledWith(true);
            expect(layer).toHaveFocus();
            // No pointer mode to pick, even when the host reports its cursor.
            act(() =>
                vm.setSnapshot({
                    ...vm.getSnapshot(),
                    guests: {
                        [bob.userId]: playing({
                            permissions: keyboardOnly,
                            captured: true,
                            cursor: { status: "visible" },
                        }),
                    },
                }),
            );
            expect(screen.queryByRole("combobox", { name: "Mouse mode" })).not.toBeInTheDocument();
            fireEvent.keyDown(layer, { code: "F8" });
            expect(vm.controlKey).toHaveBeenLastCalledWith("F8", true);
            fireEvent.keyDown(layer, { code: "KeyW" });
            expect(vm.controlKey).toHaveBeenCalledWith("KeyW", true);
            fireEvent.mouseDown(layer, { button: 0 });
            expect(vm.controlButton).not.toHaveBeenCalled();
            fireEvent.keyDown(layer, { code: "Escape" });
            expect(vm.setControlCaptured).toHaveBeenLastCalledWith(false);
        });

        it("automatically locks and unlocks and lets F8 override the host's cursor visibility", () => {
            const { vm } = renderGuest(playing({ captured: true, cursor: { status: "visible" } }));
            const layer = screen.getByTestId("remote-play-capture");
            layer.focus();
            expect(document.pointerLockElement).toBeNull();
            const showCursor = (status: "visible" | "hidden"): void => {
                act(() =>
                    vm.setSnapshot({
                        ...vm.getSnapshot(),
                        guests: { [bob.userId]: playing({ captured: true, cursor: { status } }) },
                    }),
                );
            };
            showCursor("hidden");
            expect(document.pointerLockElement).toBe(layer);
            showCursor("visible");
            expect(document.pointerLockElement).toBeNull();
            expect(vm.setControlCaptured).not.toHaveBeenCalledWith(false);

            const mode = screen.getByRole("combobox", { name: "Mouse mode" });
            fireEvent.keyDown(document, { code: "F8" });
            expect(mode).toHaveValue("relative");
            expect(document.pointerLockElement).toBe(layer);
            fireEvent.keyDown(document, { code: "F8" });
            expect(mode).toHaveValue("absolute");
            expect(document.pointerLockElement).toBeNull();
            showCursor("hidden");
            expect(document.pointerLockElement).toBeNull();
            expect(vm.controlKey).not.toHaveBeenCalledWith("F8", true);
        });

        it("positions the local cursor on the call picture and ignores clicks and wheel input in the bars", () => {
            const shape = { hash: "a".repeat(64), png: "CURSOR", x: 2, y: 3 };
            const vm = makeVm({
                guests: { [bob.userId]: playing({ captured: true, cursor: { status: "visible", shape } }) },
            });
            const view = render(
                <div>
                    <video data-remote-play-video="call" />
                    <RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} />
                </div>,
            );
            const video = view.container.querySelector("video")!;
            vi.spyOn(video, "videoWidth", "get").mockReturnValue(400);
            vi.spyOn(video, "videoHeight", "get").mockReturnValue(200);
            vi.spyOn(video, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 200, 400, 400));
            const layer = screen.getByTestId("remote-play-capture");
            layer.focus();

            fireEvent.mouseMove(layer, { clientX: 300, clientY: 400 });
            expect(vm.controlPoint).toHaveBeenLastCalledWith({ x: 32768, y: 32768 });
            expect(layer).toHaveAttribute("data-in-picture", "true");
            expect(layer.style.getPropertyValue("--remote-play-cursor")).toContain("CURSOR");
            fireEvent.mouseDown(layer, { button: 0, clientX: 300, clientY: 320 });
            expect(vm.controlButton).toHaveBeenLastCalledWith(0, true);
            fireEvent.mouseUp(layer, { button: 0, clientX: 300, clientY: 220 });
            expect(vm.controlButton).toHaveBeenLastCalledWith(0, false);

            vi.mocked(vm.controlButton).mockClear();
            fireEvent.mouseDown(layer, { button: 0, clientX: 300, clientY: 220 });
            fireEvent.wheel(layer, { deltaY: 100, clientX: 300, clientY: 220 });
            expect(vm.controlButton).not.toHaveBeenCalled();
            expect(vm.controlWheel).not.toHaveBeenCalled();
            expect(layer).not.toHaveAttribute("data-in-picture");
        });

        it("offers only relative input when the host uses Wayland", () => {
            renderGuest(playing({ cursor: { status: "wayland" } }));
            expect(screen.getByText("Wayland hosts support relative mouse mode only")).toBeInTheDocument();
            expect(screen.queryByRole("combobox", { name: "Mouse mode" })).not.toBeInTheDocument();
        });

        it("gives the pointer back when the game lets go by itself", async () => {
            const { vm, rerender } = renderGuest(playing());
            await userEvent.click(screen.getByRole("button", { name: "Click to control Bob's computer" }));
            vm.setSnapshot({ ...vm.getSnapshot(), guests: { [bob.userId]: playing({ captured: true }) } });
            rerender(<RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} />);
            vm.setSnapshot({ ...vm.getSnapshot(), guests: { [bob.userId]: playing({ captured: false }) } });
            rerender(<RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} />);
            expect(document.exitPointerLock).toHaveBeenCalled();
        });

        it("gives the pointer back when the game ends", async () => {
            const { vm, rerender } = renderGuest(playing());
            await userEvent.click(screen.getByRole("button", { name: "Click to control Bob's computer" }));
            vm.setSnapshot({
                ...vm.getSnapshot(),
                guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "reclaimed" } },
            });
            rerender(<RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} />);
            expect(document.exitPointerLock).toHaveBeenCalled();
            expect(vm.setControlCaptured).toHaveBeenLastCalledWith(false);
        });

        it("in fullscreen with the keyboard locked, sends a tap of Escape and lets go on holding it", async () => {
            const keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
            Object.defineProperty(navigator, "keyboard", { configurable: true, value: keyboard });
            try {
                const { vm } = renderGuest(playing(), stage({ fullscreen: true, session: true }));
                await userEvent.click(screen.getByRole("button", { name: "Click to control Bob's computer" }));
                await screen.findByText("Hold Esc to release");
                expect(keyboard.lock).toHaveBeenCalled();

                fireEvent.keyDown(document, { code: "Escape" });
                fireEvent.keyUp(document, { code: "Escape" });
                expect(vi.mocked(vm.controlKey).mock.calls).toEqual([
                    ["Escape", true],
                    ["Escape", false],
                ]);

                vi.useFakeTimers();
                fireEvent.keyDown(document, { code: "Escape" });
                vi.advanceTimersByTime(1000);
                expect(document.exitPointerLock).toHaveBeenCalled();
                expect(vm.controlKey).toHaveBeenCalledTimes(2);
                vi.useRealTimers();
                await waitFor(() => expect(keyboard.unlock).toHaveBeenCalled());
            } finally {
                Reflect.deleteProperty(navigator, "keyboard");
            }
        });
    });

    it("goes back to the game from the call", async () => {
        const withStage = stage();
        renderGuest(playing(), withStage);
        expect(screen.queryByRole("button", { name: "Game controls" })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Back to the game" }));
        expect(withStage.openSession).toHaveBeenCalledOnce();
    });

    it("plays windowed as well as fullscreen, with the game's menu either way", async () => {
        const windowed = stage({ session: true });
        const permissions = { controller: true, keyboard: true, mouse: true, clipboard: false };
        renderGuest(playing({ permissions }), windowed);
        await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
        // Each granted input has its own row in the menu: no list of them on top.
        expect(screen.queryByText("Controller · Keyboard · Mouse")).not.toBeInTheDocument();
        const fullscreen = screen.getByRole("switch", { name: "Fullscreen" });
        expect(fullscreen).not.toBeChecked();
        await userEvent.click(fullscreen);
        expect(windowed.toggleFullscreen).toHaveBeenCalledOnce();
        await userEvent.click(screen.getByRole("button", { name: "Show the call" }));
        expect(windowed.showCall).toHaveBeenCalledOnce();
    });

    it("shows the game straight from the host when it comes that way, with its figures", async () => {
        const direct = { ...NO_FIGURES, fps: 59.6, rttMs: 4.2, decodeMs: 1.24, kbps: 18_400, codec: "H264" };
        const { vm, rerender } = renderGuest(playing({ direct }));
        const picture = screen.getByTestId("remote-play-picture");
        expect(picture.tagName).toBe("VIDEO");
        expect(vm.attachPicture).toHaveBeenCalledWith(picture);
        const summary = "Direct · 60 fps · H264 · 18.4 Mbps · network 4 ms · decode 1.2 ms";
        expect(screen.getByText("Direct")).toHaveAttribute("title", `${summary}\n${SHORTCUT_HINT}`);

        // Fullscreen, the applet says how the game comes.
        rerender(
            <RemotePlayTileOverlay
                vm={vm}
                share={bob.userId}
                displayName="Bob"
                local={false}
                stage={stage({ fullscreen: true, session: true })}
            />,
        );
        await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
        expect(screen.getByTestId("remote-play-connection")).toHaveTextContent(summary);
    });

    it("leaves the call's picture alone, and says so, while the game comes through the call", async () => {
        const { vm } = renderGuest(playing(), stage({ fullscreen: true, session: true }));
        expect(screen.queryByTestId("remote-play-picture")).not.toBeInTheDocument();
        expect(vm.attachPicture).not.toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
        expect(screen.getByTestId("remote-play-connection")).toHaveTextContent(
            "Through the call server: a direct connection to Bob could not be made yet",
        );
    });

    it("lets go of the picture when the direct connection closes", () => {
        const { vm } = renderGuest(playing({ direct: NO_FIGURES }));
        expect(screen.getByText("Direct")).toHaveAttribute("title", `Direct\n${SHORTCUT_HINT}`);
        act(() => vm.setSnapshot({ ...vm.getSnapshot(), guests: { [bob.userId]: playing() } }));
        expect(screen.queryByTestId("remote-play-picture")).not.toBeInTheDocument();
        expect(vm.attachPicture).toHaveBeenLastCalledWith(null);
    });

    it("shows the connection's figures over the game when asked, from the badge, the applet or the shortcut", async () => {
        const direct = {
            ...NO_FIGURES,
            fps: 60,
            rttMs: 4,
            decodeMs: 1.25,
            bufferMs: 3,
            kbps: 18_400,
            codec: "H264",
            width: 1920,
            height: 1080,
            lossPercent: 0.4,
        };
        const { vm } = renderGuest(playing({ direct, roundTripMs: 9 }));
        expect(screen.queryByTestId("remote-play-stats")).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Direct" }));
        expect(vm.toggleStatsOverlay).toHaveBeenCalledTimes(1);

        act(() => vm.setSnapshot({ ...vm.getSnapshot(), statsOverlay: true }));
        const stats = screen.getByTestId("remote-play-stats");
        expect(stats).toHaveAccessibleName("Connection details");
        expect(figuresOf(stats)).toEqual({
            "Connection": "Direct",
            "Network": "4 ms",
            "Controller": "9 ms",
            "Frame rate": "60 fps",
            "Decode": "1.3 ms",
            "Waiting to show": "3.0 ms",
            "Bitrate": "18.4 Mbps",
            "Resolution": "1920×1080",
            "Codec": "H264",
            "Lost": "0.4%",
        });
        expect(screen.getByRole("button", { name: "Direct" })).toHaveAttribute("aria-pressed", "true");

        // The shortcut works even while the game has the keyboard, and the game never gets it.
        const gameKeys = vi.fn();
        document.addEventListener("keydown", gameKeys);
        await userEvent.keyboard("{Control>}{Alt>}s{/Alt}{/Control}");
        document.removeEventListener("keydown", gameKeys);
        expect(vm.toggleStatsOverlay).toHaveBeenCalledTimes(2);
        expect(gameKeys.mock.calls.map(([event]) => event.code)).not.toContain("KeyS");
    });

    it("says the game comes through the call in the figures, while it does", () => {
        const vm = makeVm({ guests: { [bob.userId]: playing({ roundTripMs: 20 }) }, statsOverlay: true });
        render(<RemotePlayTileOverlay vm={vm} share={bob.userId} displayName="Bob" local={false} />);
        expect(figuresOf(screen.getByTestId("remote-play-stats"))).toEqual({
            Connection: "Through the call",
            Network: "–",
            Controller: "20 ms",
        });
    });

    it("in fullscreen, shows who talks and folds the controls into an applet", async () => {
        const withStage = stage({ fullscreen: true, session: true });
        const { vm } = renderGuest(playing(), withStage);
        expect(screen.queryByRole("button", { name: "Stop playing" })).not.toBeInTheDocument();
        const voice = screen.getByRole("list", { name: "Voice" });
        expect(within(voice).getByText("Bob")).toBeInTheDocument();
        expect(within(voice).queryByText("Carol")).not.toBeInTheDocument();

        const applet = screen.getByRole("button", { name: "Game controls" });
        expect(applet).toHaveAttribute("aria-expanded", "false");
        await userEvent.click(applet);
        const panel = screen.getByRole("dialog", { name: "Bob's computer" });
        expect(applet).toHaveAttribute("aria-expanded", "true");
        expect(within(within(panel).getByRole("region", { name: "Input" })).getByText("Connected")).toBeInTheDocument();
        expect(panel).toContainElement(document.activeElement as HTMLElement);

        await userEvent.click(within(panel).getByRole("radio", { name: "Always" }));
        expect(vm.setVoiceOverlay).toHaveBeenCalledWith("always");
        await userEvent.click(within(panel).getByRole("button", { name: "Mute" }));
        expect(withStage.toggleMic).toHaveBeenCalled();
        await userEvent.click(within(panel).getByRole("button", { name: "Deafen" }));
        expect(withStage.toggleDeafened).toHaveBeenCalled();
        fireEvent.change(within(panel).getByRole("slider", { name: "Game sound" }), { target: { value: "40" } });
        expect(withStage.setVolume).toHaveBeenCalledWith(40);
        expect(within(panel).getByRole("switch", { name: "Fullscreen" })).toBeChecked();
        await userEvent.click(within(panel).getByRole("switch", { name: "Fullscreen" }));
        expect(withStage.toggleFullscreen).toHaveBeenCalled();

        await userEvent.keyboard("{Escape}");
        expect(screen.queryByRole("dialog", { name: "Bob's computer" })).not.toBeInTheDocument();
        expect(applet).toHaveFocus();

        await userEvent.click(applet);
        await userEvent.click(screen.getByRole("button", { name: "Stop playing" }));
        expect(vm.leaveGame).toHaveBeenCalled();
        // The session ends with the game.
        expect(withStage.closeSession).toHaveBeenCalledOnce();
    });

    it("hides the voice overlay when turned off", () => {
        const vm = makeVm({ guests: { [bob.userId]: playing() }, voiceOverlay: "off" });
        render(
            <RemotePlayTileOverlay
                vm={vm}
                share={bob.userId}
                displayName="Bob"
                local={false}
                stage={stage({ fullscreen: true, session: true })}
            />,
        );
        expect(screen.queryByRole("list", { name: "Voice" })).not.toBeInTheDocument();
    });
});

describe("picturePoint", () => {
    it("maps through vertical and horizontal bars using the video's displayed origin", () => {
        const box = { left: 50, top: 100, width: 400, height: 400 };
        expect(picturePoint(box, 1920, 960, 50, 199)).toBeUndefined();
        expect(picturePoint(box, 1920, 960, 50, 200)).toEqual({ x: 0, y: 0 });
        expect(picturePoint(box, 1920, 960, 449.99, 399.999)).toEqual({ x: 65534, y: 65535 });
        expect(picturePoint(box, 100, 200, 149, 300)).toBeUndefined();
        expect(picturePoint(box, 100, 200, 250, 300)).toEqual({ x: 32768, y: 32768 });
        expect(picturePoint(box, 0, 0, 250, 300)).toBeUndefined();
    });
});
