// @vitest-environment happy-dom

// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { WatchTogetherViewModel } from "./WatchTogetherViewModel";
import { WatchTogetherInCall } from "../../activities/watch-together/WatchTogetherInCall";
import { CallEvent, type ElementCall } from "../../models/Call";
import SettingsStore from "../../settings/SettingsStore";
import type { SoundboardTransport } from "../../audio/soundboard/SoundboardTransport";
import type { WatchPlayer, WatchPlayerEvent, WatchPlayerStatus } from "../../activities/watch-together/WatchPlayer";
import { SitePlayer } from "../../activities/watch-together/SitePlayer";
import type { SiteViewApi, SiteViewEvent } from "shared-types";
import {
    encodeMessage,
    parseMessage,
    WATCH_MAX_ITEMS,
    WATCH_STATE,
    type WatchState,
} from "../../activities/watch-together/WatchTogetherProtocol";
import { PlaylistResolveError } from "../../activities/watch-together/YouTubePlaylistResolver";

class StubPlayer implements WatchPlayer {
    public readonly element = document.createElement("div");
    public itemId: string | null = null;
    public itemRef: string | null = null;
    public volume = 1;
    public statusValue: Partial<WatchPlayerStatus> = {};
    public constructor(public readonly source: "youtube" | "media" | "site") {}
    public load(item: { id: string; ref: string }): void {
        this.itemId = item.id;
        this.itemRef = item.ref;
    }
    public play(): void {}
    public pause(): void {}
    public seek(): void {}
    public setRate(): void {}
    public setVolume(volume: number): void {
        this.volume = volume;
    }
    public status(): WatchPlayerStatus {
        return {
            ready: true,
            playing: true,
            buffering: false,
            time: 12,
            duration: 300,
            rate: 1,
            hasVideo: true,
            ...this.statusValue,
        };
    }
    public subscribe(_listener: (event: WatchPlayerEvent) => void): () => void {
        return () => {};
    }
    public dispose(): void {}
}

describe("WatchTogetherViewModel", () => {
    let client: MatrixClient;
    let call: ElementCall;
    let vm: WatchTogetherViewModel;
    let sent: Uint8Array[];
    let receive: (payload: Uint8Array, sender: string) => void;
    let players: StubPlayer[];
    let deafened: boolean;
    let deafenWatcher: () => void;
    let resolvePlaylist: ReturnType<typeof vi.fn<(list: string, signal: AbortSignal) => Promise<string[]>>>;

    const transport = (): SoundboardTransport => ({
        send: async (payload) => {
            sent.push(payload);
        },
        subscribe: (listener) => {
            receive = listener;
            return () => {};
        },
    });
    const lastState = (): WatchState => {
        const states = sent.map(parseMessage).filter((m) => m?.type === WATCH_STATE);
        return (states.at(-1) as { state: WatchState }).state;
    };
    /** Bob's change on top of the newest state anyone sent, as his client would make it. */
    let latestRemote: WatchState | undefined;
    const remote = (patch: Partial<WatchState>): void => {
        const base = latestRemote && latestRemote.revision > lastState().revision ? latestRemote : lastState();
        latestRemote = { ...base, ...patch, revision: base.revision + 1, author: "@bob:example.org", origin: "zzz" };
        receive(encodeMessage({ type: WATCH_STATE, state: latestRemote }), "@bob:example.org");
    };

    beforeEach(() => {
        latestRemote = undefined;
        localStorage.clear();
        sent = [];
        players = [];
        deafened = false;
        client = stubClient();
        vi.mocked(client.getRoom).mockReturnValue({
            getMember: (userId: string) => ({ rawDisplayName: userId === "@bob:example.org" ? "Bob" : "Me" }),
        } as never);
        call = Object.assign(new EventEmitter(), {
            roomId: "!voice:example.org",
            soundboardTransport: transport(),
        }) as unknown as ElementCall;
        vi.spyOn(SettingsStore, "getValue").mockImplementation(((name: string) =>
            name === "desktopDeafened" ? deafened : undefined) as never);
        vi.spyOn(SettingsStore, "watchSetting").mockImplementation(((_: string, __: unknown, cb: () => void) => {
            deafenWatcher = cb;
            return "watch";
        }) as never);
        vi.spyOn(SettingsStore, "unwatchSetting").mockImplementation(() => {});
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ title: "Big Buck Bunny", author_name: "Blender" }), { status: 200 }),
        );
        resolvePlaylist = vi.fn();
        vm = new WatchTogetherViewModel({
            client,
            call,
            resolvePlaylist: (list, signal) => resolvePlaylist(list, signal),
            createPlayer: (source) => {
                const player = new StubPlayer(source);
                players.push(player);
                return player;
            },
        });
    });

    afterEach(() => {
        vm.dispose();
        vi.restoreAllMocks();
    });

    it("can be found from the chat while the call is open", async () => {
        const { vm: shared, release } = WatchTogetherViewModel.acquire({ client, call });
        const link = "https://youtu.be/aqz-KE-bpKQ";
        expect(WatchTogetherInCall.instance.linkFor(link)).toBe(link);
        await expect(WatchTogetherInCall.instance.show(link)).resolves.toBe(true);
        expect(shared.getSnapshot().active).toBe(true);
        await expect(WatchTogetherInCall.instance.show(link)).resolves.toBe(true);
        expect(shared.getSnapshot().queue).toHaveLength(2);
        await expect(shared.showLink("not a link")).resolves.toBe(false);
        release();
        expect(WatchTogetherInCall.instance.linkFor(link)).toBeUndefined();
    });

    it("plays a pasted YouTube link for everyone, with its title", async () => {
        expect(vm.getSnapshot()).toMatchObject({ connected: true, active: false });
        expect(vm.addLink("https://youtu.be/aqz-KE-bpKQ")).toBe("added");
        await vi.waitFor(() => expect(vm.getSnapshot().active).toBe(true));
        expect(lastState().items[0]).toMatchObject({
            source: "youtube",
            ref: "aqz-KE-bpKQ",
            title: "Big Buck Bunny",
            channel: "Blender",
            addedBy: client.getSafeUserId(),
        });
        expect(vm.getSnapshot()).toMatchObject({
            title: "Big Buck Bunny",
            subtitle: "Blender",
            sourceName: "YouTube",
            embedHandlesClicks: true,
            thumbnailUrl: "https://i.ytimg.com/vi/aqz-KE-bpKQ/mqdefault.jpg",
        });
    });

    it("ignores pasted text that is not a playable link", () => {
        expect(vm.addLink("hello there")).toBe(false);
        expect(sent.some((payload) => parseMessage(payload)?.type === WATCH_STATE)).toBe(false);
        expect(vm.getSnapshot().active).toBe(false);
    });

    it("queues from the panel once something is playing, and plays now on request", async () => {
        vm.setDraft("https://youtu.be/aqz-KE-bpKQ");
        await vm.submitDraft("play");
        expect(vm.getSnapshot().draft).toBe("");
        vm.setDraft("https://cdn.example.org/Song.mp3");
        await vm.submitDraft("queue");
        expect(vm.getSnapshot().queue.map((q) => q.title)).toEqual(["Big Buck Bunny", "Song"]);
        vm.setDraft("https://youtu.be/jNQXAC9IVRw");
        await vm.submitDraft("play");
        expect(vm.getSnapshot().queue.map((q) => q.current)).toEqual([false, true, false]);
    });

    it("explains why a link was refused", async () => {
        vm.setDraft("not a link");
        await vm.submitDraft("play");
        expect(vm.getSnapshot().addError).toBeTruthy();
        vi.mocked(fetch).mockResolvedValue(new Response("", { status: 401 }));
        vm.setDraft("https://youtu.be/aqz-KE-bpKQ");
        await vm.submitDraft("play");
        expect(vm.getSnapshot()).toMatchObject({ active: false, adding: false });
        expect(vm.getSnapshot().addError).toMatch(/owner/);
        vm.setDraft("https://youtu.be/aqz-KE-bpKQ");
        expect(vm.getSnapshot().addError).toBeUndefined();
    });

    it("does not share links after leaving the call", async () => {
        Object.assign(call, { soundboardTransport: null });
        call.emit(CallEvent.SoundboardTransport);
        expect(vm.getSnapshot().connected).toBe(false);
        expect(vm.addLink("https://youtu.be/aqz-KE-bpKQ")).toBe(false);
        vm.setDraft("https://youtu.be/aqz-KE-bpKQ");
        await vm.submitDraft("play");
        expect(vm.getSnapshot().addError).toMatch(/Join the call/);
    });

    it("says who did what when someone else changes the player", async () => {
        vm.addLink("https://youtu.be/aqz-KE-bpKQ");
        await vi.waitFor(() => expect(vm.getSnapshot().active).toBe(true));
        remote({ playing: false, position: 12 });
        expect(vm.getSnapshot().notice?.text).toBe("Bob paused");
        const first = vm.getSnapshot().notice!.id;
        remote({ rate: 1.5 });
        expect(vm.getSnapshot().notice).toEqual({ id: first + 1, text: "Bob set the speed to 1.5×" });
        remote({ items: [], index: -1 });
        expect(vm.getSnapshot()).toMatchObject({ active: false, notice: { text: "Bob ended the activity" } });
    });

    it("announces something someone else starts, but not the catch-up after joining late", () => {
        const item = {
            id: "i1",
            source: "youtube" as const,
            ref: "aqz-KE-bpKQ",
            title: "Bunny",
            addedBy: "@bob:example.org",
        };
        const started = {
            session: "s1",
            revision: 1,
            author: "@bob:example.org",
            origin: "zzz",
            items: [item],
            index: 0,
            playing: true,
            position: -1.2,
            rate: 1,
            ended: false,
        };
        receive(encodeMessage({ type: WATCH_STATE, state: started }), "@bob:example.org");
        expect(vm.getSnapshot().notice?.text).toBe("Bob started Bunny");

        const late = new WatchTogetherViewModel({
            client,
            call: Object.assign(new EventEmitter(), {
                roomId: call.roomId,
                soundboardTransport: transport(),
            }) as unknown as ElementCall,
        });
        receive(encodeMessage({ type: WATCH_STATE, state: { ...started, position: 300 } }), "@bob:example.org");
        expect(late.getSnapshot().active).toBe(true);
        expect(late.getSnapshot().notice).toBeUndefined();
        late.dispose();
    });

    it("keeps its own volume, and plays nothing while deafened", async () => {
        vm.addLink("https://youtu.be/aqz-KE-bpKQ");
        await vi.waitFor(() => expect(players).toHaveLength(1));
        vm.setVolume(40);
        expect(players[0].volume).toBeCloseTo(0.4);
        expect(localStorage.getItem("aether_watch_together_volume")).toBe("40");
        deafened = true;
        deafenWatcher();
        expect(players[0].volume).toBe(0);
        expect(vm.getSnapshot()).toMatchObject({ deafened: true, volume: 40 });
    });

    it("shows the player inside the host the view gives it", async () => {
        const host = document.createElement("div");
        vm.attachPlayer(host);
        vm.addLink("https://youtu.be/aqz-KE-bpKQ");
        await vi.waitFor(() => expect(host.firstChild).toBe(players[0].element));
        vm.stop();
        expect(host.childNodes).toHaveLength(0);
    });

    it("reports a video this device cannot play", async () => {
        vm.addLink("https://youtu.be/aqz-KE-bpKQ");
        await vi.waitFor(() => expect(players).toHaveLength(1));
        players[0].statusValue = { error: "not_embeddable" };
        vm.togglePlaying();
        expect(vm.getSnapshot().playerError).toMatch(/owner/);
    });

    it("opens a website for everyone and shares the page someone browsed to", async () => {
        let emit: (event: SiteViewEvent) => void = () => {};
        const api: SiteViewApi = {
            open: vi.fn().mockResolvedValue(undefined),
            setBounds: vi.fn(),
            command: vi.fn(),
            goBack: vi.fn(),
            close: vi.fn(),
            onEvent: (listener) => {
                emit = listener;
                return () => {};
            },
        };
        Object.assign(window, { electron: { siteView: api } });
        const siteVm = new WatchTogetherViewModel({
            client,
            call,
            createPlayer: (source) => (source === "site" ? new SitePlayer(api) : new StubPlayer(source)),
        });
        try {
            expect(siteVm.getSnapshot().canOpenSites).toBe(true);
            expect(siteVm.addLink("https://archive.org/details/movie")).toBe("added");
            await vi.waitFor(() => expect(siteVm.getSnapshot().active).toBe(true));
            expect(lastState()).toMatchObject({ playing: false, items: [{ source: "site", title: "archive.org" }] });
            expect(api.open).toHaveBeenCalledWith("https://archive.org/details/movie");
            emit({
                type: "state",
                state: {
                    url: "https://archive.org/details/movie/part-2",
                    title: "Part 2",
                    loading: false,
                    canGoBack: true,
                    video: null,
                },
            });
            expect(siteVm.getSnapshot().site).toMatchObject({ onSharedPage: false, canGoBack: true });
            siteVm.siteShareThisPage();
            expect(lastState().items[0]).toMatchObject({
                ref: "https://archive.org/details/movie/part-2",
                title: "Part 2",
            });
            siteVm.setObscured(true);
            expect(api.open).toHaveBeenLastCalledWith("https://archive.org/details/movie/part-2");
        } finally {
            siteVm.dispose();
            Object.assign(window, { electron: undefined });
        }
    });

    describe("playlists", () => {
        const LIST = "PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI";
        const ids = (count: number, from = 0): string[] =>
            Array.from({ length: count }, (_, i) => `vid${String(i + from).padStart(8, "0")}`);
        const stateMessages = (): number => sent.filter((p) => parseMessage(p)?.type === WATCH_STATE).length;

        /** Answers oEmbed like YouTube: a title per video, and refusals for the IDs given. */
        function youTube(
            refused: Record<string, number> = {},
            title = (id: string): string => `Song ${id}`,
            channel = "Channel",
        ): void {
            vi.mocked(fetch).mockImplementation(async (input) => {
                const id = new URL(new URL(input as string).searchParams.get("url")!).searchParams.get("v")!;
                if (refused[id]) return new Response("", { status: refused[id] });
                return new Response(JSON.stringify({ title: title(id), author_name: channel }), { status: 200 });
            });
        }

        it("adds every video of a playlist link in one change, skipping private and removed ones", async () => {
            youTube({ vid00000001: 404, vid00000003: 401 });
            resolvePlaylist.mockResolvedValue(ids(6));
            vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            expect(vm.getSnapshot().draftPlaylist).toEqual({ fromVideo: false, whole: true });
            const done = vm.submitDraft("play");
            expect(vm.getSnapshot()).toMatchObject({ adding: true, addStatus: "Opening the playlist…" });
            await done;
            expect(resolvePlaylist).toHaveBeenCalledWith(LIST, expect.any(AbortSignal));
            expect(stateMessages()).toBe(1);
            expect(lastState().items.map((item) => [item.ref, item.title, item.channel])).toEqual([
                ["vid00000000", "Song vid00000000", "Channel"],
                ["vid00000002", "Song vid00000002", "Channel"],
                ["vid00000004", "Song vid00000004", "Channel"],
                ["vid00000005", "Song vid00000005", "Channel"],
            ]);
            expect(vm.getSnapshot()).toMatchObject({
                active: true,
                adding: false,
                draft: "",
                draftPlaylist: undefined,
                addStatus: "Added 4 videos. Skipped 2 private or removed videos.",
            });
            expect(vm.getSnapshot().queue[1].thumbnailUrl).toBe("https://i.ytimg.com/vi/vid00000002/mqdefault.jpg");
        });

        it("starts a video's playlist at that video, or adds just the video when asked", async () => {
            youTube();
            resolvePlaylist.mockResolvedValue(ids(5));
            vm.setDraft(`https://youtu.be/vid00000002?list=${LIST}&t=30`);
            expect(vm.getSnapshot().draftPlaylist).toEqual({ fromVideo: true, whole: true });
            await vm.submitDraft("play");
            expect(lastState().items.map((item) => item.ref)).toEqual(["vid00000002", "vid00000003", "vid00000004"]);
            expect(lastState().items[0].start).toBe(30);
            expect(lastState().items[1].start).toBeUndefined();

            vm.setDraft(`https://www.youtube.com/watch?v=vid00000000&list=${LIST}`);
            vm.setWholePlaylist(false);
            expect(vm.getSnapshot().draftPlaylist).toEqual({ fromVideo: true, whole: false });
            // The choice stays while the link is edited.
            vm.setDraft(`https://www.youtube.com/watch?v=vid00000001&list=${LIST}`);
            expect(vm.getSnapshot().draftPlaylist?.whole).toBe(false);
            await vm.submitDraft("queue");
            expect(resolvePlaylist).toHaveBeenCalledTimes(1);
            expect(lastState().items.map((item) => item.ref)).toEqual([
                "vid00000002",
                "vid00000003",
                "vid00000004",
                "vid00000001",
            ]);
        });

        it("adds just the linked video when the listed videos do not include it, and says so", async () => {
            youTube();
            resolvePlaylist.mockResolvedValue(ids(2));
            vm.setDraft(`https://www.youtube.com/watch?v=vid00000009&list=${LIST}`);
            await vm.submitDraft("play");
            expect(lastState().items.map((item) => item.ref)).toEqual(["vid00000009"]);
            expect(vm.getSnapshot().addStatus).toMatch(/^Added just this video/);
        });

        it("starts at the occurrence of a repeated video that the link's index names", async () => {
            youTube();
            // The playlist has vid…01 twice, at positions 2 and 4.
            resolvePlaylist.mockResolvedValue([
                "vid00000000",
                "vid00000001",
                "vid00000002",
                "vid00000001",
                "vid00000003",
            ]);
            vm.setDraft(`https://www.youtube.com/watch?v=vid00000001&list=${LIST}&index=4`);
            await vm.submitDraft("play");
            expect(lastState().items.map((item) => item.ref)).toEqual(["vid00000001", "vid00000003"]);
        });

        it("adds just the video when its index is past what YouTube lists, even if it appears earlier", async () => {
            youTube();
            resolvePlaylist.mockResolvedValue(ids(200));
            vm.setDraft(`https://www.youtube.com/watch?v=vid00000005&list=${LIST}&index=250`);
            await vm.submitDraft("play");
            expect(lastState().items.map((item) => item.ref)).toEqual(["vid00000005"]);
            expect(vm.getSnapshot().addStatus).toMatch(/^Added just this video/);
        });

        it("falls back to the video's first appearance when the index no longer matches", async () => {
            youTube();
            resolvePlaylist.mockResolvedValue(ids(5));
            vm.setDraft(`https://www.youtube.com/watch?v=vid00000003&list=${LIST}&index=2`);
            await vm.submitDraft("play");
            expect(lastState().items.map((item) => item.ref)).toEqual(["vid00000003", "vid00000004"]);
        });

        it("stops at what the queue holds and says how many were left out", async () => {
            youTube();
            vm.setDraft("https://youtu.be/aqz-KE-bpKQ");
            await vm.submitDraft("play");
            resolvePlaylist.mockResolvedValue(ids(120));
            vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            await vm.submitDraft("queue");
            expect(lastState().items).toHaveLength(WATCH_MAX_ITEMS);
            expect(lastState().index).toBe(0);
            expect(vm.getSnapshot().addStatus).toBe(`Added 49 videos. 71 more didn't fit in the queue.`);
            // Only as many videos as could be added were looked up.
            expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(1 + WATCH_MAX_ITEMS);

            vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            await vm.submitDraft("queue");
            expect(vm.getSnapshot().addError).toBe("The queue is full. Remove something first.");
        });

        it("leaves out channel names before titles when the videos do not fit in one message", async () => {
            youTube({}, (id) => `${id} ${"x".repeat(60)}`, "c".repeat(60));
            resolvePlaylist.mockResolvedValue(ids(36));
            vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            await vm.submitDraft("play");
            const items = lastState().items;
            expect(items).toHaveLength(36);
            expect(items[0].title).toHaveLength(72);
            expect(items[0].channel).toBeUndefined();
            expect(vm.getSnapshot().addStatus).toBe("Added 36 videos.");
        });

        it("shortens long titles before leaving videos out of one message", async () => {
            youTube({}, (id) => `${id} ${"x".repeat(150)}`);
            resolvePlaylist.mockResolvedValue(ids(WATCH_MAX_ITEMS));
            vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            await vm.submitDraft("play");
            const items = lastState().items;
            expect(items.length).toBeGreaterThan(30);
            expect(items[0].title).toHaveLength(60);
            expect(items[0].channel).toBeUndefined();
            expect(sent.at(-1)!.byteLength).toBeLessThanOrEqual(8000);
            expect(vm.getSnapshot().addStatus).toMatch(/more didn't fit in the queue/);
        });

        it("explains playlists that cannot be added", async () => {
            vm.setDraft("https://www.youtube.com/playlist?list=RDMMaqz-KE-bpKQ");
            expect(vm.getSnapshot().draftPlaylist).toBeUndefined();
            await vm.submitDraft("play");
            expect(vm.getSnapshot().addError).toMatch(/Mixes are made for each viewer/);
            expect(resolvePlaylist).not.toHaveBeenCalled();

            resolvePlaylist.mockRejectedValue(new PlaylistResolveError("not_found"));
            vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            await vm.submitDraft("play");
            expect(vm.getSnapshot()).toMatchObject({
                adding: false,
                addStatus: undefined,
                addError: "This playlist couldn't be opened. It may be private or removed.",
            });

            resolvePlaylist.mockRejectedValue(new PlaylistResolveError("timeout"));
            await vm.submitDraft("play");
            expect(vm.getSnapshot().addError).toMatch(/took too long/);

            youTube({ vid00000000: 404, vid00000001: 403 });
            resolvePlaylist.mockResolvedValue(ids(2));
            await vm.submitDraft("play");
            expect(vm.getSnapshot().addError).toBe("None of the videos in this playlist can be played here.");
            expect(vm.getSnapshot().active).toBe(false);
        });

        it("plays just the video of a link from inside a mix", async () => {
            vm.setDraft("https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=RDaqz-KE-bpKQ&start_radio=1");
            expect(vm.getSnapshot().draftPlaylist).toBeUndefined();
            await vm.submitDraft("play");
            expect(resolvePlaylist).not.toHaveBeenCalled();
            expect(lastState().items.map((item) => item.ref)).toEqual(["aqz-KE-bpKQ"]);
        });

        describe("while a playlist is still being listed", () => {
            let listed: (ids: string[]) => void;
            let signal: AbortSignal;

            beforeEach(async () => {
                youTube();
                vm.setDraft("https://youtu.be/aqz-KE-bpKQ");
                await vm.submitDraft("play");
                resolvePlaylist.mockImplementation((_list, s) => {
                    signal = s;
                    return new Promise((resolve) => (listed = resolve));
                });
                vm.setDraft(`https://www.youtube.com/playlist?list=${LIST}`);
            });

            /** Lets the playlist finish listing and the videos be checked, as if YouTube were just slow. */
            async function finishListing(): Promise<void> {
                listed(ids(3));
                await new Promise((resolve) => setTimeout(resolve, 0));
                await vi.waitFor(() => expect(vm.getSnapshot().adding).toBe(false));
            }

            it.each([
                ["this person stops it", (): void => vm.stop()],
                ["someone else stops it", (): void => remote({ items: [], index: -1, playing: false, position: 0 })],
            ])("does not start Watch Together again when %s", async (_, stop) => {
                const done = vm.submitDraft("queue");
                expect(vm.getSnapshot()).toMatchObject({ adding: true, addingPlaylist: true });
                stop();
                expect(signal.aborted).toBe(true);
                expect(vm.getSnapshot()).toMatchObject({
                    active: false,
                    adding: false,
                    addingPlaylist: false,
                    addStatus: undefined,
                    addError: "Watch Together ended before this was added.",
                });
                const states = sent.length;
                listed(ids(3));
                await done;
                expect(sent.length).toBe(states);
                expect(vm.getSnapshot()).toMatchObject({ active: false, queue: [] });
            });

            it("can be cancelled", async () => {
                const done = vm.submitDraft("queue");
                const states = sent.length;
                vm.cancelAdd();
                expect(signal.aborted).toBe(true);
                expect(vm.getSnapshot()).toMatchObject({ adding: false, addingPlaylist: false, addStatus: undefined });
                listed(ids(3));
                await done;
                expect(sent.length).toBe(states);
                expect(lastState().items).toHaveLength(1);
            });

            it("is dropped on leaving the call", async () => {
                const done = vm.submitDraft("queue");
                Object.assign(call, { soundboardTransport: null });
                call.emit(CallEvent.SoundboardTransport);
                expect(signal.aborted).toBe(true);
                expect(vm.getSnapshot()).toMatchObject({ adding: false, connected: false });
                listed(ids(3));
                await done;
                expect(vm.getSnapshot().active).toBe(false);
            });

            it("keeps a link typed into the field while the playlist was added", async () => {
                const done = vm.submitDraft("queue");
                vm.setDraft("https://youtu.be/aqz-KE-bpKQ?t=10");
                await finishListing();
                await done;
                expect(lastState().items).toHaveLength(4);
                expect(vm.getSnapshot().draft).toBe("https://youtu.be/aqz-KE-bpKQ?t=10");
            });

            it("still finishes when nobody stops it", async () => {
                const done = vm.submitDraft("queue");
                await finishListing();
                await done;
                expect(lastState().items).toHaveLength(4);
                expect(vm.getSnapshot()).toMatchObject({ addingPlaylist: false, addStatus: "Added 3 videos." });
            });
        });

        it("puts a pasted playlist link in the field to be confirmed, instead of adding it straight away", async () => {
            youTube();
            resolvePlaylist.mockResolvedValue(ids(3));
            expect(vm.addLink(` https://music.youtube.com/playlist?list=${LIST} `)).toBe("review");
            expect(resolvePlaylist).not.toHaveBeenCalled();
            expect(sent.filter((p) => parseMessage(p)?.type === WATCH_STATE)).toHaveLength(0);
            expect(vm.getSnapshot()).toMatchObject({
                draft: `https://music.youtube.com/playlist?list=${LIST}`,
                draftPlaylist: { fromVideo: false, whole: true },
            });
            await vm.submitDraft("play");
            expect(vm.getSnapshot().queue).toHaveLength(3);
        });

        it("plays just the video of a pasted link to a video inside a playlist, as before", async () => {
            youTube();
            resolvePlaylist.mockResolvedValue(ids(5));
            expect(vm.addLink(`https://www.youtube.com/watch?v=vid00000001&list=${LIST}&index=2`)).toBe("added");
            await vi.waitFor(() => expect(vm.getSnapshot().active).toBe(true));
            expect(resolvePlaylist).not.toHaveBeenCalled();
            expect(lastState().items.map((item) => item.ref)).toEqual(["vid00000001"]);
            expect(vm.getSnapshot().draft).toBe("");
        });

        it("tells others how many videos someone added", async () => {
            vm.addLink("https://youtu.be/aqz-KE-bpKQ");
            await vi.waitFor(() => expect(vm.getSnapshot().active).toBe(true));
            const added = ["a", "b", "c"].map((id) => ({
                id,
                source: "youtube" as const,
                ref: `vid0000000${id}`,
                addedBy: "@bob:example.org",
            }));
            remote({ items: [...lastState().items, ...added] });
            expect(vm.getSnapshot().notice?.text).toBe("Bob added 3 videos");
        });
    });

    it("is shared by every view of the call and disposed with the last one", () => {
        const first = WatchTogetherViewModel.acquire({ client, call });
        const second = WatchTogetherViewModel.acquire({ client, call });
        expect(second.vm).toBe(first.vm);
        const dispose = vi.spyOn(first.vm, "dispose");
        first.release();
        expect(dispose).not.toHaveBeenCalled();
        second.release();
        expect(dispose).toHaveBeenCalled();
    });
});
