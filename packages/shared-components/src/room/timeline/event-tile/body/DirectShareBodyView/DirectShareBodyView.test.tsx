import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../../../../core/viewmodel";
import {
    DirectShareBodyView,
    type DirectShareBodyState,
    type DirectShareBodyViewActions,
    type DirectShareBodyViewSnapshot,
    type DirectSharePerson,
} from "./DirectShareBodyView";

class TestViewModel extends MockViewModel<DirectShareBodyViewSnapshot> implements DirectShareBodyViewActions {
    public download = vi.fn();
    public play = vi.fn();
    public pause = vi.fn();
    public resume = vi.fn();
    public cancel = vi.fn();
    public retry = vi.fn();
    public open = vi.fn();
    public showInFolder = vi.fn();
    public stopSharing = vi.fn();
    public explain = vi.fn();
    public videoFailed = vi.fn();
}

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

const ALICE: DirectSharePerson = { id: "@alice:x", name: "Alice", colour: "rebeccapurple", presence: "online" };
const BOB: DirectSharePerson = { id: "@bob:x", name: "Bob", colour: "crimson", presence: "online" };

/** What {@link renderCard} rendered last. */
let rendered: ReturnType<typeof render>;

function renderCard(state: DirectShareBodyState, overrides: Partial<DirectShareBodyViewSnapshot> = {}): TestViewModel {
    const vm = new TestViewModel({
        name: "Create: Above and Beyond",
        kind: "folder",
        size: 2 * GB,
        fileCount: 294,
        mine: false,
        sharerName: "Alice",
        people: [ALICE],
        state,
        ...overrides,
    });
    rendered = render(<DirectShareBodyView vm={vm} />);
    return vm;
}

const file = { kind: "file", name: "world.zip", fileCount: 1 } as const;

describe("DirectShareBodyView", () => {
    it.each<[string, DirectSharePerson[], string]>([
        ["online", [ALICE], "294 files · 2 GB · Alice is online"],
        ["offline", [{ ...ALICE, presence: "offline" }], "294 files · 2 GB · Alice is offline"],
        ["unknown", [{ ...ALICE, presence: "unknown" }], "294 files · 2 GB · From Alice"],
        ["with others", [ALICE, BOB], "294 files · 2 GB · 2 people have it"],
    ])("offers the download whoever has it (%s)", (_, people, line) => {
        const vm = renderCard({ kind: "ready" }, { people });

        expect(screen.getByTitle("Create: Above and Beyond")).toBeInTheDocument();
        expect(document.querySelector("[aria-live]")).toHaveTextContent(line);
        for (const { name } of people) expect(screen.getByTitle(name)).toBeInTheDocument();
        // Someone who seems offline may still answer, so it can always be tried.
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        expect(vm.download).toHaveBeenCalled();
    });

    it("shows a download's progress and who each part came from", () => {
        const vm = renderCard(
            {
                kind: "downloading",
                done: 0.5 * GB,
                rate: 50 * MB,
                eta: 125,
                from: [
                    { id: BOB.id, bytes: 0.2 * GB },
                    { id: ALICE.id, bytes: 0.1 * GB },
                ],
            },
            { ...file, people: [ALICE, BOB] },
        );

        expect(screen.getByRole("progressbar", { name: "world.zip" })).toHaveAttribute("aria-valuenow", "25");
        expect(document.querySelector("[aria-live]")).toHaveTextContent("512 MB of 2 GB · 50 MB/s · 2 min");
        // What came before a restart comes first, in no one's colour.
        const parts = [...document.querySelectorAll('path[stroke][pathLength="100"]')];
        expect(parts.map((part) => part.getAttribute("stroke"))).toEqual([
            "var(--cpd-color-text-secondary)",
            "crimson",
            "rebeccapurple",
        ]);
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        expect(vm.pause).toHaveBeenCalled();
    });

    it.each([
        [3, "3 s"],
        [12, "15 s"],
        [57, "1 min"],
        [3 * 3600, "3 h"],
    ])("says %s seconds as %s", (eta, text) => {
        renderCard({ kind: "downloading", done: GB, rate: 0, eta, from: [] });
        expect(document.querySelector("[aria-live]")).toHaveTextContent(`1 GB of 2 GB · ${text}`);
    });

    it("resumes or cancels a paused download", () => {
        const vm = renderCard({ kind: "paused", done: 1.33 * GB });

        expect(screen.getByText("Paused at 66%")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Resume" }));
        expect(vm.resume).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancel).toHaveBeenCalled();
    });

    it("opens a finished download, or shows it in its folder", () => {
        const vm = renderCard({ kind: "complete", uploading: 0 }, file);

        expect(document.querySelector("[aria-live]")).toHaveTextContent("2 GB · Downloaded");
        fireEvent.click(screen.getByRole("button", { name: "Open" }));
        expect(vm.open).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Show in folder" }));
        expect(vm.showInFolder).toHaveBeenCalled();
    });

    it("says when a finished download is being shared on", () => {
        renderCard({ kind: "complete", uploading: 3 });
        expect(document.querySelector("[aria-live]")).toHaveTextContent("Downloaded · sending to 3 people");
    });

    it.each<[string, DirectShareBodyState, DirectSharePerson[], string, string]>([
        ["nobody yet", { kind: "sharing", to: [], rate: 0 }, [], "Shared from here", "Stop sharing"],
        ["who has it", { kind: "sharing", to: [], rate: 0 }, [BOB], "Bob has it", "Stop sharing"],
        ["how many have it", { kind: "sharing", to: [], rate: 0 }, [ALICE, BOB], "2 people have it", "Stop sharing"],
        [
            "who is getting it",
            { kind: "sharing", to: [{ person: BOB, progress: 0.5 }], rate: 3 * MB },
            [],
            "Sending to Bob · 3 MB/s",
            "Stop",
        ],
        [
            "how many are",
            {
                kind: "sharing",
                to: [
                    { person: ALICE, progress: 0.5 },
                    { person: BOB, progress: 0 },
                ],
                rate: 3 * MB,
            },
            [],
            "Sending to 2 people · 3 MB/s",
            "Stop",
        ],
    ])("tells the sharer %s, and lets them stop", (_, state, people, line, stop) => {
        const vm = renderCard(state, { mine: true, people });

        expect(screen.getByText(line)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: stop }));
        expect(vm.stopSharing).toHaveBeenCalled();
    });

    it("explains why a computer can't be reached, and tries again", () => {
        const vm = renderCard({ kind: "unreachable" });

        expect(screen.getByText("Can't reach Alice yet")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Why?" }));
        expect(vm.explain).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Try again now" }));
        expect(vm.resume).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancel).toHaveBeenCalled();
    });

    it("says who the people on the ring are", () => {
        renderCard({ kind: "ready" }, { people: [ALICE, BOB] });
        expect(screen.getByText("Who has it: Alice, Bob")).toBeInTheDocument();
        renderCard({ kind: "sharing", to: [{ person: BOB, progress: 0.5 }], rate: 1 }, { mine: true });
        expect(screen.getByText("Getting it: Bob")).toBeInTheDocument();
    });

    it("says how far along it is in little room too", () => {
        const { container } = render(<div style={{ width: 280 }} />);
        const vm = new TestViewModel({
            ...file,
            size: 2 * GB,
            mine: false,
            sharerName: "Alice",
            people: [ALICE],
            state: { kind: "downloading", done: GB, rate: 0, eta: null, from: [] },
        });
        render(<DirectShareBodyView vm={vm} />, { container: container.firstElementChild as HTMLElement });
        expect(document.querySelector("svg[stroke-width]")).not.toBeVisible();
        expect(screen.getByRole("progressbar", { name: "world.zip" })).toHaveAttribute("aria-valuenow", "50");
    });

    it("says how much space to free up, and retries", () => {
        const vm = renderCard({ kind: "no_space", needed: 2 * GB, free: 1.5 * GB });

        expect(screen.getByText("Free up 512 MB more to download it")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(vm.retry).toHaveBeenCalled();
    });

    it.each<[DirectShareBodyState, Partial<DirectShareBodyViewSnapshot>, string]>([
        [{ kind: "stopped" }, {}, "Alice stopped sharing it"],
        [{ kind: "stopped" }, { mine: true }, "You stopped sharing it"],
        [{ kind: "changed" }, {}, "Alice changed it after sharing"],
        [{ kind: "changed" }, { mine: true }, "You changed it after sharing. Share it again."],
        [{ kind: "connecting" }, {}, "Connecting to Alice…"],
        [{ kind: "connecting", to: ["Bob"] }, {}, "Connecting to Bob…"],
        [{ kind: "connecting", to: ["Bob", "Carol", "Dan"] }, {}, "Connecting to Bob and 2 others…"],
        [{ kind: "waiting" }, {}, "Starts when Alice is back"],
        [{ kind: "waiting" }, { people: [ALICE, BOB] }, "Starts when someone is back"],
        [{ kind: "checking" }, {}, "Checking every file…"],
        [{ kind: "no_space", needed: 2 * GB, free: null }, {}, "Not enough space: it needs 2 GB"],
        [{ kind: "error" }, {}, "The download stopped"],
    ])("says what is happening: %o", (state, overrides, text) => {
        renderCard(state, overrides);
        expect(screen.getByText(text)).toBeInTheDocument();
    });

    it("sends people on the web to the desktop app", () => {
        renderCard({ kind: "unsupported" }, file);
        expect(document.querySelector("[aria-live]")).toHaveTextContent(
            "2 GB · Open Aether for desktop to download it",
        );
        expect(screen.queryByRole("button")).toBeNull();
    });

    describe("for a video", () => {
        const video = { width: 1920, height: 1080, duration: 72.4, poster: "data:image/webp;base64,UklGRg==" };
        const clip = { ...file, name: "clip.mp4", people: [ALICE, BOB], video };
        const frame = (): HTMLElement => document.querySelector("img")!.parentElement!;

        it("shows a hint of it, with the orbit over it, until it is here", () => {
            const vm = renderCard({ kind: "ready" }, clip);

            expect(document.querySelector("video")).toBeNull();
            expect(document.querySelector("img")).toHaveAttribute("src", video.poster);
            expect(screen.getByText("1:12")).toBeInTheDocument();
            expect(screen.getByText("clip.mp4")).toBeInTheDocument();
            expect(document.querySelector("[aria-live]")).toHaveTextContent("2 GB · 2 people have it");
            fireEvent.click(screen.getByRole("button", { name: "Download" }));
            expect(vm.download).toHaveBeenCalled();
        });

        it.each([
            ["wide", 1920, 1080, 400, 225],
            ["tall", 1080, 1920, 180, 320],
            ["very tall", 100, 4000, 180, 320],
            ["very wide", 4000, 100, 400, 120],
            ["small", 64, 64, 320, 320],
        ])("fits a %s video in the timeline", (_, width, height, shownWidth, shownHeight) => {
            renderCard({ kind: "ready" }, { ...clip, video: { ...video, width, height } });
            expect(frame().style.width).toBe(`${shownWidth}px`);
            expect(frame().style.aspectRatio).toBe(`${shownWidth} / ${shownHeight}`);
        });

        it("plays where it is once downloaded, and can be shown in its folder", () => {
            const vm = renderCard(
                { kind: "complete", uploading: 0 },
                { ...clip, video: { ...video, src: "data:video/mp4;base64,AAAA" } },
            );

            const player = document.querySelector("video")!;
            expect(player.controls).toBe(true);
            expect(player).toHaveAccessibleName("clip.mp4");
            expect(screen.queryByText("1:12")).toBeNull();
            fireEvent.click(screen.getByRole("button", { name: "Show in folder" }));
            expect(vm.showInFolder).toHaveBeenCalled();

            fireEvent.error(player);
            expect(vm.videoFailed).toHaveBeenCalled();
        });

        it("plays while it downloads: the orbit is over it until its first frame is here, then in its corner", () => {
            const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
            const src = "data:video/mp4;base64,AAAA";
            const state: DirectShareBodyState = { kind: "downloading", done: GB, rate: MB, eta: null, from: [] };
            const vm = renderCard(state, { ...clip, playable: true, video: { ...video, src, autoplay: true } });
            const { rerender } = rendered;
            const player = document.querySelector("video")!;
            expect(player.controls).toBe(false);
            fireEvent.click(screen.getByRole("button", { name: "Pause" }));
            expect(vm.pause).toHaveBeenCalledOnce();

            screen.getByRole("button", { name: "Pause" }).focus();
            fireEvent.loadedData(player);
            // Its button went away: the keyboard goes on with the video.
            expect(player).toHaveFocus();
            expect(play).toHaveBeenCalledOnce();
            expect(document.querySelector("video")).toBe(player);
            expect(player.controls).toBe(true);
            fireEvent.click(screen.getByRole("button", { name: "Pause download" }));
            expect(vm.pause).toHaveBeenCalledTimes(2);

            const complete = new TestViewModel({ ...vm.getSnapshot(), state: { kind: "complete", uploading: 0 } });
            rerender(<DirectShareBodyView vm={complete} />);
            // The same player goes on.
            expect(document.querySelector("video")).toBe(player);
            expect(screen.getByRole("button", { name: "Show in folder" })).toBeInTheDocument();
            play.mockRestore();
        });

        it("is played from the button that would download another file", () => {
            const vm = renderCard({ kind: "ready" }, { ...clip, playable: true });
            fireEvent.click(screen.getByRole("button", { name: "Play" }));
            expect(vm.play).toHaveBeenCalledOnce();
            expect(vm.download).not.toHaveBeenCalled();
        });

        it("is played from its card when its message has no hint of it", () => {
            const vm = renderCard({ kind: "complete", uploading: 0 }, { ...clip, video: undefined, playable: true });
            fireEvent.click(screen.getByRole("button", { name: "Play" }));
            expect(vm.play).toHaveBeenCalledOnce();
        });

        it("lets the person sharing it watch it and stop", () => {
            const vm = renderCard(
                { kind: "sharing", to: [], rate: 0 },
                { ...clip, mine: true, people: [], video: { ...video, src: "data:video/mp4;base64,AAAA" } },
            );
            expect(screen.queryByRole("button", { name: "Show in folder" })).toBeNull();
            fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
            expect(vm.stopSharing).toHaveBeenCalled();
        });

        it("offers another try over the picture", () => {
            const vm = renderCard({ kind: "error" }, clip);
            fireEvent.click(screen.getByRole("button", { name: "Retry" }));
            expect(vm.retry).toHaveBeenCalled();
        });
    });
});
