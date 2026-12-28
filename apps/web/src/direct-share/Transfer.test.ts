import { afterEach, describe, expect, it, vi } from "vitest";
import { type DirectShareApi, type DirectShareBundle, type DirectShareFile } from "shared-types";

import { type DirectShareInfo } from "./content";
import { encodeManifest, type Manifest, manifestDigest, pieceCount, pieceSizeFor, sha256 } from "./manifest";
import { type PeerLink, type PeerLinkCloseReason, type PeerLinkHandlers } from "./PeerLink";
import { type DirectShareSignal, type SignalSender } from "./Signaling";
import { DownloadTask, ShareTask, type Transfer, type TransferContext } from "./Transfer";
import { decodeFrame, encodeFrame, type Frame } from "./wire";

/** A direct connection in memory: frames go through the real encoding, one task tick later. */
class FakeLink {
    private static readonly byId = new Map<string, FakeLink>();
    private static next = 0;
    public readonly id = `link-${FakeLink.next++}`;
    public handlers: PeerLinkHandlers = {};
    private peer: FakeLink | undefined;
    private open = false;
    private closed = false;
    /** Links that should never open, like two computers behind strict firewalls. */
    public static unreachable = false;
    /** Frames each side sent, to look at what went over the wire. */
    public readonly sent: Frame[] = [];

    public constructor() {
        FakeLink.byId.set(this.id, this);
    }

    /** Whether each offer and answer took its time to find every address. */
    public static thorough: boolean[] = [];

    public async createOffer(thorough = false): Promise<string> {
        FakeLink.thorough.push(thorough);
        return this.id;
    }

    public async acceptOffer(sdp: string, thorough = false): Promise<string> {
        FakeLink.thorough.push(thorough);
        this.peer = FakeLink.byId.get(sdp);
        return this.id;
    }

    public async acceptAnswer(sdp: string): Promise<void> {
        this.peer = FakeLink.byId.get(sdp);
        if (FakeLink.unreachable) {
            setTimeout(() => this.close("unreachable"), 5);
            return;
        }
        setTimeout(() => {
            for (const side of [this, this.peer!]) {
                side.open = true;
                side.handlers.onOpen?.();
            }
        }, 1);
    }

    public get isOpen(): boolean {
        return this.open && !this.closed;
    }

    public get isClosed(): boolean {
        return this.closed;
    }

    public readonly maxFrameData = 64 * 1024 - 16;

    public get bufferedAmount(): number {
        return 0;
    }

    public send(frame: Frame): void {
        if (!this.isOpen) return;
        this.sent.push(frame);
        const bytes = encodeFrame(frame);
        const peer = this.peer!;
        setTimeout(() => {
            if (!peer.isOpen) return;
            const decoded = decodeFrame(bytes);
            if (decoded) peer.handlers.onFrame?.(decoded);
        }, 0);
    }

    public async waitForDrain(): Promise<void> {}

    public close(reason: PeerLinkCloseReason = "closed"): void {
        if (this.closed) return;
        this.closed = true;
        this.handlers.onClose?.(reason);
        if (this.peer && !this.peer.closed) setTimeout(() => this.peer?.close(this.open ? "lost" : "unreachable"), 0);
    }
}

/** A device's files, in memory. */
class FakeDisk implements Partial<DirectShareApi> {
    public readonly bundles = new Map<string, { bundle: DirectShareBundle; bytes: Uint8Array }>();
    private next = 0;
    public freeBytes: number | null = 1e12;

    public addShare(name: string, bytes: Uint8Array): DirectShareBundle {
        const bundle: DirectShareBundle = {
            id: `bundle-${this.next++}`,
            role: "share",
            name,
            kind: "file",
            size: bytes.length,
            files: [{ path: name, size: bytes.length }],
            location: `/home/me/${name}`,
            complete: true,
            state: null,
        };
        this.bundles.set(bundle.id, { bundle, bytes });
        return bundle;
    }

    public read = async (id: string, offset: number, length: number): Promise<Uint8Array> =>
        this.bundles.get(id)!.bytes.slice(offset, offset + length);

    public createDownload = async (
        name: string,
        kind: "file" | "folder",
        files: DirectShareFile[],
    ): Promise<DirectShareBundle> => {
        const size = files.reduce((total, file) => total + file.size, 0);
        if (this.freeBytes !== null && size > this.freeBytes) throw new Error("direct-share:no_space");
        const bundle: DirectShareBundle = {
            id: `bundle-${this.next++}`,
            role: "download",
            name,
            kind,
            size,
            files,
            location: `/home/me/Downloads/${name}.aetherpart`,
            complete: false,
            state: null,
        };
        this.bundles.set(bundle.id, { bundle, bytes: new Uint8Array(size) });
        return bundle;
    };

    public write = async (id: string, offset: number, data: Uint8Array): Promise<void> => {
        this.bundles.get(id)!.bytes.set(data, offset);
    };

    public verify = async (id: string, pieceSize: number, hashes: Uint8Array): Promise<number[]> => {
        const { bytes } = this.bundles.get(id)!;
        const bad: number[] = [];
        for (let i = 0; i < hashes.length / 32; i++) {
            const digest = await sha256(bytes.slice(i * pieceSize, (i + 1) * pieceSize));
            if (digest.some((b, j) => b !== hashes[i * 32 + j])) bad.push(i);
        }
        return bad;
    };

    public finish = async (id: string): Promise<DirectShareBundle> => {
        const entry = this.bundles.get(id)!;
        entry.bundle = { ...entry.bundle, complete: true, location: `/home/me/Downloads/${entry.bundle.name}` };
        return entry.bundle;
    };

    public setState = async (id: string, state: string): Promise<void> => {
        const entry = this.bundles.get(id);
        if (entry) entry.bundle.state = state;
    };

    public freeSpace = async (): Promise<number | null> => this.freeBytes;
}

/** One person's device: its disk, its transfers, and the signals it gets. */
class Device {
    public readonly disk = new FakeDisk();
    public readonly tasks = new Map<string, Transfer>();
    public readonly context: TransferContext;
    public calm = false;
    public readonly announced: string[] = [];

    public constructor(
        public readonly self: SignalSender,
        network: Network,
    ) {
        this.context = {
            api: this.disk as unknown as DirectShareApi,
            self,
            newLink: async () => new FakeLink() as unknown as PeerLink,
            sendSignal: async (to, signal) => network.deliver(self, to, signal),
            calm: () => this.calm,
            changed: () => {},
            announceHave: (task) => this.announced.push(task.shareId),
        };
    }

    public async receive(from: SignalSender, signal: DirectShareSignal): Promise<void> {
        const task = this.tasks.get(signal.share);
        if (!task) return;
        if (signal.kind === "offer") await task.acceptOffer(from, signal);
        else if (task instanceof DownloadTask) await task.onSignal(from, signal);
    }
}

class Network {
    public readonly devices = new Map<string, Device>();
    /** Devices that are offline: their signals are not delivered. */
    public readonly offline = new Set<string>();

    public add(userId: string): Device {
        const device = new Device({ userId, deviceId: `${userId}-dev` }, this);
        this.devices.set(userId, device);
        return device;
    }

    public async deliver(from: SignalSender, to: SignalSender, signal: Omit<DirectShareSignal, "v" | "ts">) {
        const device = this.devices.get(to.userId);
        if (!device || this.offline.has(to.userId)) return true;
        setTimeout(() => void device.receive(from, { ...signal, v: 1, ts: Date.now() }), 1);
        return true;
    }
}

async function shareFrom(device: Device, name: string, bytes: Uint8Array): Promise<DirectShareInfo> {
    const bundle = device.disk.addShare(name, bytes);
    const pieceSize = pieceSizeFor(bytes.length);
    const hashes = new Uint8Array(pieceCount(bytes.length, pieceSize) * 32);
    for (let i = 0; i < hashes.length / 32; i++) {
        hashes.set(await sha256(bytes.slice(i * pieceSize, (i + 1) * pieceSize)), i * 32);
    }
    const manifest: Manifest = { name, kind: "file", pieceSize, files: bundle.files, size: bytes.length, hashes };
    const encoded = encodeManifest(manifest);
    const info: DirectShareInfo = {
        v: 1,
        id: `share-${name}`,
        name,
        kind: "file",
        size: bytes.length,
        files: 1,
        manifest: await manifestDigest(encoded),
        device_id: device.self.deviceId,
    };
    device.tasks.set(
        info.id,
        new ShareTask(device.context, info, "!room", "$event", bundle, { manifest, bytes: encoded }),
    );
    return info;
}

function download(device: Device, info: DirectShareInfo, sender: string, help = true): DownloadTask {
    const task = new DownloadTask(device.context, info, "!room", "$event", sender, help);
    device.tasks.set(info.id, task);
    return task;
}

function randomBytes(length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (i * 7919 + (i >> 8)) & 0xff;
    return bytes;
}

/** Compares big byte arrays quickly; a deep equality check would take seconds. */
function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
    return !!a && Buffer.from(a).equals(Buffer.from(b));
}

function downloaded(device: Device): Uint8Array | undefined {
    return [...device.disk.bundles.values()].find((entry) => entry.bundle.role === "download")?.bytes;
}

afterEach(() => {
    FakeLink.unreachable = false;
    FakeLink.thorough = [];
    vi.useRealTimers();
});

describe("direct transfers", { timeout: 30_000 }, () => {
    it("downloads a file from the person who shared it, checks it and finishes it", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const bytes = randomBytes(1_300_000);
        const info = await shareFrom(caio, "modpack.zip", bytes);

        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("complete"), { timeout: 10_000 });

        expect(sameBytes(downloaded(ana), bytes)).toBe(true);
        const finished = [...ana.disk.bundles.values()][0].bundle;
        expect(finished.complete).toBe(true);
        expect(JSON.parse(finished.state!).status).toBe("complete");
        expect(ana.announced).toEqual([info.id]);
        expect(caio.tasks.get(info.id)!.status).toMatchObject({ state: "sharing" });
    });

    it("downloads from others who have it once the person who shared it goes offline", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const bia = network.add("@bia:hs");
        const bytes = randomBytes(900_000);
        const info = await shareFrom(caio, "world.zip", bytes);

        const first = download(ana, info, "@caio:hs");
        first.start();
        await vi.waitFor(() => expect(first.status.state).toBe("complete"), { timeout: 10_000 });

        network.offline.add("@caio:hs");
        const second = download(bia, info, "@caio:hs");
        second.addHolder(ana.self);
        second.start();
        await vi.waitFor(() => expect(second.status.state).toBe("complete"), { timeout: 10_000 });
        expect(sameBytes(downloaded(bia), bytes)).toBe(true);
    });

    it("shows both sides how far along it is and who it comes from, also after a restart", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "world.zip", randomBytes(6_000_000));
        const share = caio.tasks.get(info.id)!;
        const task = download(ana, info, "@caio:hs", false);
        const progress: number[] = [];
        const from: unknown[] = [];
        const write = ana.disk.write;
        ana.disk.write = async (...args) => {
            const [{ status }, theirs] = [task, share.status];
            if (status.state === "downloading") from.push(...status.from.map(({ userId }) => userId));
            if (theirs.state === "sharing") progress.push(...theirs.to.map((person) => person.progress));
            await write(...args);
        };
        task.start();
        await vi.waitFor(() => expect(progress.length).toBeGreaterThan(3), { timeout: 10_000 });
        task.pause();
        await vi.waitFor(() => expect(task.status.state).toBe("paused"));

        // Someone who does not help share it does not say what they have, so this comes from what was sent.
        expect(progress).toEqual([...progress].sort((a, b) => a - b));
        expect(progress.at(-1)).toBeGreaterThan(0);
        expect(progress.at(-1)).toBeLessThanOrEqual(1);
        expect(new Set(from)).toEqual(new Set(["@caio:hs"]));
        await vi.waitFor(() => {
            const stored = JSON.parse([...ana.disk.bundles.values()][0].bundle.state!);
            expect(stored.status).toBe("paused");
            expect(stored.from["@caio:hs"]).toBeGreaterThan(0);
        });
    });

    it("waits while everyone who has it is offline, and starts when they come back", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(300_000));
        network.offline.add("@caio:hs");

        vi.useFakeTimers({ shouldAdvanceTime: true });
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.advanceTimersByTimeAsync(16_000);
        expect(task.status.state).toBe("waiting");

        // Caio's app starts and finds the old offer: it says it is online, and the download starts.
        network.offline.delete("@caio:hs");
        await task.onSignal(caio.self, {
            v: 1,
            share: info.id,
            room: "!room",
            session: "old",
            kind: "online",
            ts: Date.now(),
        });
        vi.useRealTimers();
        await vi.waitFor(() => expect(task.status.state).toBe("complete"), { timeout: 10_000 });
    });

    it("asks again straight away when an answer comes after it stopped waiting for it", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(300_000));
        network.offline.add("@caio:hs");

        vi.useFakeTimers({ shouldAdvanceTime: true });
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.advanceTimersByTimeAsync(16_000);
        expect(task.status.state).toBe("waiting");

        network.offline.delete("@caio:hs");
        await task.onSignal(caio.self, {
            v: 1,
            share: info.id,
            room: "!room",
            session: "old",
            kind: "answer",
            sdp: "late",
            ts: Date.now(),
        });
        vi.useRealTimers();
        // Well before the 15 seconds until it would have tried again by itself.
        await vi.waitFor(() => expect(task.status.state).toBe("complete"), { timeout: 5_000 });
    });

    it("does not keep asking someone whose answers always come too late", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(10_000));
        let offers = 0;
        vi.useFakeTimers();
        caio.receive = async (_from, signal) => {
            offers++;
            const late = { ...signal, kind: "answer" as const };
            setTimeout(() => void task.onSignal(caio.self, late), 20_000);
        };
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        // Asked again at once a single time, then less and less often.
        expect(offers).toBeLessThanOrEqual(6);
        task.dispose();
    });

    it("asks again at once, but only once, when its offer looks too old to the device that has the files", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(300_000));
        const { receive } = caio;
        let offers = 0;
        let tooOld = 1;
        const replaces: Array<string | undefined> = [];
        const sessions: string[] = [];
        // Like a device whose clock is ahead: it says it is online instead of answering.
        caio.receive = async (from, signal) => {
            offers++;
            replaces.push(signal.replaces);
            sessions.push(signal.session);
            if (offers > tooOld) return receive.call(caio, from, signal);
            await caio.context.sendSignal(from, {
                share: signal.share,
                room: signal.room,
                session: signal.session,
                kind: "online",
            });
        };
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("complete"), { timeout: 5_000 });
        expect(offers).toBe(2);
        // The second says which one it replaces, so that a clock that is off does not matter.
        expect(replaces).toEqual([undefined, sessions[0]]);

        // One that never gets past that is not asked over and over.
        offers = 0;
        tooOld = Infinity;
        ana.tasks.clear();
        const again = download(ana, info, "@caio:hs");
        again.start();
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        expect(offers).toBe(2);
        again.dispose();
    });

    it("says when the two computers cannot reach each other", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(10_000));
        FakeLink.unreachable = true;
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("unreachable"), { timeout: 5_000 });

        // Finding the addresses may have been cut short, so it tries again soon, and both take their time for it.
        await vi.waitFor(() => expect(FakeLink.thorough).toEqual([false, false, true, true]), { timeout: 5_000 });
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        expect(FakeLink.thorough).toHaveLength(4);
    });

    it("starts one connection at a time to each device, and tries later when one cannot be set up", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(10_000));
        let attempts = 0;
        let fail: (() => void) | undefined;
        // Like a connection whose servers take a while to come, then cannot be made at all.
        ana.context.newLink = () => {
            attempts++;
            return new Promise((_, reject) => (fail = () => reject(new Error("WebRTC is off"))));
        };
        const task = download(ana, info, "@caio:hs");
        task.start();
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        expect(attempts).toBe(1);

        fail!();
        await vi.waitFor(() => expect(task.status.state).toBe("waiting"));
        expect(attempts).toBe(1);
    });

    it("fails clearly when there is no room for the download", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        ana.disk.freeBytes = 1000;
        const info = await shareFrom(caio, "big.zip", randomBytes(50_000));
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() =>
            expect(task.status).toEqual({ state: "failed", reason: "no_space", needed: 50_000, free: 1000 }),
        );
    });

    it("stops when the person who shared it stops sharing", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(10_000));
        (caio.tasks.get(info.id) as ShareTask).stop();
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status).toEqual({ state: "failed", reason: "stopped" }));
    });

    it("tells the uploader to leave room for a call", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        ana.calm = true;
        const info = await shareFrom(caio, "map.zip", randomBytes(10_000));
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("complete"));
    });

    it("refuses a manifest that does not match the share", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const info = await shareFrom(caio, "map.zip", randomBytes(10_000));
        const task = download(ana, { ...info, manifest: "A".repeat(43) + "=" }, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("failed"));
        expect(downloaded(ana)).toBeUndefined();
    });

    describe("of a video", () => {
        const PIECE = 256 * 1024;
        /** The pieces a device was asked for, in order. */
        const asked = async (
            name: string,
            onPiece?: (task: DownloadTask, count: number) => void,
        ): Promise<number[]> => {
            const network = new Network();
            const caio = network.add("@caio:hs");
            const ana = network.add("@ana:hs");
            const bytes = randomBytes(80 * PIECE);
            const info = await shareFrom(caio, name, bytes);
            const pieces: number[] = [];
            const read = caio.disk.read;
            caio.disk.read = (id, offset, length) => {
                pieces.push(offset / PIECE);
                return read(id, offset, length);
            };
            const task = download(ana, info, "@caio:hs");
            const write = ana.disk.write;
            let count = 0;
            ana.disk.write = async (...args) => {
                await write(...args);
                onPiece?.(task, ++count);
            };
            task.start();
            await vi.waitFor(() => expect(task.status.state).toBe("complete"), { timeout: 20_000 });
            expect(sameBytes(downloaded(ana), bytes)).toBe(true);
            return pieces;
        };

        it("gets its start and its end first, then goes on in order", async () => {
            const pieces = await asked("clip.mp4");
            // The sender reads the next piece while one goes out, so two neighbours may be the other way around.
            expect(pieces.slice(0, 3).sort((a, b) => a - b)).toEqual([0, 1, 79]);
            expect(pieces.slice(3, 12)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
        });

        it("asks for no piece twice, though pieces take a while to be written", async () => {
            const pieces = await asked("clip.mp4");
            expect(pieces).toHaveLength(80);
            expect(new Set(pieces).size).toBe(80);
        });

        it("gets what the player jumps to before what was asked for already", async () => {
            const pieces = await asked("clip.mp4", (task, count) => {
                if (count === 3) task.want([60 * PIECE + 5]);
            });
            const at = pieces.indexOf(60);
            // A few were on their way already.
            expect(at).toBeLessThan(12);
            expect(pieces.slice(at - 1, at + 5)).toEqual(expect.arrayContaining([60, 61, 62, 63, 64]));
        });
    });

    it("tells the desktop host which pieces of a video are here after a restart", async () => {
        const network = new Network();
        const ana = network.add("@ana:hs");
        const info = await shareFrom(network.add("@caio:hs"), "clip.mp4", randomBytes(1_300_000));
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(ana.disk.bundles.size).toBe(1));
        task.pause();
        const [{ bundle }] = ana.disk.bundles.values();
        await vi.waitFor(() => expect(JSON.parse(bundle.state!).status).toBe("paused"));
        const stored = { ...JSON.parse(bundle.state!), pieces: "oA==" };
        task.dispose();

        const setPieces = vi.fn(async () => {});
        const context = { ...ana.context, api: { ...ana.context.api, setPieces } };
        DownloadTask.restore(context, { ...bundle, complete: false }, stored).dispose();
        expect(setPieces).toHaveBeenCalledExactlyOnceWith(bundle.id, 256 * 1024, new Uint8Array([0xa0]));
    });

    it("can be paused and resumed", async () => {
        const network = new Network();
        const caio = network.add("@caio:hs");
        const ana = network.add("@ana:hs");
        const bytes = randomBytes(2_000_000);
        const info = await shareFrom(caio, "map.zip", bytes);
        const task = download(ana, info, "@caio:hs");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("downloading"), { timeout: 5_000 });
        // Too early to say how long is left.
        expect(task.status).toMatchObject({ eta: null });
        task.pause();
        expect(task.status.state).toBe("paused");
        task.start();
        await vi.waitFor(() => expect(task.status.state).toBe("complete"), { timeout: 10_000 });

        expect(sameBytes(downloaded(ana), bytes)).toBe(true);
    });
});
