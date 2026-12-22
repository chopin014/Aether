import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const source = readFileSync(require.resolve("@element-hq/element-call-component"), "utf8");

/** The text of the shipped bundle from `from` up to (not including) `to`. */
function slice(from: string, to: string): string {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
}

/** tslib's `__awaiter`, which the bundle's generator-based async methods run through. */
function awaiter(thisArg: unknown, _args: unknown, _p: unknown, generator: () => Generator): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const gen = generator.call(thisArg);
        const step = (next: () => IteratorResult<unknown>): void => {
            let result: IteratorResult<unknown>;
            try {
                result = next();
            } catch (error) {
                reject(error);
                return;
            }
            if (result.done) resolve(result.value);
            else
                Promise.resolve(result.value).then(
                    (value) => step(() => gen.next(value)),
                    (error) => step(() => gen.throw(error)),
                );
        };
        step(() => gen.next());
    });
}

const RoomEvent = { DataReceived: "dataReceived", ParticipantConnected: "participantConnected" };

interface Carrier {
    canReach(userId: string, deviceId: string): boolean;
    send(userId: string, deviceId: string, message: object): void;
}

/** What the fast lane hands on about the people in the media room (see ElementCallRemoteMicrophone.test.ts). */
const remoteMicrophones = {
    arrivedAt: new WeakMap<object, number>(),
    takeMuteAnnouncement: vi.fn<(identity: string, payload: Uint8Array) => void>(),
};
const voiceStateTopic = "io.aether.voice";

function loadCarrier(): {
    aetherSealedTopic: string;
    aetherAttachCarrier: (room: unknown, client: unknown, session: unknown, log: unknown) => () => void;
    aetherReleaseRoom: (room: object) => Promise<void>;
    aetherCarrierHoldMaxMs: number;
} {
    return new Function(
        "q",
        "aetherParticipantArrivedAt",
        "aetherTakeMuteAnnouncement",
        "aetherVoiceStateTopic",
        `${slice("const aetherSealedTopic", "// Aether: sound triggers travel with the call")};
        return { aetherSealedTopic, aetherAttachCarrier, aetherReleaseRoom, aetherCarrierHoldMaxMs };`,
    )(RoomEvent, remoteMicrophones.arrivedAt, remoteMicrophones.takeMuteAnnouncement, voiceStateTopic);
}

describe("Element Call's fast lane", () => {
    const setup = () => {
        const { aetherAttachCarrier, aetherSealedTopic } = loadCarrier();
        const room = Object.assign(new EventEmitter(), {
            remoteParticipants: new Map([["@bob:x:BOB", {}]]),
            localParticipant: { publishData: vi.fn().mockResolvedValue(undefined) },
        });
        const client = { aetherReceiveCarriedToDevice: vi.fn().mockResolvedValue(undefined) };
        let carrier: Carrier | undefined;
        const session = {
            aetherSetCarrier: vi.fn((c: Carrier | undefined) => (carrier = c)),
            aetherOnReachable: vi.fn(),
        };
        const log = { info: vi.fn(), warn: vi.fn() };
        const detach = aetherAttachCarrier(room, client, session, log);
        return { room, client, session, detach, topic: aetherSealedTopic, carrier: () => carrier };
    };

    it("reaches the devices in the media room, by their LiveKit identity", () => {
        const { carrier } = setup();
        expect(carrier()!.canReach("@bob:x", "BOB")).toBe(true);
        expect(carrier()!.canReach("@bob:x", "OTHER")).toBe(false);
    });

    it("sends a sealed message reliably, to that device only, on its own topic", () => {
        const { carrier, room, topic } = setup();
        carrier()!.send("@bob:x", "BOB", { type: "m.room.encrypted", content: { ciphertext: "c" } });
        const [payload, options] = room.localParticipant.publishData.mock.calls[0]!;
        expect(JSON.parse(new TextDecoder().decode(payload))).toEqual({
            type: "m.room.encrypted",
            content: { ciphertext: "c" },
        });
        expect(options).toEqual({ reliable: true, topic, destinationIdentities: ["@bob:x:BOB"] });
    });

    it("passes sealed messages to the client's crypto, naming the sender as LiveKit identified it", () => {
        const { room, client, topic } = setup();
        const message = { type: "m.room.encrypted", content: { ciphertext: "c" } };
        const payload = new TextEncoder().encode(JSON.stringify(message));
        room.emit(RoomEvent.DataReceived, payload, { identity: "@bob:x:BOB" }, 0, topic);
        expect(client.aetherReceiveCarriedToDevice).toHaveBeenCalledWith([{ ...message, sender: "@bob:x" }]);
    });

    it("takes a sealed message that arrives before the media room knows its sender, by the packet's identity", () => {
        const { room, client, topic } = setup();
        const message = { type: "m.room.encrypted", content: { ciphertext: "c" } };
        const payload = new TextEncoder().encode(JSON.stringify(message));
        room.emit(RoomEvent.DataReceived, payload, undefined, 0, topic);
        expect(client.aetherReceiveCarriedToDevice).not.toHaveBeenCalled();
        room.emit(RoomEvent.DataReceived, payload, undefined, 0, topic, 0, "@carol:x:CAROL");
        expect(client.aetherReceiveCarriedToDevice).toHaveBeenCalledWith([{ ...message, sender: "@carol:x" }]);
        // LiveKit passes that identity on with each user packet.
        const dispatch = slice("this.handleDataPacket = (e, t) => {", "this.handleSipDtmf = (e, t) => {");
        expect(dispatch).toContain("this.handleUserPacket(n, e.value.value, e.kind, t, e.participantIdentity)");
        expect(dispatch).toContain("this.emit(q.DataReceived, t.payload, e, n, t.topic, r, i)");
    });

    it.each([
        ["another topic", () => [{ type: "m.room.encrypted", content: {} }, "io.aether.soundboard"] as const],
        [
            "a message that is not Olm ciphertext",
            (topic: string) => [{ type: "io.aether.call.hello", content: {} }, topic] as const,
        ],
        ["something that is not JSON", (topic: string) => ["not json", topic] as const],
    ])("ignores %s", (_, make) => {
        const { room, client, topic } = setup();
        const [message, packetTopic] = make(topic);
        const text = typeof message === "string" ? message : JSON.stringify(message);
        room.emit(RoomEvent.DataReceived, new TextEncoder().encode(text), { identity: "@bob:x:BOB" }, 0, packetTopic);
        expect(client.aetherReceiveCarriedToDevice).not.toHaveBeenCalled();
    });

    it("tells the session about devices arriving in the media room", () => {
        const { room, session } = setup();
        room.emit(RoomEvent.ParticipantConnected, { identity: "@carol:x:CAROL" });
        expect(session.aetherOnReachable).toHaveBeenCalledWith("@carol:x", "CAROL");
    });

    it("notes when each participant arrived in the media room", () => {
        const { room } = setup();
        const carol = { identity: "@carol:x:CAROL" };
        room.emit(RoomEvent.ParticipantConnected, carol);
        expect(remoteMicrophones.arrivedAt.get(carol)).toBeCloseTo(Date.now(), -2);
    });

    it("passes mute announcements on, also from a sender the media room does not know yet", () => {
        const { room, topic } = setup();
        remoteMicrophones.takeMuteAnnouncement.mockClear();
        const payload = new TextEncoder().encode(JSON.stringify({ type: "io.aether.voice_state", muted: true }));
        room.emit(RoomEvent.DataReceived, payload, { identity: "@bob:x:BOB" }, 0, voiceStateTopic);
        room.emit(RoomEvent.DataReceived, payload, undefined, 0, voiceStateTopic, 0, "@carol:x:CAROL");
        room.emit(RoomEvent.DataReceived, payload, { identity: "@bob:x:BOB" }, 0, topic);
        expect(remoteMicrophones.takeMuteAnnouncement.mock.calls).toEqual([
            ["@bob:x:BOB", payload],
            ["@carol:x:CAROL", payload],
        ]);
    });

    it("closes the fast lane when detached", () => {
        const { room, session, client, topic, detach } = setup();
        detach();
        expect(session.aetherSetCarrier).toHaveBeenLastCalledWith(undefined);
        expect(room.listenerCount(RoomEvent.DataReceived)).toBe(0);
        room.emit(RoomEvent.DataReceived, new Uint8Array(), { identity: "@bob:x:BOB" }, 0, topic);
        room.emit(RoomEvent.ParticipantConnected, { identity: "@carol:x:CAROL" });
        expect(client.aetherReceiveCarriedToDevice).not.toHaveBeenCalled();
        expect(session.aetherOnReachable).not.toHaveBeenCalled();
    });

    it("does nothing with a session or client that has no fast lane", () => {
        const { aetherAttachCarrier } = loadCarrier();
        const room = Object.assign(new EventEmitter(), { remoteParticipants: new Map(), localParticipant: {} });
        aetherAttachCarrier(room, {}, {}, { info: vi.fn(), warn: vi.fn() })();
        expect(room.listenerCount(RoomEvent.DataReceived)).toBe(0);
    });

    it("lets sealed messages and remote play's controller packets skip LiveKit's own data encryption, and nothing else", () => {
        const send = slice("\tsendDataPacket(e, t) {", "\t\t\tt === My.RELIABLE && (e.sequence");
        // Both are sealed end to end already: Olm for sealed messages, each grant's own key for controller packets.
        expect(send).toContain(
            '!(e.value?.case === "user" && (e.value.value?.topic === aetherSealedTopic || ' +
                "e.value.value?.topic === aetherRemotePlayInputTopic))",
        );
    });
});

describe("Element Call's media room as we leave", () => {
    it("waits for what the fast lane holds it open for before it disconnects, for a moment at most", async () => {
        vi.useFakeTimers();
        try {
            const { aetherAttachCarrier, aetherReleaseRoom, aetherCarrierHoldMaxMs } = loadCarrier();
            const room = Object.assign(new EventEmitter(), {
                remoteParticipants: new Map([["@bob:x:BOB", {}]]),
                localParticipant: { publishData: vi.fn(() => new Promise(() => {})) },
            });
            let carrier: Carrier & { hold(until: Promise<unknown>): void };
            const session = { aetherSetCarrier: (c: typeof carrier) => (carrier = c), aetherOnReachable: vi.fn() };
            aetherAttachCarrier(room, { aetherReceiveCarriedToDevice: vi.fn() }, session, { info: vi.fn() });
            // Nothing held: no wait at all.
            let released = false;
            void aetherReleaseRoom(room).then(() => (released = true));
            await vi.advanceTimersByTimeAsync(0);
            expect(released).toBe(true);

            // A farewell still being encrypted, then sent: the room waits for both.
            let encrypted!: () => void;
            carrier!.hold(new Promise<void>((resolve) => (encrypted = resolve)));
            released = false;
            void aetherReleaseRoom(room).then(() => (released = true));
            await vi.advanceTimersByTimeAsync(100);
            expect(released).toBe(false);
            encrypted();
            await vi.advanceTimersByTimeAsync(0);
            expect(released).toBe(true);

            // A send that never completes holds it up only so long.
            carrier!.send("@bob:x", "BOB", { type: "m.room.encrypted", content: {} });
            released = false;
            void aetherReleaseRoom(room).then(() => (released = true));
            await vi.advanceTimersByTimeAsync(aetherCarrierHoldMaxMs - 1);
            expect(released).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(released).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("waits for a farewell whose encryption ends after the room began to close, within the same moment", async () => {
        vi.useFakeTimers();
        try {
            const { aetherAttachCarrier, aetherReleaseRoom, aetherCarrierHoldMaxMs } = loadCarrier();
            let published!: () => void;
            const room = Object.assign(new EventEmitter(), {
                remoteParticipants: new Map([["@bob:x:BOB", {}]]),
                localParticipant: { publishData: vi.fn(() => new Promise<void>((resolve) => (published = resolve))) },
            });
            let carrier: Carrier & { hold(until: Promise<unknown>): void };
            const session = { aetherSetCarrier: (c: typeof carrier) => (carrier = c), aetherOnReachable: vi.fn() };
            aetherAttachCarrier(room, { aetherReceiveCarriedToDevice: vi.fn() }, session, { info: vi.fn() });
            // As the session says farewell: its hold covers the encryption, and the send starts once that ends.
            let encrypted!: () => void;
            carrier!.hold(
                new Promise<void>((resolve) => (encrypted = resolve)).then(() =>
                    carrier.send("@bob:x", "BOB", { type: "m.room.encrypted", content: {} }),
                ),
            );
            let released = false;
            void aetherReleaseRoom(room).then(() => (released = true));
            await vi.advanceTimersByTimeAsync(100);
            encrypted();
            await vi.advanceTimersByTimeAsync(0);
            expect(room.localParticipant.publishData).toHaveBeenCalledOnce();
            // The send started after the room began to close: it is still waited for.
            expect(released).toBe(false);
            await vi.advanceTimersByTimeAsync(100);
            expect(released).toBe(false);
            published();
            await vi.advanceTimersByTimeAsync(0);
            expect(released).toBe(true);

            // Sends that keep coming hold the room up no longer than the one moment from when it began to close.
            released = false;
            carrier!.hold(Promise.resolve().then(() => carrier.send("@bob:x", "BOB", { type: "x", content: {} })));
            void aetherReleaseRoom(room).then(() => (released = true));
            await vi.advanceTimersByTimeAsync(aetherCarrierHoldMaxMs - 1);
            carrier!.hold(new Promise(() => {}));
            expect(released).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(released).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("is what LiveKit's room waits for as the connection stops", () => {
        const stop = slice("\tasync stop() {\n\t\t// Aether: a farewell", "\n\t}\n}, C4 =");
        expect(stop).toContain("await aetherReleaseRoom(this.livekitRoom), await this.livekitRoom.disconnect()");
    });
});

describe("LiveKit's data connection after a failed attempt", () => {
    const load = (): { ensurePublisherConnected(this: unknown, kind: number): Promise<void> } =>
        new Function("K", `return { ${slice("ensurePublisherConnected(e) {", "\tverifyTransport() {")} };`)(awaiter);

    it("tries again on the next message instead of failing every later one", async () => {
        const engine = Object.assign(load(), {
            publisherConnectionPromise: undefined as Promise<void> | undefined,
            ensureDataTransportConnected: vi
                .fn()
                .mockRejectedValueOnce(new Error("PC manager is closed"))
                .mockResolvedValue(undefined),
        });
        await expect(engine.ensurePublisherConnected(0)).rejects.toThrow("PC manager is closed");
        await expect(engine.ensurePublisherConnected(0)).resolves.toBeUndefined();
        expect(engine.ensureDataTransportConnected).toHaveBeenCalledTimes(2);
        // A connection that worked is kept.
        await engine.ensurePublisherConnected(0);
        expect(engine.ensureDataTransportConnected).toHaveBeenCalledTimes(2);
    });
});
