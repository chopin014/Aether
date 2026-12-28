// @vitest-environment happy-dom

// The fakes need real event subscription and cleanup.
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    ClientEvent,
    encodeBase64,
    EventStatus,
    type MatrixClient,
    MatrixEvent,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { sleep } from "matrix-js-sdk/src/utils";
import { type DirectShareApi, type DirectShareBundle } from "shared-types";

import { DirectShareEvent, DirectShareManager } from "./DirectShareManager";
import { DIRECT_SHARE_HAVE_EVENT_TYPE, DIRECT_SHARE_SIGNAL_TYPE, parseDirectShare } from "./content";
import { encodeManifest, manifestDigest, pieceCount, pieceSizeFor } from "./manifest";
import { DownloadTask, type Transfer } from "./Transfer";

const calls = vi.hoisted(() => ({ active: false, emitter: undefined as EventEmitter | undefined }));
vi.mock("../stores/CallStore", async () => {
    // oxlint-disable-next-line no-restricted-imports -- the fake store needs real events, as above
    const { EventEmitter } = await import("events");
    calls.emitter = new EventEmitter();
    return {
        CallStoreEvent: { ConnectedCalls: "connected_calls" },
        CallStore: {
            instance: Object.assign(calls.emitter, {
                connectedCalls: new Set(),
                getActiveCall: () => (calls.active ? {} : null),
            }),
        },
    };
});

const ME = "@me:example.org";
const BOB = "@bob:example.org";
const ROOM = "!room:example.org";

function makeApi(): DirectShareApi & Record<string, ReturnType<typeof vi.fn>> {
    return {
        addFiles: vi.fn(),
        classify: vi.fn(),
        pickFolder: vi.fn(),
        hash: vi.fn(async (_id: string, pieceSize: number) => new Uint8Array(32 * pieceCount(600_000, pieceSize))),
        onHashProgress: vi.fn(() => () => {}),
        read: vi.fn(),
        write: vi.fn(),
        createDownload: vi.fn(),
        verify: vi.fn(),
        finish: vi.fn(),
        setState: vi.fn(async () => {}),
        list: vi.fn(async () => []),
        remove: vi.fn(async () => {}),
        showInFolder: vi.fn(),
        open: vi.fn(),
        freeSpace: vi.fn(),
        keepAwake: vi.fn(async () => {}),
    } as unknown as DirectShareApi & Record<string, ReturnType<typeof vi.fn>>;
}

/** Just enough of a client: events, one room where Bob is a member, sending. */
function makeClient(): MatrixClient & EventEmitter & Record<string, ReturnType<typeof vi.fn>> {
    const members: Record<string, { membership: string }> = {
        [ME]: { membership: "join" },
        [BOB]: { membership: "join" },
    };
    const room = {
        roomId: ROOM,
        getMember: (userId: string) => members[userId] ?? null,
        getJoinRule: () => "invite",
        getPendingEvents: (): MatrixEvent[] => [],
    };
    return Object.assign(new EventEmitter(), {
        getSafeUserId: () => ME,
        getUserId: () => ME,
        getDeviceId: () => "MYDEVICE",
        getRoom: (roomId: string) => (roomId === ROOM ? room : null),
        isInitialSyncComplete: () => true,
        sendMessage: vi.fn(async () => ({ event_id: "$share" })),
        sendEvent: vi.fn(async () => ({ event_id: "$have" })),
        redactEvent: vi.fn(async () => ({})),
        relations: vi.fn(async () => ({ events: [] })),
        getCrypto: () => ({ getUserDeviceInfo: vi.fn(async () => new Map()) }),
        getTurnServers: () => [],
        encryptAndSendToDevice: vi.fn(async () => {}),
    }) as unknown as MatrixClient & EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
}

const bundle: DirectShareBundle = {
    id: "bundle",
    role: "share",
    name: "Modpack",
    kind: "folder",
    size: 600_000,
    files: [{ path: "mods/a.jar", size: 600_000 }],
    location: "/home/me/Modpack",
    complete: true,
    state: null,
};

describe("DirectShareManager", () => {
    let api: ReturnType<typeof makeApi>;
    let client: ReturnType<typeof makeClient>;
    let manager: DirectShareManager;

    beforeEach(() => {
        api = makeApi();
        Object.assign(window, { electron: { directShare: api } });
        client = makeClient();
        manager = new DirectShareManager();
        calls.active = false;
    });

    afterEach(() => {
        manager.stop();
        Object.assign(window, { electron: undefined });
    });

    async function share(): Promise<string | null> {
        manager.start(client);
        await manager.ready;
        return manager.share(
            bundle,
            ROOM,
            null,
            (content) => (content["m.relates_to"] = { "m.in_reply_to": { event_id: "$reply" } }),
            () => {},
            () => false,
        );
    }

    function sharedInfo(): NonNullable<ReturnType<typeof parseDirectShare>> {
        return parseDirectShare(vi.mocked(client.sendMessage).mock.calls[0][2])!;
    }

    it("is only supported where the desktop app gives it the files", () => {
        expect(DirectShareManager.isSupported).toBe(true);
        Object.assign(window, { electron: {} });
        expect(DirectShareManager.isSupported).toBe(false);
    });

    it("checks the files, then sends the message that offers them", async () => {
        expect(await share()).toBe("$share");

        expect(api.hash).toHaveBeenCalledWith("bundle", pieceSizeFor(600_000));
        const [roomId, threadId, content] = vi.mocked(client.sendMessage).mock.calls[0];
        expect([roomId, threadId]).toEqual([ROOM, null]);
        expect(content["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$reply" } });
        expect(sharedInfo()).toEqual(
            expect.objectContaining({
                name: "Modpack",
                kind: "folder",
                size: 600_000,
                files: 1,
                device_id: "MYDEVICE",
            }),
        );
        expect(manager.viewOf(sharedInfo(), "$share", ME)).toEqual(
            expect.objectContaining({ mine: true, status: { state: "sharing", to: [], rate: 0 } }),
        );
        // Kept, with the account it belongs to, to pick up after a restart.
        await vi.waitFor(() => expect(api.setState).toHaveBeenCalled());
        expect(JSON.parse(vi.mocked(api.setState).mock.calls.at(-1)![1])).toEqual(
            expect.objectContaining({ role: "share", eventId: "$share", owner: `${ME} MYDEVICE` }),
        );
    });

    it("says where a single file that is here can be played, while it is shared", async () => {
        api.mediaUrl = (id: string) => `aether-media://direct-share/${id}`;
        const preview = { image: "UklGRh4AAABXRUJQVlA4TBEAAAAvDwACAAdQlCIXpf+BiOh/AAA=", width: 16, height: 9 };
        manager.start(client);
        await manager.ready;
        const send = (kind: "file" | "folder", hint: Promise<typeof preview>): Promise<string | null> =>
            manager.share(
                { ...bundle, kind, name: "clip.mp4" },
                ROOM,
                null,
                () => {},
                () => {},
                () => false,
                { preview: hint },
            );
        await send("file", Promise.resolve(preview));
        expect(sharedInfo().preview).toEqual(preview);
        const info = sharedInfo();
        expect(manager.viewOf(info, "$share", ME).mediaUrl).toBe("aether-media://direct-share/bundle");
        manager.stopSharing(info.id);
        expect(manager.viewOf(info, "$share", ME).mediaUrl).toBeUndefined();

        // A hint that could not be made does not hold the files back.
        vi.mocked(client.sendMessage).mockClear();
        await send("file", Promise.reject(new Error("no frame")));
        expect(sharedInfo().preview).toBeUndefined();
        vi.mocked(client.sendMessage).mockClear();
        await send("folder", Promise.resolve(preview));
        expect(sharedInfo().preview).toBeUndefined();
        expect(manager.viewOf(sharedInfo(), "$share", ME).mediaUrl).toBeUndefined();
    });

    it("plays a video while it downloads, and gets what the player waits for first", async () => {
        const download = {
            ...bundle,
            role: "download" as const,
            kind: "file" as const,
            name: "clip.mp4",
            complete: false,
        };
        const hashes = new Uint8Array(32 * 3);
        const bytes = encodeManifest({ ...download, pieceSize: 256 * 1024, hashes });
        const info = {
            v: 1 as const,
            id: "clip",
            name: "clip.mp4",
            kind: "file" as const,
            size: 600_000,
            files: 1,
            manifest: await manifestDigest(bytes),
            device_id: "BOBDEVICE",
        };
        const state = { v: 1, role: "download", roomId: ROOM, eventId: "$clip", sender: BOB, info, help: false };
        const stored = { ...state, manifest: encodeBase64(bytes), pieces: "AA==", status: "paused" };
        vi.mocked(api.list).mockResolvedValue([{ ...download, state: JSON.stringify(stored) }]);
        api.mediaUrl = (id: string) => `aether-media://direct-share/${id}`;

        // An older desktop app only plays it once it is all here.
        manager.start(client);
        await manager.ready;
        expect(manager.canPlay(info)).toBe(false);
        expect(manager.viewOf(info, "$clip", BOB).mediaUrl).toBeUndefined();
        manager.stop();

        const stop = vi.fn();
        const onWanted = vi.fn((_listener: (id: string, offsets: number[]) => void) => stop);
        api.onWanted = onWanted as never;
        manager.start(client);
        await manager.ready;
        expect(manager.canPlay(info)).toBe(true);
        expect(manager.canPlay({ ...info, name: "clip.zip" })).toBe(false);
        expect(manager.viewOf(info, "$clip", BOB).mediaUrl).toBe("aether-media://direct-share/bundle");

        const want = vi.spyOn(DownloadTask.prototype, "want");
        const [[listener]] = onWanted.mock.calls;
        listener("other", [1]);
        expect(want).not.toHaveBeenCalled();
        listener("bundle", [300_000, 0]);
        expect(want).toHaveBeenCalledExactlyOnceWith([300_000, 0]);
        manager.stop();
        expect(stop).toHaveBeenCalled();
    });

    it("sends nothing when the person cancels while the hint of a video is made", async () => {
        manager.start(client);
        await manager.ready;
        let cancelled = false;
        const hint = Promise.withResolvers<undefined>();
        const sending = manager.share(
            { ...bundle, kind: "file" },
            ROOM,
            null,
            () => {},
            () => {},
            () => cancelled,
            { preview: hint.promise },
        );
        // Long enough for the files to have been checked.
        await vi.waitFor(() => expect(api.hash).toHaveBeenCalled());
        await sleep(20);
        cancelled = true;
        hint.resolve(undefined);
        expect(await sending).toBeNull();
        expect(client.sendMessage).not.toHaveBeenCalled();
        expect(api.remove).toHaveBeenCalledWith("bundle");
    });

    it("forgets the files when the person cancelled while they were checked", async () => {
        manager.start(client);
        const result = await manager.share(
            bundle,
            ROOM,
            null,
            () => {},
            () => {},
            () => true,
        );

        expect(result).toBeNull();
        expect(api.remove).toHaveBeenCalledWith("bundle");
        expect(client.sendMessage).not.toHaveBeenCalled();
    });

    it("forgets the files, and the message, when the message cannot be sent", async () => {
        const pending: MatrixEvent[] = [];
        const event = (content: object, status: EventStatus): MatrixEvent => {
            const made = new MatrixEvent({ type: "m.room.message", room_id: ROOM, content });
            made.status = status;
            return made;
        };
        client.getRoom(ROOM)!.getPendingEvents = () => pending;
        client.cancelPendingEvent = vi.fn();
        vi.mocked(client.sendMessage).mockImplementation(async (_room, _thread, content) => {
            pending.push(event({ msgtype: "m.text", body: "hi" }, EventStatus.NOT_SENT));
            pending.push(event(content as object, EventStatus.NOT_SENT));
            throw new Error("offline");
        });

        await expect(share()).rejects.toThrow("offline");
        expect(api.remove).toHaveBeenCalledWith("bundle");
        // Sent again from the timeline, it would offer files that are no longer shared.
        expect(client.cancelPendingEvent).toHaveBeenCalledExactlyOnceWith(pending[1]);
    });

    it("names the other people whose devices say they have the files", async () => {
        await share();
        const have = (sender: string, eventId: string): MatrixEvent =>
            new MatrixEvent({
                type: DIRECT_SHARE_HAVE_EVENT_TYPE,
                sender,
                event_id: eventId,
                room_id: ROOM,
                content: { "m.relates_to": { rel_type: "m.reference", event_id: "$share" }, "device_id": "D" },
            });
        client.emit(RoomEvent.Timeline, have(BOB, "$h1"), client.getRoom(ROOM), false);
        client.emit(RoomEvent.Timeline, have(ME, "$h2"), client.getRoom(ROOM), false);

        expect(manager.viewOf(sharedInfo(), "$share", ME).people).toEqual([BOB]);

        // Taking back a have event takes the person off again.
        client.emit(RoomEvent.Redaction, new MatrixEvent({ type: "m.room.redaction", redacts: "$h1", room_id: ROOM }));
        expect(manager.viewOf(sharedInfo(), "$share", ME).people).toEqual([]);
    });

    it("finds out once who has a share that is only being looked at", async () => {
        await share();
        const info = { ...sharedInfo(), id: "bobs", device_id: "BOBDEVICE" };
        const carol = "@carol:x";
        vi.mocked(client.relations).mockResolvedValue({
            events: [
                new MatrixEvent({
                    type: DIRECT_SHARE_HAVE_EVENT_TYPE,
                    sender: carol,
                    event_id: "$h1",
                    room_id: ROOM,
                    content: { "m.relates_to": { rel_type: "m.reference", event_id: "$bobs" }, "device_id": "D" },
                }),
            ],
        });
        vi.mocked(client.relations).mockClear();
        const updated = vi.fn();
        manager.on(DirectShareEvent.Update, updated);
        // The person who shared it comes first, and is known without asking.
        expect(manager.viewOf(info, "$bobs", BOB).people).toEqual([BOB]);

        await manager.lookUpPeople(info, ROOM, "$bobs");
        await manager.lookUpPeople(info, ROOM, "$bobs");

        expect(client.relations).toHaveBeenCalledTimes(1);
        expect(manager.viewOf(info, "$bobs", BOB).people).toEqual([BOB, carol]);
        await vi.waitFor(() => expect(updated).toHaveBeenCalledWith("bobs"));

        updated.mockClear();
        client.emit(RoomEvent.Redaction, new MatrixEvent({ type: "m.room.redaction", redacts: "$h1", room_id: ROOM }));
        expect(manager.viewOf(info, "$bobs", BOB).people).toEqual([BOB]);
        await vi.waitFor(() => expect(updated).toHaveBeenCalledWith("bobs"));
    });

    it("stops sharing when the share's message is removed", async () => {
        await share();
        client.emit(
            RoomEvent.Redaction,
            new MatrixEvent({ type: "m.room.redaction", redacts: "$share", room_id: ROOM }),
        );

        expect(api.remove).toHaveBeenCalledWith("bundle");
        expect(manager.viewOf(sharedInfo(), "$share", ME).status).toEqual({ state: "stopped" });
    });

    it("leaves another sign-in's transfers alone, and clears ones that never got going", async () => {
        vi.mocked(api.list).mockResolvedValue([
            { ...bundle, id: "other", state: JSON.stringify({ v: 1, role: "share", owner: "@else:example.org DEV" }) },
            { ...bundle, id: "unsent", state: null },
        ]);
        manager.start(client);
        await manager.ready;

        expect(api.remove).toHaveBeenCalledWith("unsent");
        expect(api.remove).not.toHaveBeenCalledWith("other");
    });

    describe("a download waiting for someone who has the files", () => {
        const bobsShare = (): MatrixEvent =>
            new MatrixEvent({
                type: "m.room.message",
                sender: BOB,
                event_id: "$bobshare",
                room_id: ROOM,
                content: {
                    "msgtype": "io.aether.direct_share",
                    "body": "",
                    "io.aether.direct_share": {
                        v: 1,
                        id: "bobs",
                        name: "World",
                        kind: "file",
                        size: 10,
                        files: 1,
                        manifest: "A".repeat(43),
                        device_id: "BOBDEVICE",
                    },
                },
            });

        afterEach(() => localStorage.clear());

        it("still starts by itself after a restart", async () => {
            manager.start(client);
            await manager.download(bobsShare());
            const info = parseDirectShare(bobsShare().getContent())!;
            expect(manager.viewOf(info, "$bobshare", BOB).status.state).not.toBe("idle");

            manager.stop();
            const next = new DirectShareManager();
            next.start(client);
            await next.ready;
            try {
                expect(next.viewOf(info, "$bobshare", BOB).status.state).not.toBe("idle");
            } finally {
                next.stop();
            }
        });

        it("is forgotten when cancelled, and kept only for this sign-in", async () => {
            manager.start(client);
            await manager.download(bobsShare());
            const info = parseDirectShare(bobsShare().getContent())!;
            manager.cancel(info.id);
            manager.stop();

            const next = new DirectShareManager();
            next.start(client);
            await next.ready;
            expect(next.viewOf(info, "$bobshare", BOB).status).toEqual({ state: "idle" });
            next.stop();

            manager = new DirectShareManager();
            manager.start(client);
            await manager.download(bobsShare());
            manager.stop();
            const other = new DirectShareManager();
            other.start(Object.assign(makeClient(), { getDeviceId: () => "OTHERDEVICE" }));
            await other.ready;
            expect(other.viewOf(info, "$bobshare", BOB).status).toEqual({ state: "idle" });
            other.stop();
        });
    });

    describe("connection requests", () => {
        function offer(from: string, ts: number, encrypted = true, session = "session", replaces?: string): void {
            const message = {
                type: DIRECT_SHARE_SIGNAL_TYPE,
                sender: from,
                content: {
                    v: 1,
                    share: sharedInfo().id,
                    room: ROOM,
                    session,
                    kind: "offer",
                    sdp: "v=0",
                    ts,
                    replaces,
                },
            };
            client.emit(ClientEvent.ReceivedToDeviceMessage, {
                message,
                encryptionInfo: encrypted ? { sender: from, senderDevice: "BOBDEVICE" } : null,
            });
        }

        it("says it is online to a request that waited while this device was offline", async () => {
            await share();
            offer(BOB, Date.now() - 60_000);

            await vi.waitFor(() => expect(client.encryptAndSendToDevice).toHaveBeenCalled());
            const [type, devices, content] = vi.mocked(client.encryptAndSendToDevice).mock.calls[0];
            expect(type).toBe(DIRECT_SHARE_SIGNAL_TYPE);
            expect(devices).toEqual([{ userId: BOB, deviceId: "BOBDEVICE" }]);
            expect(content).toEqual(expect.objectContaining({ kind: "online", session: "session" }));
        });

        it("answers someone whose clock is off, instead of always taking their request for an old one", async () => {
            await share();
            const task = (manager as unknown as { tasks: Map<string, Transfer> }).tasks.values().next().value!;
            const acceptOffer = vi.spyOn(task, "acceptOffer").mockResolvedValue(true);

            offer(BOB, Date.now() - 60_000);
            await vi.waitFor(() => expect(client.encryptAndSendToDevice).toHaveBeenCalledTimes(1));
            expect(acceptOffer).not.toHaveBeenCalled();
            // Others that waited here too, or claim to replace one never seen, are still old.
            offer(BOB, Date.now() - 60_000, true, "other");
            offer(BOB, Date.now() - 60_000, true, "made up", "never sent");
            await vi.waitFor(() => expect(client.encryptAndSendToDevice).toHaveBeenCalledTimes(3));
            expect(acceptOffer).not.toHaveBeenCalled();
            // Their next request looks just as old, but answers this device's.
            offer(BOB, Date.now() - 60_000, true, "again", "session");
            await vi.waitFor(() => expect(acceptOffer).toHaveBeenCalledTimes(1));
        });

        it("ignores requests from people outside the room, and ones not encrypted by their sender", async () => {
            await share();
            offer("@stranger:example.org", Date.now() - 60_000);
            offer(BOB, Date.now() - 60_000, false);
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(client.encryptAndSendToDevice).not.toHaveBeenCalled();
        });
    });

    it("keeps the computer awake while files are moving, and not otherwise", async () => {
        await share();
        const task = (manager as unknown as { tasks: Map<string, Transfer> }).tasks.values().next().value!;
        const update = (): void =>
            (manager as unknown as { queueUpdate: (id: string) => void }).queueUpdate(task.shareId);
        update();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(api.keepAwake).not.toHaveBeenCalled();

        vi.spyOn(task, "status", "get").mockReturnValue({
            state: "sharing",
            to: [{ userId: BOB, progress: 0.5 }],
            rate: 1000,
        });
        update();
        await vi.waitFor(() => expect(api.keepAwake).toHaveBeenCalledTimes(1));
        update();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(api.keepAwake).toHaveBeenCalledTimes(1);

        // Nothing about the transfer changes, yet it goes on.
        vi.useFakeTimers();
        manager.stop();
        manager.start(client);
        (manager as unknown as { tasks: Map<string, Transfer> }).tasks.set(task.shareId, task);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(api.keepAwake).toHaveBeenCalledTimes(4);
        vi.useRealTimers();
    });

    it("tells the call toast about files shared in a call this device is in", async () => {
        manager.start(client);
        await manager.ready;
        const onCallShare = vi.fn();
        manager.on(DirectShareEvent.CallShare, onCallShare);
        const shared = (): MatrixEvent =>
            new MatrixEvent({
                type: "m.room.message",
                sender: BOB,
                event_id: "$bobshare",
                room_id: ROOM,
                unsigned: { age: 0 },
                content: {
                    "msgtype": "io.aether.direct_share",
                    "body": "",
                    "io.aether.direct_share": {
                        v: 1,
                        id: "bobs",
                        name: "World",
                        kind: "file",
                        size: 10,
                        files: 1,
                        manifest: "A".repeat(43),
                        device_id: "BOBDEVICE",
                    },
                },
            });

        client.emit(RoomEvent.Timeline, shared(), client.getRoom(ROOM), false);
        expect(onCallShare).not.toHaveBeenCalled();

        calls.active = true;
        client.emit(RoomEvent.Timeline, shared(), client.getRoom(ROOM), false);
        expect(onCallShare).toHaveBeenCalledWith(expect.any(MatrixEvent), expect.objectContaining({ name: "World" }));
    });
});
