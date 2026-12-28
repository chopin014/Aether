import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import type { RemotePlayViewActions, RemotePlayViewSnapshot } from "../RemotePlayView";
import type { SoundboardViewSnapshot } from "../SoundboardView";
import { WATCH_TOGETHER_TILE_ID, type WatchTogetherViewSnapshot } from "../WatchTogetherView";
import type { VoiceUserMenuViewModel, VoiceUserMenuViewSnapshot } from "../VoiceUserMenuView";
import { BaseViewModel, MockViewModel } from "../../core/viewmodel";
import {
    DesktopCallStageView,
    type DesktopCallStageParticipantTile,
    type DesktopCallStageScreenShareTile,
    type DesktopCallStageVideoAttachment,
    type DesktopCallStageViewModel,
    type DesktopCallStageViewSnapshot,
} from "./DesktopCallStageView";

class TestCallStageViewModel
    extends BaseViewModel<DesktopCallStageViewSnapshot, Record<string, never>>
    implements DesktopCallStageViewModel
{
    public joinCall = vi.fn();
    public returnToLobby = vi.fn();
    public requestDevicePermissions = vi.fn();
    public toggleRaisedHand = vi.fn();
    public sendReaction = vi.fn();
    public dismissDeviceError = vi.fn();
    public leaveCall = vi.fn();
    public reconnect = vi.fn();
    public toggleLocalAudio = vi.fn();
    public toggleLocalVideo = vi.fn();
    public toggleScreenShare = vi.fn();
    public startScreenShareWithQuality = vi.fn();
    public setLetOthersPlay = vi.fn();
    public updateScreenShareQuality = vi.fn();
    public dismissScreenShareError = vi.fn();
    public selectAudioInput = vi.fn();
    public selectAudioOutput = vi.fn();
    public selectVideoInput = vi.fn();
    public setActiveMenu = vi.fn((menu: DesktopCallStageViewSnapshot["activeMenu"]) =>
        this.snapshot.merge({ activeMenu: menu, openTileMenuId: null }),
    );
    public setOpenTileMenuId = vi.fn((id: string | null) =>
        this.snapshot.merge({ openTileMenuId: id, activeMenu: null }),
    );
    public setSpotlightTileId = vi.fn((id: string | null) =>
        this.snapshot.merge({ spotlightTileId: id, layoutMode: id ? "spotlight" : "grid" }),
    );
    public setLayoutMode = vi.fn((mode: DesktopCallStageViewSnapshot["layoutMode"]) =>
        this.snapshot.merge({ layoutMode: mode }),
    );
    public setScreenShareAudioVolume = vi.fn();
    public toggleScreenShareAudioMuted = vi.fn();
    public openInviteDialog = vi.fn();
    public ringAgain = vi.fn();
    public showRoomChat = vi.fn();
    public toggleFullscreen = vi.fn();
    public setParticipantsOpen = vi.fn((open: boolean) => this.snapshot.merge({ participantsOpen: open }));
    public renderAudioElement = () => <div data-testid="matrix-audio-renderer" />;

    public constructor(overrides: Partial<DesktopCallStageViewSnapshot> = {}) {
        super(
            {},
            {
                presentation: "channel",
                phase: "in_call",
                roomName: "General Voice",
                participantCount: 2,
                connected: true,
                reconnecting: false,
                encrypted: true,
                keyRotationSuppressed: false,
                localAudioEnabled: true,
                localVideoEnabled: false,
                localDeafened: false,
                sharingScreen: false,
                canShareScreen: true,
                miniMode: false,
                isFullscreen: false,
                layoutMode: "grid",
                spotlightTileId: null,
                activeMenu: null,
                openTileMenuId: null,
                audioInputDevices: [{ id: "mic-1", label: "Studio Mic", selected: true }],
                audioOutputDevices: [{ id: "spk-1", label: "Studio Monitors", selected: true }],
                videoInputDevices: [{ id: "cam-1", label: "HD Webcam", selected: true }],
                participants: [],
                screenShares: [],
                lobbyPreviewVideo: null,
                screenShareQuality: {
                    resolutionHeight: 1080,
                    frameRate: 30,
                    maxBitrate: null,
                    includeSystemAudio: true,
                },
                screenSharePolicyLimits: {
                    maxResolutionHeight: null,
                    maxFrameRate: null,
                    maxBitrate: null,
                },
                fatalError: null,
                screenShareError: null,
                deviceError: null,
                needsDevicePermissions: false,
                permissionError: null,
                supportsReactions: true,
                localHandRaised: false,
                ringing: null,
                callees: [],
                lobbyParticipants: [],
                participantMenu: null,
                canShareSystemAudio: true,
                ...overrides,
            },
        );
    }

    public updateSnapshot(patch: Partial<DesktopCallStageViewSnapshot>): void {
        this.snapshot.merge(patch);
    }
}

function makeParticipant(overrides: Partial<DesktopCallStageParticipantTile> = {}): DesktopCallStageParticipantTile {
    return {
        id: "user-1",
        userId: "@alice:example.org",
        displayName: "Alice",
        initialLetter: "A",
        local: false,
        speaking: false,
        audioEnabled: true,
        videoEnabled: false,
        deafened: false,
        mirror: false,
        waitingForMedia: false,
        unencryptedWarning: false,
        encryptionStatus: "okay",
        handRaisedAt: null,
        reactionEmoji: null,
        video: null,
        locallyMuted: false,
        ...overrides,
    };
}

function makeMenu(): VoiceUserMenuViewModel & { setVolume: ReturnType<typeof vi.fn> } {
    const snapshot: VoiceUserMenuViewSnapshot = {
        userId: "@alice:example.org",
        displayName: "Alice",
        isSelf: false,
        canMention: true,
        canMessage: true,
        canCall: false,
        volumePercent: 100,
        muted: false,
        soundboardMuted: false,
        videoDisabled: false,
        microphoneMuted: false,
        deafened: false,
        canVerify: false,
        isIgnored: false,
        inviteServers: [],
        roles: [],
        moveDestinations: [],
        canDisconnect: false,
        canChangeNickname: false,
    };
    return Object.assign(new MockViewModel(snapshot), {
        viewProfile: vi.fn(),
        mention: vi.fn(),
        message: vi.fn(),
        startCall: vi.fn(),
        setVolume: vi.fn(),
        toggleMuted: vi.fn(),
        toggleSoundboardMuted: vi.fn(),
        toggleVideoDisabled: vi.fn(),
        toggleMicrophoneMuted: vi.fn(),
        toggleDeafened: vi.fn(),
        editProfile: vi.fn(),
        verify: vi.fn(),
        inviteToServer: vi.fn(),
        copyUserId: vi.fn(),
        toggleIgnore: vi.fn(),
        setRole: vi.fn(),
        moveTo: vi.fn(),
        disconnect: vi.fn(),
        toggleServerMuted: vi.fn(),
        toggleServerDeafened: vi.fn(),
        changeNickname: vi.fn(),
    });
}

function makeScreenShare(overrides: Partial<DesktopCallStageScreenShareTile> = {}): DesktopCallStageScreenShareTile {
    return {
        id: "share-1",
        userId: "@bob:example.org",
        displayName: "Bob",
        initialLetter: "B",
        local: false,
        videoEnabled: true,
        audioEnabled: true,
        unencryptedWarning: false,
        encryptionStatus: "okay",
        video: null,
        hasStreamAudioVolumeControl: true,
        streamAudioVolumePercent: 80,
        streamAudioMuted: false,
        ...overrides,
    };
}

function makeRemotePlay(overrides: Partial<RemotePlayViewSnapshot> = {}) {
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
    return Object.assign(
        new MockViewModel<RemotePlayViewSnapshot>({
            host: null,
            requests: [],
            guests: {},
            voiceOverlay: "speaking",
            statsOverlay: false,
            padType: "xbox360",
            shareComputer: "off",
            ...overrides,
        }),
        actions,
    );
}

describe("DesktopCallStageView", () => {
    describe("sharing the computer", () => {
        const hostOn = {
            kind: "on",
            open: true,
            paused: false,
            seats: 4,
            players: [],
            tookBackFrom: null,
            stream: { frameRate: 60, maxHeight: null, maxKbps: null, codec: null },
            codecs: ["H264"],
        } as const;

        it("has one share button, whose options say whether others can play", () => {
            const vm = new TestCallStageViewModel({ remotePlay: makeRemotePlay(), letOthersPlay: true });
            render(<DesktopCallStageView vm={vm} />);
            expect(screen.queryByRole("button", { name: /computer/i })).not.toBeInTheDocument();
            fireEvent.click(screen.getByRole("button", { name: "Share Your Screen" }));
            expect(vm.toggleScreenShare).toHaveBeenCalledOnce();

            fireEvent.click(screen.getByRole("button", { name: "Share options" }));
            const options = screen.getByRole("dialog", { name: "Share options" });
            const letOthersPlay = within(options).getByRole("switch", { name: /Let others play/ });
            expect(letOthersPlay).toBeChecked();
            expect(letOthersPlay).toHaveAccessibleDescription(
                "People can ask to use their controller, keyboard or mouse on your computer. You approve each one.",
            );
            fireEvent.click(letOthersPlay);
            expect(vm.setLetOthersPlay).toHaveBeenCalledWith(false);
        });

        it("shows a share that nobody plays as sharing the screen", () => {
            const vm = new TestCallStageViewModel({
                remotePlay: makeRemotePlay(),
                shareComputer: "off",
                letOthersPlay: false,
                sharingScreen: true,
            });
            render(<DesktopCallStageView vm={vm} />);
            const share = screen.getByRole("button", { name: "Stop Streaming" });
            expect(share).toHaveAttribute("aria-pressed", "true");
            expect(share).toHaveTextContent("Sharing screen");
            fireEvent.click(share);
            expect(vm.toggleScreenShare).toHaveBeenCalledOnce();
        });

        it("shows a share others can play as sharing the computer", () => {
            const remotePlay = makeRemotePlay({ shareComputer: "on", host: hostOn });
            const own = makeScreenShare({ id: "share-own", userId: "@me:example.org", local: true });
            const vm = new TestCallStageViewModel({
                screenShares: [own],
                sharingScreen: true,
                remotePlay,
                shareComputer: "on",
                letOthersPlay: true,
            });
            render(<DesktopCallStageView vm={vm} />);
            expect(screen.getByText("Your computer")).toBeInTheDocument();
            const share = screen.getByTestId("call-control-screenshare");
            expect(share).toHaveAccessibleName("Stop Streaming");
            expect(share).toHaveTextContent("Sharing computer");
            fireEvent.click(share);
            expect(vm.toggleScreenShare).toHaveBeenCalledOnce();
        });

        it("shows a share that is getting ready for players as busy", () => {
            const vm = new TestCallStageViewModel({
                remotePlay: makeRemotePlay(),
                shareComputer: "starting",
                sharingScreen: true,
            });
            render(<DesktopCallStageView vm={vm} />);
            expect(screen.getByRole("button", { name: "Stop Streaming" })).toHaveAttribute("aria-busy", "true");
        });

        it("gives a game being played the whole window, fullscreen or not, without the call around it", async () => {
            const bob = makeScreenShare({ id: "share-bob", sharerIdentity: "@bob:example.org:BOB" });
            const spotlightOn = (guests: RemotePlayViewSnapshot["guests"]): TestCallStageViewModel =>
                new TestCallStageViewModel({
                    screenShares: [bob],
                    remotePlay: makeRemotePlay({ guests }),
                    isFullscreen: true,
                    spotlightTileId: "share-bob",
                    layoutMode: "spotlight",
                });
            const playing = {
                "@bob:example.org:BOB": {
                    kind: "playing",
                    hostName: "Bob",
                    seat: 2,
                    status: "applying",
                    roundTripMs: 20,
                    controllerConnected: true,
                    stalled: false,
                    reconnecting: false,
                    control: false,
                    captured: false,
                    direct: null,
                },
            } as const;
            const vm = spotlightOn(playing);
            const { unmount } = render(<DesktopCallStageView vm={vm} />);
            const stage = screen.getByTestId("aether-call-stage");
            expect(stage).toHaveAttribute("data-immersive");
            expect(screen.queryByRole("button", { name: "Disconnect" })).not.toBeInTheDocument();
            expect(screen.getByText("LIVE")).not.toBeVisible();
            // A click on the game is for the game, not for leaving the spotlight.
            expect(screen.queryByRole("button", { name: "Screen share from Bob" })).not.toBeInTheDocument();
            // Windowed, it is still the game alone, with its menu.
            expect(stage.matches(":popover-open")).toBe(false);
            act(() => vm.updateSnapshot({ isFullscreen: false }));
            expect(stage).toHaveAttribute("data-immersive");
            // Above the app around the call, not only in the call's place.
            expect(stage.matches(":popover-open")).toBe(true);
            await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
            // Asking for the call brings it back around the game.
            await userEvent.click(screen.getByRole("button", { name: "Show the call" }));
            expect(stage).not.toHaveAttribute("data-immersive");
            expect(stage.matches(":popover-open")).toBe(false);
            expect(screen.getByRole("button", { name: "Disconnect" })).toBeVisible();
            await userEvent.click(screen.getByRole("button", { name: "Back to the game" }));
            expect(stage).toHaveAttribute("data-immersive");
            expect(vm.toggleFullscreen).toHaveBeenCalledWith(stage);
            unmount();

            // Only watching: the call's controls stay at hand.
            render(<DesktopCallStageView vm={spotlightOn({})} />);
            expect(screen.getByTestId("aether-call-stage")).not.toHaveAttribute("data-immersive");
        });

        describe("with a game in the window", () => {
            afterEach(() => {
                // The browser's own functions, which some of these tests stand in for.
                vi.restoreAllMocks();
            });

            const playing = (): TestCallStageViewModel =>
                new TestCallStageViewModel({
                    screenShares: [makeScreenShare({ id: "share-bob", sharerIdentity: "@bob:example.org:BOB" })],
                    remotePlay: makeRemotePlay({
                        guests: {
                            "@bob:example.org:BOB": {
                                kind: "playing",
                                hostName: "Bob",
                                seat: 2,
                                status: "applying",
                                roundTripMs: 20,
                                controllerConnected: true,
                                stalled: false,
                                reconnecting: false,
                                control: false,
                                captured: false,
                                direct: null,
                            },
                        },
                    }),
                    isFullscreen: false,
                    spotlightTileId: "share-bob",
                    layoutMode: "spotlight",
                });

            it("leaves the top layer before going fullscreen, which the browser would refuse", async () => {
                const vm = playing();
                let refuse!: () => void;
                const openAtRequest: boolean[] = [];
                vm.toggleFullscreen = vi.fn((element: HTMLElement) => {
                    openAtRequest.push(element.matches(":popover-open"));
                    return new Promise<void>((resolve) => (refuse = resolve));
                });
                render(<DesktopCallStageView vm={vm} />);
                const stage = screen.getByTestId("aether-call-stage");
                expect(stage.matches(":popover-open")).toBe(true);
                await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
                await userEvent.click(screen.getByRole("switch", { name: /Fullscreen/ }));
                expect(openAtRequest).toEqual([false]);
                // Still out of it while the browser starts fullscreen.
                expect(stage.matches(":popover-open")).toBe(false);
                // Refused after all: the game fills the window again.
                await act(async () => refuse());
                expect(stage.matches(":popover-open")).toBe(true);
            });

            it("leaves the fullscreen that joining a game started once the game is over", async () => {
                const vm = playing();
                const [identity, state] = Object.entries(vm.getSnapshot().remotePlay!.getSnapshot().guests)[0];
                const matches = HTMLElement.prototype.matches;
                vi.spyOn(HTMLElement.prototype, "matches").mockImplementation(function (this: HTMLElement, selector) {
                    if (selector === ":fullscreen") return vm.getSnapshot().isFullscreen;
                    return matches.call(this, selector);
                });
                vm.toggleFullscreen = vi.fn(() => vm.updateSnapshot({ isFullscreen: !vm.getSnapshot().isFullscreen }));
                render(<DesktopCallStageView vm={vm} />);
                await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
                await userEvent.click(screen.getByRole("button", { name: "Show the call" }));
                await userEvent.click(screen.getByRole("button", { name: "Back to the game" }));
                expect(vm.getSnapshot().isFullscreen).toBe(true);
                // The sharer stops: nothing the guest pressed.
                act(() => vm.updateSnapshot({ remotePlay: makeRemotePlay({ guests: {} }) }));
                expect(vm.getSnapshot().isFullscreen).toBe(false);

                // Fullscreen the person chose before the game stays theirs.
                act(() => vm.updateSnapshot({ isFullscreen: true }));
                act(() => vm.updateSnapshot({ remotePlay: makeRemotePlay({ guests: { [identity]: state } }) }));
                act(() => vm.updateSnapshot({ remotePlay: makeRemotePlay({ guests: {} }) }));
                expect(vm.getSnapshot().isFullscreen).toBe(true);
            });

            it("keeps the call when the stage is fullscreen before the snapshot says so", () => {
                const matches = HTMLElement.prototype.matches;
                vi.spyOn(HTMLElement.prototype, "matches").mockImplementation(function (this: HTMLElement, selector) {
                    return selector === ":fullscreen" || matches.call(this, selector);
                });
                // As the browser does for an element that is already fullscreen.
                vi.spyOn(HTMLElement.prototype, "showPopover").mockImplementation(() => {
                    throw new DOMException("This element is already in fullscreen mode", "InvalidStateError");
                });
                render(<DesktopCallStageView vm={playing()} />);
                expect(screen.getByTestId("aether-call-stage")).toHaveAttribute("data-immersive");
            });
        });

        it("is not offered where this device cannot share its computer", () => {
            const vm = new TestCallStageViewModel({
                remotePlay: makeRemotePlay(),
                shareComputer: "unavailable",
                activeMenu: "screenshare",
            });
            render(<DesktopCallStageView vm={vm} />);
            expect(screen.getByRole("switch", { name: /Share sound/ })).toBeInTheDocument();
            expect(screen.queryByRole("switch", { name: /Let others play/ })).not.toBeInTheDocument();
        });
    });

    it("keeps audio in the main window and opens usable menus in the floating stage", async () => {
        const iframe = document.createElement("iframe");
        document.body.appendChild(iframe);
        const target = iframe.contentWindow!;
        vi.spyOn(target, "close").mockImplementation(() => {});
        vi.stubGlobal("documentPictureInPicture", { requestWindow: vi.fn().mockResolvedValue(target) });
        const vm = new TestCallStageViewModel({ participants: [makeParticipant()] });
        const { unmount } = render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByRole("button", { name: "Pop out call" }));
        await waitFor(() =>
            expect(target.document.body.querySelector('[data-testid="aether-call-stage"]')).toBeTruthy(),
        );
        expect(screen.getByTestId("matrix-audio-renderer")).toBeInTheDocument();
        const floating = within(target.document.body);
        fireEvent.click(floating.getByRole("button", { name: "More microphone options" }));
        expect(floating.getByRole("dialog")).toBeVisible();
        fireEvent.keyDown(target.document, { key: "Escape" });
        expect(floating.queryByRole("dialog")).not.toBeInTheDocument();
        await act(() => {
            target.dispatchEvent(new Event("pagehide"));
        });
        expect(screen.getByTestId("aether-call-stage")).toBeInTheDocument();
        unmount();
        vi.unstubAllGlobals();
        iframe.remove();
    });

    it("keeps solo participant tiles at widescreen proportions in a short call window", () => {
        render(
            <div style={{ "width": "1000px", "height": "600px", "--cpd-space-2x": "8px" } as React.CSSProperties}>
                <DesktopCallStageView vm={new TestCallStageViewModel({ participants: [makeParticipant()] })} />
            </div>,
        );
        const { width, height } = screen.getByTestId("videoTile").getBoundingClientRect();
        expect(width / height).toBeCloseTo(16 / 9, 1);
    });

    it("fits a stream preview and two participants beside an open chat drawer", () => {
        const vm = new TestCallStageViewModel({
            participants: [makeParticipant(), makeParticipant({ id: "p-bob", userId: "@bob:example.org" })],
            screenShares: [makeScreenShare()],
            layoutMode: "spotlight",
        });
        render(
            <div
                style={
                    {
                        "width": "480px",
                        "height": "600px",
                        "--cpd-space-4x": "16px",
                        "--cpd-space-2x": "8px",
                    } as React.CSSProperties
                }
            >
                <DesktopCallStageView vm={vm} />
            </div>,
        );
        const strip = screen.getAllByTestId("videoTile")[0].parentElement!;
        expect(strip.children).toHaveLength(3);
        expect(strip.scrollWidth).toBeLessThanOrEqual(strip.clientWidth);
        for (const tile of strip.children) {
            const bounds = tile.getBoundingClientRect();
            expect(bounds.width / bounds.height).toBeCloseTo(16 / 9, 1);
        }
    });

    it("uses the avatar's colour when the person has not chosen a profile theme", async () => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 8;
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#204060";
        context.fillRect(0, 0, 8, 8);
        const vm = new TestCallStageViewModel({ participants: [makeParticipant({ avatarUrl: canvas.toDataURL() })] });
        render(<DesktopCallStageView vm={vm} />);
        await waitFor(() =>
            expect(screen.getByTestId("videoTile").style.getPropertyValue("--call-tile-colour")).toBe("#204060"),
        );
        expect(screen.getByRole("img", { name: "Alice" })).toBeVisible();
    });

    it.each([2, 3, 4, 5, 6, 7, 8, 9, 12])("fits and centers %i equal tiles with compact rows", async (count) => {
        const vm = new TestCallStageViewModel({
            participants: Array.from({ length: count }, (_, i) => makeParticipant({ id: `person-${i}` })),
        });
        const { container, rerender } = render(
            <div style={{ "width": 1200, "height": 760, "--cpd-space-3x": "12px" } as React.CSSProperties}>
                <DesktopCallStageView vm={vm} />
            </div>,
        );
        const checkLayout = (): void => {
            const tiles = screen.getAllByTestId("videoTile").map((tile) => tile.getBoundingClientRect());
            const grid = container.querySelector<HTMLElement>("[data-count]")!;
            const bounds = grid.getBoundingClientRect();
            const gap = parseFloat(getComputedStyle(grid).gap);
            const rows = new Map<number, DOMRect[]>();
            for (const tile of tiles) {
                expect(tile.width).toBeGreaterThan(0);
                expect(tile.width).toBeCloseTo(tiles[0].width, 0);
                expect(tile.width / tile.height).toBeCloseTo(16 / 9, 1);
                expect(tile.left).toBeGreaterThanOrEqual(bounds.left - 1);
                expect(tile.right).toBeLessThanOrEqual(bounds.right + 1);
                expect(tile.top).toBeGreaterThanOrEqual(bounds.top - 1);
                expect(tile.bottom).toBeLessThanOrEqual(bounds.bottom + 1);
                const row = rows.get(tile.top) ?? [];
                row.push(tile);
                rows.set(tile.top, row);
            }
            const orderedRows = [...rows.values()];
            for (const [index, row] of orderedRows.entries()) {
                expect((row[0].left + row.at(-1)!.right) / 2).toBeCloseTo((bounds.left + bounds.right) / 2, 0);
                if (index > 0) {
                    expect(row[0].top - orderedRows[index - 1][0].bottom).toBeCloseTo(gap, 0);
                }
            }
            expect((tiles[0].top + tiles.at(-1)!.bottom) / 2).toBeCloseTo((bounds.top + bounds.bottom) / 2, 0);
        };
        await waitFor(checkLayout);
        rerender(
            <div style={{ "width": 360, "height": 640, "--cpd-space-3x": "12px" } as React.CSSProperties}>
                <DesktopCallStageView vm={vm} />
            </div>,
        );
        await waitFor(checkLayout);
        act(() => vm.updateSnapshot({ participants: vm.getSnapshot().participants.slice(0, 2) }));
        await waitFor(checkLayout);
    });

    it("uses profile colours, decorations, effects and name styles on participant tiles", () => {
        const tile = makeParticipant({
            appearance: {
                theme: { primary: "#161339", accent: "#652c9a" },
                decoration: "neon-ring",
                effect: "embers",
                nameStyle: { font: "pixel", effect: "none", colour: "#dab3ff" },
            },
        });
        const { container } = render(
            <DesktopCallStageView vm={new TestCallStageViewModel({ participants: [tile] })} />,
        );
        expect(screen.getByTestId("videoTile").style.getPropertyValue("--call-tile-colour")).toBe("#161339");
        expect(container.querySelector('[data-decoration="neon-ring"]')).toBeInTheDocument();
        expect(container.querySelector('[data-effect="embers"]')).toBeInTheDocument();
        expect(screen.getByTestId("name_tag").querySelector('[data-font="pixel"]')).toHaveTextContent(tile.displayName);
    });

    it("explains unencrypted media in text without the unexplained corner glyph or duplicate header actions", () => {
        render(
            <DesktopCallStageView
                vm={new TestCallStageViewModel({ participants: [makeParticipant({ unencryptedWarning: true })] })}
            />,
        );
        expect(screen.getByRole("status")).toHaveTextContent("Media is not end-to-end encrypted");
        expect(screen.queryByTestId("encryption-badge-@alice:example.org")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Show Chat" })).not.toBeInTheDocument();
        expect(screen.queryByText("Voice Connected")).not.toBeInTheDocument();
    });

    it("slides the stream volume out on keyboard focus without changing microphone audio", () => {
        const vm = new TestCallStageViewModel({
            participants: [makeParticipant()],
            screenShares: [makeScreenShare()],
            layoutMode: "spotlight",
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.queryByRole("slider", { name: /stream volume/i })).not.toBeInTheDocument();
        screen.getByRole("button", { name: "Mute Bob's stream audio" }).focus();
        const slider = screen.getByRole("slider", { name: /stream volume/i });
        expect(slider).not.toHaveAttribute("aria-orientation", "vertical");
        expect(slider.parentElement).toHaveTextContent("80");
        fireEvent.change(slider, { target: { value: "37" } });
        expect(vm.setScreenShareAudioVolume).toHaveBeenCalledWith(makeScreenShare().id, 37);
    });

    it("keeps a muted stream's speaker visible outside hover and shows its level as zero", () => {
        const vm = new TestCallStageViewModel({
            participants: [makeParticipant()],
            screenShares: [makeScreenShare({ streamAudioMuted: true })],
            layoutMode: "spotlight",
        });
        render(<DesktopCallStageView vm={vm} />);
        const unmute = screen.getByRole("button", { name: "Unmute Bob's stream audio" });
        expect(getComputedStyle(unmute.parentElement!).opacity).toBe("1");
        unmute.focus();
        expect(screen.getByRole("slider", { name: /stream volume/i })).toHaveValue("0");
    });

    it("keeps the voice lobby free of camera previews and in-call controls", async () => {
        const vm = new TestCallStageViewModel({ phase: "lobby", connected: false, localVideoEnabled: false });
        render(<DesktopCallStageView vm={vm} />);
        await expect.element(screen.getByTestId("lobby_joinCall")).toBeVisible();
        expect(screen.queryByText("Camera is off")).toBeNull();
        expect(screen.queryByTestId("incall_leave")).toBeNull();
        await fireEvent.click(screen.getByTestId("lobby_joinCall"));
        expect(vm.joinCall).toHaveBeenCalledOnce();
    });

    it("marks audio conversation calls for the compact avatar layout", async () => {
        const vm = new TestCallStageViewModel({ presentation: "conversation" });
        render(<DesktopCallStageView vm={vm} />);
        await expect
            .element(screen.getByTestId("aether-call-stage"))
            .toHaveAttribute("data-presentation", "conversation");
        await expect.element(screen.getByTestId("aether-call-stage")).toHaveAttribute("data-audio-only", "true");
    });

    it("opens invitations from the bottom-left call control", () => {
        const vm = new TestCallStageViewModel();
        render(
            <div
                style={
                    {
                        "width": "1000px",
                        "height": "600px",
                        "--cpd-space-4x": "16px",
                        "--cpd-space-3x": "12px",
                        "--cpd-space-2x": "8px",
                        "--cpd-space-10x": "40px",
                    } as React.CSSProperties
                }
            >
                <DesktopCallStageView vm={vm} />
            </div>,
        );

        const invite = screen.getByRole("button", { name: "Invite" });
        const microphone = screen.getByRole("button", { name: "Mute microphone" });
        expect(invite.getBoundingClientRect().left).toBeLessThan(microphone.getBoundingClientRect().left);
        expect(invite.getBoundingClientRect().bottom).toBeCloseTo(microphone.getBoundingClientRect().bottom, -1);
        fireEvent.click(invite);
        expect(vm.openInviteDialog).toHaveBeenCalledOnce();
    });

    it("renders lobby state with join button and triggers joinCall", () => {
        const vm = new TestCallStageViewModel({ phase: "lobby" });
        render(<DesktopCallStageView vm={vm} />);

        const joinBtn = screen.getByTestId("lobby_joinCall");
        expect(joinBtn).toBeInTheDocument();
        fireEvent.click(joinBtn);
        expect(vm.joinCall).toHaveBeenCalledTimes(1);
    });

    it.each(["okay", "connecting", "key_missing", "key_invalid", "password_invalid"] as const)(
        "omits encryption badges from participants and screen shares with status %s",
        (encryptionStatus) => {
            const vm = new TestCallStageViewModel({
                participants: [makeParticipant({ encryptionStatus, audioEnabled: false })],
                screenShares: [makeScreenShare({ encryptionStatus })],
            });
            const { container } = render(<DesktopCallStageView vm={vm} />);
            expect(screen.getByTestId("videoTile")).toBeInTheDocument();
            expect(screen.getByTestId("call-tile-screenshare-@bob:example.org")).toBeInTheDocument();
            expect(container.querySelector('[data-testid^="encryption-badge-"]')).not.toBeInTheDocument();
            expect(screen.queryByLabelText("Negotiating encryption keys...")).not.toBeInTheDocument();
            expect(screen.queryByLabelText("Waiting for encryption key")).not.toBeInTheDocument();
            expect(screen.queryByLabelText("Decryption failed (invalid encryption key)")).not.toBeInTheDocument();
            expect(screen.getByLabelText("Microphone muted")).toBeInTheDocument();
        },
    );

    it("keeps video attachment mounted without detaching/reattaching across speaking state updates", () => {
        const videoHandle: DesktopCallStageVideoAttachment = {
            attach: vi.fn(),
            detach: vi.fn(),
        };
        const participant = makeParticipant({
            id: "p-1",
            videoEnabled: true,
            speaking: false,
            video: videoHandle,
        });
        const vm = new TestCallStageViewModel({
            participants: [participant],
        });

        render(<DesktopCallStageView vm={vm} />);
        expect(videoHandle.attach).toHaveBeenCalledTimes(1);
        expect(videoHandle.detach).not.toHaveBeenCalled();

        // Flip speaking state with the same stable video handle reference
        act(() => {
            vm.updateSnapshot({
                participants: [
                    {
                        ...participant,
                        speaking: true,
                        soundboardPlaying: true,
                        video: videoHandle,
                    },
                ],
            });
        });

        expect(screen.getByTestId("videoTile")).toHaveAttribute("data-soundboard", "true");
        act(() => vm.updateSnapshot({ participants: [{ ...participant, speaking: true }] }));
        expect(screen.getByTestId("videoTile")).not.toHaveAttribute("data-soundboard");
        expect(videoHandle.attach).toHaveBeenCalledTimes(1);
        expect(videoHandle.detach).not.toHaveBeenCalled();
    });

    it("exposes independent participant microphone and screen share stream volume controls", () => {
        const vm = new TestCallStageViewModel({
            participants: [makeParticipant({ id: "p-bob", displayName: "Bob" })],
            screenShares: [makeScreenShare({ id: "s-bob", displayName: "Bob" })],
            openTileMenuId: "s-bob",
        });

        render(<DesktopCallStageView vm={vm} />);

        const slider = screen.getByRole("slider");
        fireEvent.change(slider, { target: { value: "45" } });
        expect(vm.setScreenShareAudioVolume).toHaveBeenCalledWith("s-bob", 45);
        expect(slider).toHaveAttribute("max", "200");
    });
    it("reports device failures with a dismiss action and preserves supported call actions", () => {
        const vm = new TestCallStageViewModel({ deviceError: "Microphone disconnected" });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByRole("alert").textContent).toContain("Could not change the device: Microphone disconnected");
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(vm.dismissDeviceError).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole("button", { name: "Reactions" }));
        fireEvent.click(screen.getByRole("button", { name: "Raise hand" }));
        fireEvent.click(screen.getByRole("button", { name: "Send reaction 👍" }));
        expect(vm.toggleRaisedHand).toHaveBeenCalledOnce();
        expect(vm.sendReaction).toHaveBeenCalledWith("👍");
    });

    it("disables system audio for the current Electron video-only capture", () => {
        const vm = new TestCallStageViewModel({ activeMenu: "screenshare", canShareSystemAudio: false });
        render(<DesktopCallStageView vm={vm} />);
        const sound = screen.getByRole("switch", { name: /Share sound/ });
        expect(sound).toBeDisabled();
        expect(sound).not.toBeChecked();
        expect(sound).toHaveAccessibleDescription("This desktop capture shares video only.");
    });

    it("shows ended and permission-denied states with working recovery actions", () => {
        const vm = new TestCallStageViewModel({ phase: "ended", permissionError: "Permission denied" });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByRole("alert").textContent).toContain("Permission denied");
        fireEvent.click(screen.getByRole("button", { name: "Return to lobby" }));
        expect(vm.returnToLobby).toHaveBeenCalledOnce();
        act(() => vm.updateSnapshot({ phase: "lobby", needsDevicePermissions: true }));
        fireEvent.click(screen.getByRole("button", { name: "Allow microphone access" }));
        expect(vm.requestDevicePermissions).toHaveBeenCalledOnce();
    });

    it("detaches only its own video element when a track is replaced or the view unmounts", () => {
        const first = { attach: vi.fn(), detach: vi.fn() };
        const next = { attach: vi.fn(), detach: vi.fn() };
        const participant = makeParticipant({ videoEnabled: true, video: first });
        const vm = new TestCallStageViewModel({ participants: [participant] });
        const { unmount } = render(<DesktopCallStageView vm={vm} />);
        const element = first.attach.mock.calls[0][0];
        act(() => vm.updateSnapshot({ participants: [{ ...participant, video: next }] }));
        expect(first.detach).toHaveBeenCalledWith(element);
        expect(next.attach).toHaveBeenCalledWith(element);
        unmount();
        expect(next.detach).toHaveBeenCalledWith(element);
    });
    it("offers custom deployment limits below every standard quality preset", () => {
        const vm = new TestCallStageViewModel({
            activeMenu: "screenshare",
            screenShareQuality: {
                resolutionHeight: 540,
                frameRate: 12,
                maxBitrate: 750_000,
                includeSystemAudio: false,
            },
            screenSharePolicyLimits: { maxResolutionHeight: 540, maxFrameRate: 12, maxBitrate: 750_000 },
        });
        render(<DesktopCallStageView vm={vm} />);
        // Quality is folded away under a summary of what is chosen.
        const quality = screen.getByRole("button", { name: /Stream Quality/ });
        expect(quality.textContent).toContain("540p · 12 FPS · 750 kbps");
        expect(screen.queryByRole("button", { name: "540p" })).not.toBeInTheDocument();
        fireEvent.click(quality);
        expect(quality).toHaveAttribute("aria-expanded", "true");
        for (const name of ["540p", "12 FPS", "750 kbps"]) {
            expect(screen.getByRole("button", { name })).toBeEnabled();
            expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
        }
        expect(screen.getByRole("button", { name: "720p" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "15 FPS" })).toBeDisabled();
    });
    it("selects input, output and camera devices and restores focus when a menu closes", () => {
        const vm = new TestCallStageViewModel();
        render(<DesktopCallStageView vm={vm} />);
        const micTrigger = screen.getByRole("button", { name: "More microphone options" });
        fireEvent.click(micTrigger);
        expect(screen.getByRole("dialog", { name: "Input Device" })).toHaveFocus();
        fireEvent.click(screen.getByRole("menuitemradio", { name: /Studio Mic/ }));
        expect(vm.selectAudioInput).toHaveBeenCalledWith("mic-1");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        fireEvent.click(micTrigger);
        fireEvent.click(screen.getByRole("menuitemradio", { name: /Studio Monitors/ }));
        expect(vm.selectAudioOutput).toHaveBeenCalledWith("spk-1");
        fireEvent.click(screen.getByRole("button", { name: "More camera options" }));
        fireEvent.click(screen.getByRole("menuitemradio", { name: /HD Webcam/ }));
        expect(vm.selectVideoInput).toHaveBeenCalledWith("cam-1");
        fireEvent.click(micTrigger);
        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(micTrigger).toHaveFocus();
        fireEvent.click(micTrigger);
        fireEvent.pointerDown(screen.getByTestId("aether-call-stage"));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("opens a person's full menu from their options button and from a right click", () => {
        const participant = makeParticipant();
        const vm = new TestCallStageViewModel({ participants: [participant] });
        render(<DesktopCallStageView vm={vm} />);
        const trigger = screen.getByRole("button", { name: "Options for Alice" });
        trigger.focus();
        fireEvent.click(trigger);
        expect(vm.setOpenTileMenuId).toHaveBeenLastCalledWith("user-1");
        fireEvent.contextMenu(screen.getByRole("button", { name: "Participant Alice" }), { clientX: 40, clientY: 50 });
        expect(vm.setOpenTileMenuId).toHaveBeenCalledTimes(2);

        const menu = makeMenu();
        act(() => vm.updateSnapshot({ openTileMenuId: "user-1", participantMenu: menu }));
        const slider = screen.getByRole("slider", { name: "Volume for Alice" });
        expect(slider).toHaveAttribute("max", "200");
        fireEvent.change(slider, { target: { value: "150" } });
        expect(menu.setVolume).toHaveBeenCalledWith(150);

        // The options button closes the menu it opened instead of reopening it.
        fireEvent.pointerDown(trigger);
        fireEvent.click(trigger);
        expect(vm.setOpenTileMenuId).toHaveBeenLastCalledWith(null);
    });

    it("marks a person muted for this user only", () => {
        const vm = new TestCallStageViewModel({ participants: [makeParticipant({ locallyMuted: true })] });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByLabelText("Muted by you")).toBeInTheDocument();
    });

    it("previews who is already in the call in the lobby", () => {
        const people = ["Insect", "Jay", "nicha", "WW", "LiTz"].map((name) => ({
            userId: `@${name}:example.org`,
            displayName: name,
            initialLetter: name[0],
        }));
        const vm = new TestCallStageViewModel({ phase: "lobby", connected: false, lobbyParticipants: people });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByTestId("call-lobby-backdrop")).toBeInTheDocument();
        expect(screen.getAllByTestId("lobby-participant")).toHaveLength(3);
        expect(screen.getByText("+2")).toBeInTheDocument();
        expect(screen.getByText("Insect, Jay and 3 others are in voice")).toBeInTheDocument();

        act(() => vm.updateSnapshot({ lobbyParticipants: people.slice(0, 2) }));
        expect(screen.getAllByTestId("lobby-participant")).toHaveLength(2);
        expect(screen.getByText("Insect and Jay are in voice")).toBeInTheDocument();

        act(() => vm.updateSnapshot({ lobbyParticipants: people.slice(0, 1) }));
        expect(screen.getByText("Insect is in voice")).toBeInTheDocument();

        act(() => vm.updateSnapshot({ lobbyParticipants: [], participantCount: 0 }));
        expect(screen.queryByTestId("lobby-participant")).toBeNull();
        expect(screen.getByText("No one else is in this voice channel yet.")).toBeInTheDocument();
    });

    it("applies quality choices and starts or stops sharing through the same menu", () => {
        const vm = new TestCallStageViewModel({ activeMenu: "screenshare" });
        render(<DesktopCallStageView vm={vm} />);
        // Sound is on unless the person turns it off.
        const sound = screen.getByRole("switch", { name: /Share sound/ });
        expect(sound).toBeChecked();
        fireEvent.click(screen.getByRole("button", { name: /Stream Quality/ }));
        fireEvent.click(screen.getByRole("button", { name: "720p" }));
        fireEvent.click(screen.getByRole("button", { name: "15 FPS" }));
        fireEvent.click(screen.getByRole("button", { name: "1.5 Mbps" }));
        fireEvent.click(sound);
        expect(vm.updateScreenShareQuality.mock.calls).toEqual([
            [{ resolutionHeight: 720 }],
            [{ frameRate: 15 }],
            [{ maxBitrate: 1_500_000 }],
            [{ includeSystemAudio: false }],
        ]);
        fireEvent.click(screen.getByRole("button", { name: "Go Live" }));
        expect(vm.startScreenShareWithQuality).toHaveBeenCalledWith(
            expect.objectContaining({ resolutionHeight: 1080, frameRate: 30 }),
        );
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        act(() => vm.updateSnapshot({ activeMenu: "screenshare", sharingScreen: true }));
        const stop = screen.getByTestId("screenshare-menu-action-btn");
        expect(stop).toHaveTextContent("Stop Streaming");
        fireEvent.click(stop);
        expect(vm.toggleScreenShare).toHaveBeenCalledOnce();
    });

    it("handles screen spotlight, stream mute and recovery banners without losing other participants", () => {
        const video = { attach: vi.fn(), detach: vi.fn() };
        const vm = new TestCallStageViewModel({
            participants: [makeParticipant({ waitingForMedia: true })],
            screenShares: [makeScreenShare({ video })],
            screenShareError: "Capture denied",
            reconnecting: true,
            keyRotationSuppressed: true,
            ringing: "ringing",
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(video.attach).toHaveBeenCalledOnce();
        expect(screen.getByText("Connecting media...")).toBeVisible();
        expect(screen.getByText("Reconnecting...")).toBeVisible();
        expect(screen.getByText("Calling…")).toBeVisible();
        expect(screen.getByRole("alert").textContent).toContain("Capture denied");
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(vm.dismissScreenShareError).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole("button", { name: "Expand stream" }));
        expect(vm.setSpotlightTileId).toHaveBeenCalledWith("share-1");
        expect(screen.getAllByTestId("videoTile")).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: "Return to grid" }));
        expect(vm.setSpotlightTileId).toHaveBeenLastCalledWith(null);
        fireEvent.click(screen.getByRole("button", { name: "Mute Bob's stream audio" }));
        expect(vm.toggleScreenShareAudioMuted).toHaveBeenCalledWith("share-1");
        fireEvent.click(screen.getByRole("button", { name: "Focus View" }));
        expect(vm.setLayoutMode).toHaveBeenCalledWith("spotlight");
    });

    it("rings a conversation's callee as a faded, pulsing avatar until they join", () => {
        const me = makeParticipant({ id: "me", userId: "@me:example.org", displayName: "Me", local: true });
        const vm = new TestCallStageViewModel({
            presentation: "conversation",
            participants: [me],
            ringing: "ringing",
            callees: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" }],
        });
        render(<DesktopCallStageView vm={vm} />);
        const callee = screen.getByRole("img", { name: "Calling Bob" });
        expect(callee).toBeVisible();
        expect(getComputedStyle(callee.querySelector("span")!.parentElement!).opacity).toBe("0.8");
        expect(screen.getByText("Calling…")).toBeVisible();

        act(() =>
            vm.updateSnapshot({
                ringing: null,
                callees: [],
                participants: [me, makeParticipant({ userId: "@bob:example.org", displayName: "Bob" })],
            }),
        );
        expect(screen.queryByRole("img", { name: "Calling Bob" })).toBeNull();
        expect(screen.getByRole("button", { name: "Participant Bob" })).toBeVisible();
        expect(screen.queryByText("Calling…")).toBeNull();
    });

    it("stops saying Calling once the ringing has timed out", () => {
        render(
            <DesktopCallStageView
                vm={new TestCallStageViewModel({ presentation: "conversation", ringing: "timeout" })}
            />,
        );
        expect(screen.queryByText("Calling…")).toBeNull();
        expect(screen.getByText("No answer")).toBeVisible();
    });

    it("says the call was declined and offers to ring someone who is not in the call again", () => {
        const me = makeParticipant({ id: "me", userId: "@me:example.org", displayName: "Me", local: true });
        const vm = new TestCallStageViewModel({
            presentation: "conversation",
            participants: [me],
            ringing: "decline",
            callees: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B", ringing: false }],
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByText("Call declined")).toBeVisible();
        expect(screen.queryByRole("img", { name: "Calling Bob" })).toBeNull();
        const callee = screen.getByRole("group", { name: "Bob is not in the call" });
        fireEvent.click(within(callee).getByRole("button", { name: "Ring" }));
        expect(vm.ringAgain).toHaveBeenCalledOnce();
    });

    it("keeps someone who is not in the call, and the button to ring them, beside a focused screen share", () => {
        const me = makeParticipant({ id: "me", userId: "@me:example.org", displayName: "Me", local: true });
        const vm = new TestCallStageViewModel({
            presentation: "conversation",
            participants: [me],
            screenShares: [makeScreenShare({ id: "share-1", userId: "@me:example.org" })],
            layoutMode: "spotlight",
            spotlightTileId: "share-1",
            callees: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B", ringing: false }],
        });
        render(<DesktopCallStageView vm={vm} />);
        const strip = screen.getByTestId("call-filmstrip");
        const callee = within(strip).getByRole("group", { name: "Bob is not in the call" });
        fireEvent.click(within(callee).getByRole("button", { name: "Ring" }));
        expect(vm.ringAgain).toHaveBeenCalledOnce();
    });

    it("shows one badge on a conversation's avatars instead of names: the state that says the most", () => {
        const muted = makeParticipant({ audioEnabled: false });
        const vm = new TestCallStageViewModel({ presentation: "conversation", participants: [muted] });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByTestId("name_tag")).not.toBeVisible();
        expect(screen.getByLabelText("Microphone muted")).toBeVisible();
        // The name is still there for assistive technology.
        expect(screen.getByRole("button", { name: "Participant Alice" })).toBeInTheDocument();

        act(() => vm.updateSnapshot({ participants: [{ ...muted, deafened: true }] }));
        expect(screen.getByLabelText("Deafened")).toBeVisible();
        expect(screen.queryByLabelText("Microphone muted")).not.toBeInTheDocument();

        act(() => vm.updateSnapshot({ participants: [{ ...muted, deafened: true, locallyMuted: true }] }));
        expect(screen.getByLabelText("Muted by you")).toBeVisible();
        expect(screen.queryByLabelText("Deafened")).not.toBeInTheDocument();
    });

    it.each([
        ["a voice channel", { presentation: "channel" as const }, {}],
        ["a conversation with video", { presentation: "conversation" as const }, { videoEnabled: true }],
    ])("shows mute and deafen side by side in %s", (_, stage, participant) => {
        const vm = new TestCallStageViewModel({
            ...stage,
            participants: [makeParticipant({ audioEnabled: false, deafened: true, ...participant })],
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByLabelText("Microphone muted")).toBeVisible();
        expect(screen.getByLabelText("Deafened")).toBeVisible();
    });

    it("exposes fatal recovery only for recoverable engine failures", () => {
        const fatalError = {
            code: "lost",
            title: "Connection lost",
            message: "Network unavailable",
            canReconnect: true,
        };
        const vm = new TestCallStageViewModel({ phase: "error", fatalError });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByRole("alert").textContent).toContain("Network unavailable");
        fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
        expect(vm.reconnect).toHaveBeenCalledOnce();
        act(() => vm.updateSnapshot({ fatalError: { ...fatalError, canReconnect: false } }));
        expect(screen.queryByRole("button", { name: "Try Again" })).not.toBeInTheDocument();
        fireEvent.click(screen.getAllByRole("button", { name: "Disconnect" })[0]);
        expect(vm.leaveCall).toHaveBeenCalledOnce();
    });

    it("wires call navigation and local media controls while preview video remains engine owned", () => {
        const preview = { attach: vi.fn(), detach: vi.fn() };
        const vm = new TestCallStageViewModel({ phase: "lobby", localVideoEnabled: true, lobbyPreviewVideo: preview });
        const { unmount } = render(<DesktopCallStageView vm={vm} />);
        expect(preview.attach).toHaveBeenCalledWith(screen.getByTestId("lobby-preview-video"));
        act(() => vm.updateSnapshot({ phase: "in_call" }));
        fireEvent.click(screen.getByRole("button", { name: "Turn Off Camera" }));
        fireEvent.click(screen.getByRole("button", { name: "Mute microphone" }));
        fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
        expect(vm.toggleLocalVideo).toHaveBeenCalledOnce();
        expect(vm.toggleLocalAudio).toHaveBeenCalledOnce();
        expect(vm.toggleFullscreen).toHaveBeenCalledWith(screen.getByTestId("aether-call-stage"));
        unmount();
        expect(preview.detach).toHaveBeenCalledOnce();
    });
});

it("opens the soundboard directly from the in-call toolbar", () => {
    const soundboard = Object.assign(
        new MockViewModel<SoundboardViewSnapshot>({
            query: "",
            libraries: [],
            suggested: [{ id: "quack", name: "Quack", emoji: "🦆", libraryId: "builtin" }],
            volume: 80,
            busy: false,
            muted: false,
            uploadLibraryId: "",
            uploadName: "",
            uploadEmoji: "🔊",
        }),
        {
            open: vi.fn(),
            setLibrary: vi.fn(),
            setQuery: vi.fn(),
            setVolume: vi.fn(),
            play: vi.fn(),
            setUploadLibrary: vi.fn(),
            setUploadName: vi.fn(),
            setUploadEmoji: vi.fn(),
            upload: vi.fn(),
            edit: vi.fn(),
            setClipVolume: vi.fn(),
            setClipRange: vi.fn(),
            previewClip: vi.fn(),
            stopClipPreview: vi.fn(),
            cancelClip: vi.fn(),
            saveClip: vi.fn(),
            remove: vi.fn(),
        },
    );
    const vm = new TestCallStageViewModel({ soundboard });
    render(<DesktopCallStageView vm={vm} />);
    fireEvent.click(screen.getByRole("button", { name: "Soundboard" }));
    expect(vm.setActiveMenu).toHaveBeenCalledWith("soundboard");
    expect(screen.getByRole("dialog", { name: "Soundboard" })).toBeVisible();
    expect(screen.getByRole("searchbox")).toHaveFocus();
    const soundButton = screen.getByRole("button", { name: "Quack" });
    soundButton.focus();
    act(() => vm.updateSnapshot({ roomName: "Renamed room" }));
    expect(soundButton).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Quack" }));
    expect(soundboard.play).toHaveBeenCalledOnce();
});

describe("Focused view", () => {
    const share = (): DesktopCallStageScreenShareTile => makeScreenShare();

    it("tucks the strip of other tiles away under a focused one, and brings it back", () => {
        const vm = new TestCallStageViewModel({
            screenShares: [share()],
            participants: [makeParticipant()],
            layoutMode: "spotlight",
            spotlightTileId: share().id,
            participantsOpen: true,
        });
        render(<DesktopCallStageView vm={vm} />);
        const strip = screen.getByTestId("call-filmstrip");
        expect(strip).toHaveAttribute("data-open", "true");
        fireEvent.click(screen.getByRole("button", { name: "Hide Members" }));
        expect(vm.setParticipantsOpen).toHaveBeenCalledWith(false);
        expect(strip).not.toHaveAttribute("data-open");
        expect(screen.getByRole("button", { name: "Show Members" })).toHaveAttribute("aria-pressed", "true");
        // The tiles stay mounted so their video keeps playing.
        expect(screen.getByTestId("videoTile")).toBeInTheDocument();
    });

    it("marks a sharer's tile LIVE and brings their screen into focus from it", () => {
        const vm = new TestCallStageViewModel({
            screenShares: [share()],
            participants: [
                makeParticipant({ screenShareTileId: share().id }),
                makeParticipant({ id: "user-2", userId: "@bob:example.org", displayName: "Bob" }),
            ],
            layoutMode: "spotlight",
            spotlightTileId: "user-2",
        });
        render(<DesktopCallStageView vm={vm} />);
        const live = screen.getByRole("button", { name: "Watch Alice's stream" });
        expect(live).toHaveTextContent("LIVE");
        expect(screen.queryByTestId("participant-live-@bob:example.org")).toBeNull();
        fireEvent.click(live);
        expect(vm.setSpotlightTileId).toHaveBeenLastCalledWith(share().id);
    });

    it("offers the user their own stream from their tile", () => {
        const vm = new TestCallStageViewModel({
            screenShares: [makeScreenShare({ id: "own", local: true })],
            participants: [makeParticipant({ local: true, screenShareTileId: "own" })],
        });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByRole("button", { name: "Show your stream" }));
        expect(vm.setSpotlightTileId).toHaveBeenLastCalledWith("own");
    });

    it("goes fullscreen on the tile that is double-clicked", () => {
        const vm = new TestCallStageViewModel({ screenShares: [share()], participants: [makeParticipant()] });
        vm.toggleFullscreen = vi.fn();
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.doubleClick(screen.getByRole("button", { name: "Participant Alice" }));
        expect(vm.setSpotlightTileId).toHaveBeenLastCalledWith(makeParticipant().id);
        expect(vm.toggleFullscreen).toHaveBeenCalledWith(screen.getByTestId("aether-call-stage"));
    });
});

describe("Watch together", () => {
    function makeWatchTogether(overrides: Partial<WatchTogetherViewSnapshot> = {}) {
        return Object.assign(
            new MockViewModel<WatchTogetherViewSnapshot>({
                connected: true,
                active: true,
                title: "Big Buck Bunny",
                sourceName: "YouTube",
                playing: true,
                ended: false,
                startingIn: null,
                buffering: false,
                hasVideo: true,
                embedHandlesClicks: true,
                position: 10,
                duration: 600,
                rate: 1,
                rates: [1, 1.5],
                hasPrevious: false,
                hasNext: false,
                queue: [{ id: "i1", title: "Big Buck Bunny", addedBy: "Alice", current: true }],
                volume: 70,
                deafened: false,
                draft: "",
                adding: false,
                ...overrides,
            }),
            {
                setDraft: vi.fn(),
                submitDraft: vi.fn(),
                setWholePlaylist: vi.fn(),
                cancelAdd: vi.fn(),
                addLink: vi.fn((text: string) =>
                    text.startsWith("https://youtu.be/")
                        ? ("added" as const)
                        : text.includes("/playlist?")
                          ? ("review" as const)
                          : false,
                ),
                togglePlaying: vi.fn(),
                seek: vi.fn(),
                setRate: vi.fn(),
                next: vi.fn(),
                previous: vi.fn(),
                playItem: vi.fn(),
                removeItem: vi.fn(),
                stop: vi.fn(),
                setVolume: vi.fn(),
                attachPlayer: vi.fn(),
                siteGoBack: vi.fn(),
                siteOpenShared: vi.fn(),
                siteShareThisPage: vi.fn(),
                setObscured: vi.fn(),
                openSource: vi.fn(),
            },
        );
    }

    function paste(target: EventTarget, text: string): Event {
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
        target.dispatchEvent(event);
        return event;
    }

    it("puts the shared player in the spotlight, over its own tile", () => {
        const watchTogether = makeWatchTogether();
        const vm = new TestCallStageViewModel({
            watchTogether,
            watchTogetherActive: true,
            layoutMode: "spotlight",
            spotlightTileId: WATCH_TOGETHER_TILE_ID,
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByTestId("call-tile-watch-together")).toHaveAttribute("data-focused", "true");
        expect(screen.getByTestId("watch-together-player")).not.toHaveAttribute("data-compact");
        expect(watchTogether.attachPlayer).toHaveBeenCalled();
    });

    it("shrinks the player into the filmstrip when someone else is focused, and focuses it on click", async () => {
        const watchTogether = makeWatchTogether();
        const vm = new TestCallStageViewModel({
            watchTogether,
            watchTogetherActive: true,
            layoutMode: "spotlight",
            participants: [makeParticipant()],
            spotlightTileId: makeParticipant().id,
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.getByTestId("watch-together-player")).toHaveAttribute("data-compact", "true");
        fireEvent.click(await screen.findByRole("button", { name: "Show the shared player" }));
        expect(vm.setSpotlightTileId).toHaveBeenCalledWith(WATCH_TOGETHER_TILE_ID);
    });

    it("focuses the player from its own controls when it is a grid tile", async () => {
        const vm = new TestCallStageViewModel({
            watchTogether: makeWatchTogether(),
            watchTogetherActive: true,
            layoutMode: "grid",
            participants: [makeParticipant()],
        });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(await screen.findByRole("button", { name: "Show the shared player" }));
        expect(vm.setSpotlightTileId).toHaveBeenCalledWith(WATCH_TOGETHER_TILE_ID);
    });

    it("has no tile or player until something is shared", () => {
        const vm = new TestCallStageViewModel({ watchTogether: makeWatchTogether({ active: false }) });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.queryByTestId("call-tile-watch-together")).not.toBeInTheDocument();
        expect(screen.queryByTestId("watch-together-player")).not.toBeInTheDocument();
    });

    it("opens the panel from the call controls", () => {
        const watchTogether = makeWatchTogether({ active: false, queue: [] });
        const vm = new TestCallStageViewModel({ watchTogether });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByRole("button", { name: "Watch together" }));
        expect(vm.setActiveMenu).toHaveBeenCalledWith("watch_together");
        expect(screen.getByTestId("watch-together-panel")).toBeVisible();
        expect(screen.getByLabelText("Watch or listen together")).toHaveFocus();
    });

    it("plays a link pasted while the call is focused, but leaves pastes into text fields alone", () => {
        const watchTogether = makeWatchTogether({ active: false });
        const vm = new TestCallStageViewModel({ watchTogether });
        render(<DesktopCallStageView vm={vm} />);
        const stage = screen.getByTestId("aether-call-stage");
        expect(paste(stage, "https://youtu.be/aqz-KE-bpKQ").defaultPrevented).toBe(true);
        expect(watchTogether.addLink).toHaveBeenCalledWith("https://youtu.be/aqz-KE-bpKQ");
        expect(paste(stage, "just some text").defaultPrevented).toBe(false);
        const input = document.createElement("input");
        stage.appendChild(input);
        paste(input, "https://youtu.be/aqz-KE-bpKQ");
        expect(watchTogether.addLink).toHaveBeenCalledTimes(2);
    });

    it("opens the panel to confirm a pasted playlist", () => {
        const watchTogether = makeWatchTogether({ active: false });
        const vm = new TestCallStageViewModel({ watchTogether });
        render(<DesktopCallStageView vm={vm} />);
        const stage = screen.getByTestId("aether-call-stage");
        expect(paste(stage, "https://youtu.be/aqz-KE-bpKQ").defaultPrevented).toBe(true);
        expect(vm.setActiveMenu).not.toHaveBeenCalled();
        expect(paste(stage, "https://www.youtube.com/playlist?list=PL123").defaultPrevented).toBe(true);
        expect(vm.setActiveMenu).toHaveBeenCalledWith("watch_together");
    });
});

describe("Watching streams", () => {
    class WatchingViewModel extends TestCallStageViewModel {
        public watchStream = vi.fn();
        public stopWatchingStream = vi.fn();
        public watchStreamOf = vi.fn();
    }

    it("offers someone's stream with a button to watch it instead of showing it", () => {
        const video = { attach: vi.fn(), detach: vi.fn() };
        const vm = new WatchingViewModel({ screenShares: [makeScreenShare({ video, watching: false })] });
        render(<DesktopCallStageView vm={vm} />);

        const offer = screen.getByTestId("call-tile-stream-offer-@bob:example.org");
        expect(offer).toHaveAttribute("data-watching", "false");
        expect(within(offer).getByText("Bob is live")).toBeInTheDocument();
        expect(within(offer).getByText("LIVE")).toBeInTheDocument();
        // The stream is not played on the stage; only its preview is taken.
        expect(screen.queryByTestId("screenshare-video-@bob:example.org")).toBeNull();
        expect(screen.getByTestId("stream-preview-@bob:example.org")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Mute Bob's stream audio" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Watch Bob's stream" }));
        expect(vm.watchStream).toHaveBeenCalledWith("share-1");
    });

    /** Bob's invitation to join in on his computer. */
    const openOffer = {
        kind: "offer",
        open: true,
        full: false,
        busy: false,
        hasController: true,
        control: false,
        controlNeedsVerifiedDevice: false,
    } as const;

    it("lets people join a shared computer they do not watch yet, which watches it", () => {
        const requestToPlay = vi.fn();
        const vm = new WatchingViewModel({
            screenShares: [makeScreenShare({ sharerIdentity: "@bob:example.org:BOB", watching: false })],
            remotePlay: Object.assign(
                makeRemotePlay({
                    guests: {
                        "@bob:example.org:BOB": openOffer,
                    },
                }),
                { requestToPlay },
            ),
        });
        render(<DesktopCallStageView vm={vm} />);
        const offer = screen.getByTestId("call-tile-stream-offer-@bob:example.org");
        fireEvent.click(within(offer).getByTestId("remote-play-join"));
        expect(vm.watchStream).toHaveBeenCalledWith("share-1");
        expect(vm.setSpotlightTileId).toHaveBeenCalledWith("share-1");
        expect(requestToPlay).toHaveBeenCalledWith("@bob:example.org:BOB");
    });

    it.each([640, 340, 240])("keeps watching and joining apart on an offered stream %d pixels wide", (width) => {
        const vm = new WatchingViewModel({
            layoutMode: "grid",
            screenShares: [makeScreenShare({ sharerIdentity: "@bob:example.org:BOB", watching: false })],
            remotePlay: makeRemotePlay({ guests: { "@bob:example.org:BOB": openOffer } }),
        });
        render(
            <div style={{ width, height: width }}>
                <DesktopCallStageView vm={vm} />
            </div>,
        );
        const tile = screen.getByTestId("call-tile-stream-offer-@bob:example.org");
        // The size under test, whatever the grid would give it.
        tile.style.cssText = `position: fixed; inset: 0 auto auto 0; z-index: 99; width: ${width}px; height: ${(width * 9) / 16}px`;
        const watch = screen.getByTestId("stream-watch-@bob:example.org").getBoundingClientRect();
        const invitation = screen.getByTestId("remote-play-offer").getBoundingClientRect();
        const box = tile.getBoundingClientRect();
        expect(invitation.top).toBeGreaterThanOrEqual(watch.bottom);
        expect(watch.top).toBeGreaterThanOrEqual(box.top);
        expect(invitation.bottom).toBeLessThanOrEqual(box.bottom);
    });

    it("watches someone's stream from the LIVE button on their tile", () => {
        const vm = new WatchingViewModel({
            participants: [makeParticipant({ screenShareTileId: "share-1" })],
            screenShares: [makeScreenShare({ watching: false })],
        });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByTestId("participant-live-@alice:example.org"));
        expect(vm.watchStream).toHaveBeenCalledWith("share-1");
    });

    it("never focuses a stream that is only offered", () => {
        const vm = new WatchingViewModel({
            layoutMode: "spotlight",
            spotlightTileId: "share-1",
            participants: [makeParticipant()],
            screenShares: [makeScreenShare({ watching: false })],
        });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.queryByRole("button", { name: "Stop watching Bob's stream" })).toBeNull();
        expect(screen.getByTestId("call-tile-stream-offer-@bob:example.org")).toBeInTheDocument();
    });

    it("stops watching a stream from its tile and from the focused stream", () => {
        const vm = new WatchingViewModel({ screenShares: [makeScreenShare({ watching: true })] });
        render(<DesktopCallStageView vm={vm} />);

        fireEvent.click(screen.getByTestId("stream-stop-@bob:example.org"));
        expect(vm.stopWatchingStream).toHaveBeenCalledWith("share-1");
        expect(vm.setSpotlightTileId).not.toHaveBeenCalled();

        act(() => vm.updateSnapshot({ layoutMode: "spotlight", spotlightTileId: "share-1" }));
        const stop = screen.getByRole("button", { name: "Stop watching Bob's stream" });
        expect(stop).toHaveTextContent("Stop Watching");
        fireEvent.click(stop);
        expect(vm.stopWatchingStream).toHaveBeenCalledTimes(2);
    });

    it("stops the user's own stream from the same controls", () => {
        const vm = new WatchingViewModel({
            sharingScreen: true,
            layoutMode: "spotlight",
            spotlightTileId: "share-1",
            screenShares: [makeScreenShare({ local: true, userId: "@me:example.org", displayName: "Me" })],
        });
        render(<DesktopCallStageView vm={vm} />);
        const stop = screen.getByTestId("stream-stop-@me:example.org");
        expect(stop).toHaveTextContent("Stop Streaming");
        fireEvent.click(stop);
        expect(vm.toggleScreenShare).toHaveBeenCalledOnce();
        expect(vm.stopWatchingStream).not.toHaveBeenCalled();
    });

    it("stops sharing the computer when that is what the user's stream is", () => {
        const vm = new WatchingViewModel({
            sharingScreen: true,
            shareComputer: "on",
            screenShares: [makeScreenShare({ local: true, userId: "@me:example.org", displayName: "Me" })],
        });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByTestId("stream-stop-@me:example.org"));
        expect(vm.toggleScreenShare).toHaveBeenCalledOnce();
    });

    it("shows a watched stream fullscreen from its tile", () => {
        const vm = new WatchingViewModel({ screenShares: [makeScreenShare({ watching: true })] });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByTestId("stream-fullscreen-@bob:example.org"));
        expect(vm.setSpotlightTileId).toHaveBeenCalledWith("share-1");
        expect(vm.toggleFullscreen).toHaveBeenCalledOnce();
    });

    it("puts another stream in the place of the fullscreen one, staying fullscreen", () => {
        const vm = new WatchingViewModel({
            isFullscreen: true,
            layoutMode: "grid",
            screenShares: [makeScreenShare({ watching: true })],
        });
        render(<DesktopCallStageView vm={vm} />);
        fireEvent.click(screen.getByTestId("stream-fullscreen-@bob:example.org"));
        expect(vm.setSpotlightTileId).toHaveBeenCalledWith("share-1");
        expect(vm.toggleFullscreen).not.toHaveBeenCalled();
    });

    it("pops a watched stream out into a window of its own where the app can", async () => {
        const enabled = vi.spyOn(document, "pictureInPictureEnabled", "get").mockReturnValue(true);
        const request = vi
            .spyOn(HTMLVideoElement.prototype, "requestPictureInPicture")
            .mockResolvedValue({} as PictureInPictureWindow);
        try {
            const vm = new WatchingViewModel({
                screenShares: [makeScreenShare({ watching: true, video: { attach: vi.fn(), detach: vi.fn() } })],
            });
            render(<DesktopCallStageView vm={vm} />);
            fireEvent.click(screen.getByRole("button", { name: "Pop Out Stream" }));
            await waitFor(() => expect(request).toHaveBeenCalledOnce());
        } finally {
            enabled.mockRestore();
            request.mockRestore();
        }
    });

    it("pops out the game's picture straight from its host while the user plays on the stream", async () => {
        const enabled = vi.spyOn(document, "pictureInPictureEnabled", "get").mockReturnValue(true);
        const popped: HTMLVideoElement[] = [];
        const request = vi.spyOn(HTMLVideoElement.prototype, "requestPictureInPicture").mockImplementation(function (
            this: HTMLVideoElement,
        ) {
            if (this.disablePictureInPicture) return Promise.reject(new DOMException("", "InvalidStateError"));
            popped.push(this);
            return Promise.resolve({} as PictureInPictureWindow);
        });
        try {
            const remotePlay = makeRemotePlay({
                guests: {
                    "@bob:example.org": {
                        kind: "playing",
                        hostName: "Bob",
                        seat: 2,
                        status: "applying",
                        roundTripMs: 20,
                        controllerConnected: true,
                        stalled: false,
                        reconnecting: false,
                        control: false,
                        captured: false,
                        direct: {
                            fps: 60,
                            rttMs: 4,
                            kbps: 18_000,
                            codec: "H264",
                            width: 1920,
                            height: 1080,
                            decodeMs: 1,
                            encodeMs: null,
                            lossPercent: null,
                            bufferMs: null,
                            relayed: null,
                            limitedBy: null,
                        },
                    },
                },
            });
            const vm = new WatchingViewModel({
                screenShares: [makeScreenShare({ watching: true, video: { attach: vi.fn(), detach: vi.fn() } })],
                remotePlay,
                layoutMode: "spotlight",
                spotlightTileId: "share-1",
            });
            render(<DesktopCallStageView vm={vm} />);
            // The game fills the window alone; the stream's own buttons are there once the call shows around it.
            expect(screen.queryByRole("button", { name: "Pop Out Stream" })).toBeNull();
            await userEvent.click(screen.getByRole("button", { name: "Game controls" }));
            await userEvent.click(screen.getByRole("button", { name: "Show the call" }));
            fireEvent.click(screen.getByRole("button", { name: "Pop Out Stream" }));
            await waitFor(() => expect(request).toHaveBeenCalledOnce());
            // The call's own picture is paused meanwhile; the one that moves goes.
            expect(popped).toEqual([screen.getByTestId("remote-play-picture")]);
        } finally {
            enabled.mockRestore();
            request.mockRestore();
        }
    });

    it("offers no pop out where the app cannot show one", () => {
        const enabled = vi.spyOn(document, "pictureInPictureEnabled", "get").mockReturnValue(false);
        try {
            const vm = new WatchingViewModel({ screenShares: [makeScreenShare({ watching: true })] });
            render(<DesktopCallStageView vm={vm} />);
            expect(screen.queryByRole("button", { name: "Pop Out Stream" })).toBeNull();
        } finally {
            enabled.mockRestore();
        }
    });

    it("lists who is live in the lobby, to join and watch them", () => {
        const vm = new WatchingViewModel({
            phase: "lobby",
            connected: false,
            liveStreamers: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" }],
        });
        render(<DesktopCallStageView vm={vm} />);
        const live = screen.getByTestId("call-lobby-live");
        expect(within(live).getByText("Bob")).toBeInTheDocument();
        fireEvent.click(within(live).getByRole("button", { name: "Watch Bob's stream" }));
        expect(vm.watchStreamOf).toHaveBeenCalledWith("@bob:example.org");
    });

    it("lists nobody in the lobby when no one is live", () => {
        const vm = new WatchingViewModel({ phase: "lobby", connected: false, liveStreamers: [] });
        render(<DesktopCallStageView vm={vm} />);
        expect(screen.queryByTestId("call-lobby-live")).toBeNull();
    });
});
