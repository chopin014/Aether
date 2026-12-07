/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { ClientEvent } from "matrix-js-sdk/src/matrix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeFakeClient, makeFakeCrypto } from "../../test/test-utils/aetherPresence";
import { CallEvent, ElementCall } from "../../models/Call";
import { CallStoreEvent } from "../../stores/CallStore";
import {
    type IncomingStreamRequest,
    STREAM_REQUEST_COOLDOWN_MS,
    STREAM_REQUEST_EVENT_TYPE,
    StreamRequests,
} from "./StreamRequests";
import { type StreamableGame } from "./StreamableGame";

const ME = "@me:example.org";
const PLAYER = "@player:example.org";
const OTHER = "@other:example.org";
const ROOM = "!voice:example.org";

/** A connected call with the given people (user ID → device IDs in the call). */
function fakeCall(people: Record<string, string[]>, roomId = ROOM) {
    const call = Object.create(ElementCall.prototype) as ElementCall;
    const emitter = new EventEmitter();
    const screenShare = { available: true, sharing: false, remoteSharerIds: [] as string[] };
    let participants = new Map<{ userId: string; name: string }, Set<string>>();
    const setPeople = (next: Record<string, string[]>): void => {
        participants = new Map(
            Object.entries(next).map(([userId, devices]) => [{ userId, name: userId.slice(1, -12) }, new Set(devices)]),
        );
    };
    setPeople(people);
    // These are getters on the class, so the fake defines its own.
    Object.defineProperty(call, "screenShare", { get: () => screenShare });
    Object.defineProperty(call, "participants", { get: () => participants });
    Object.defineProperty(call, "roomId", { get: () => roomId });
    Object.assign(call, {
        on: (e: string, l: () => void) => emitter.on(e, l),
        off: (e: string, l: () => void) => emitter.off(e, l),
        toggleScreenShare: vi.fn(async () => {
            screenShare.sharing = !screenShare.sharing;
            emitter.emit(CallEvent.ScreenShare);
        }),
    });
    return {
        call: call as ElementCall & { toggleScreenShare: ReturnType<typeof vi.fn> },
        screenShare,
        emitter,
        setPeople: (next: Record<string, string[]>) => {
            setPeople(next);
            emitter.emit(CallEvent.Participants);
        },
    };
}

function fakeCallStore(calls: ElementCall[] = []) {
    const emitter = new EventEmitter();
    const store = {
        connectedCalls: new Set(calls),
        on: (e: CallStoreEvent.ConnectedCalls, l: () => void) => emitter.on(e, l),
        off: (e: CallStoreEvent.ConnectedCalls, l: () => void) => emitter.off(e, l),
        set: (next: ElementCall[]) => {
            store.connectedCalls = new Set(next);
            emitter.emit(CallStoreEvent.ConnectedCalls);
        },
    };
    return store;
}

function request(sender: string, content: unknown, { encrypted = true, from = sender } = {}) {
    return {
        message: { type: STREAM_REQUEST_EVENT_TYPE, sender, content },
        encryptionInfo: encrypted
            ? { sender: from, senderDevice: "DEV", senderCurve25519KeyBase64: "key", senderVerified: false }
            : null,
    };
}

describe("StreamRequests", () => {
    let now: number;
    let shown: IncomingStreamRequest[];
    let hidden: string[];
    let game: StreamableGame | undefined;
    const prepareStream = vi.fn(async () => ({ sourceId: "window:1:0", name: "Factorio" }));
    const cancelStream = vi.fn(async () => {});

    beforeEach(() => {
        vi.useFakeTimers();
        now = 1_000_000;
        shown = [];
        hidden = [];
        game = { name: "Factorio", pid: 4242 };
        prepareStream.mockClear();
        cancelStream.mockClear();
    });
    afterEach(() => vi.useRealTimers());

    function setup({
        people = { [ME]: ["MINE"], [PLAYER]: ["P1"] } as Record<string, string[]>,
        devices = { [PLAYER]: ["P1", "P2"] } as Record<string, string[]>,
        desktop = true,
    } = {}) {
        const crypto = makeFakeCrypto(devices);
        const client = makeFakeClient({ userId: ME, crypto });
        const fake = fakeCall(people);
        const callStore = fakeCallStore([fake.call]);
        const requests = new StreamRequests({
            client,
            callStore,
            desktop: desktop ? { prepareStream, cancelStream } : undefined,
            streamableGameFor: () => game,
            show: (r) => shown.push(r),
            hide: (key) => hidden.push(key),
            now: () => now,
        });
        requests.start();
        const receive = (r: ReturnType<typeof request>): void => {
            client.emit(ClientEvent.ReceivedToDeviceMessage, r as never);
        };
        return { client, crypto, fake, callStore, requests, receive };
    }

    describe("asking", () => {
        it("offers to ask only someone in the same call, never yourself", () => {
            const { requests, callStore } = setup();
            expect(requests.askState(PLAYER)).toBe("ask");
            expect(requests.askState(OTHER)).toBeUndefined();
            expect(requests.askState(ME)).toBeUndefined();
            callStore.set([]);
            expect(requests.askState(PLAYER)).toBeUndefined();
        });

        it("does not offer to ask someone who is already sharing", () => {
            const { requests, fake } = setup();
            const changed = vi.fn();
            requests.subscribe(changed);
            fake.screenShare.remoteSharerIds = [PLAYER];
            fake.emitter.emit(CallEvent.ScreenShare);
            expect(changed).toHaveBeenCalled();
            expect(requests.askState(PLAYER)).toBeUndefined();
        });

        it("sends one encrypted request to the person's devices in the call, then waits a minute", async () => {
            const { requests, crypto, client } = setup();
            const changed = vi.fn();
            requests.subscribe(changed);
            await expect(requests.ask(PLAYER)).resolves.toBe(true);

            expect(crypto.encryptToDeviceMessages).toHaveBeenCalledWith(
                STREAM_REQUEST_EVENT_TYPE,
                [{ userId: PLAYER, deviceId: "P1" }],
                { v: 1, room_id: ROOM, ts: now },
            );
            const [, contentMap] = vi.mocked(client.sendToDevice).mock.calls[0];
            expect([...contentMap.get(PLAYER)!.keys()]).toEqual(["P1"]);
            expect(requests.askState(PLAYER)).toBe("asked");
            expect(changed).toHaveBeenCalled();

            // A second ask during the wait sends nothing.
            await expect(requests.ask(PLAYER)).resolves.toBe(false);
            expect(client.sendToDevice).toHaveBeenCalledTimes(1);

            changed.mockClear();
            now += STREAM_REQUEST_COOLDOWN_MS;
            vi.advanceTimersByTime(STREAM_REQUEST_COOLDOWN_MS);
            expect(changed).toHaveBeenCalled();
            expect(requests.askState(PLAYER)).toBe("ask");
        });

        it("does not send to a device the call names but the person's keys do not list", async () => {
            const { requests, client } = setup({
                people: { [ME]: ["MINE"], [PLAYER]: ["FAKE"] },
                devices: { [PLAYER]: ["P1"] },
            });
            await expect(requests.ask(PLAYER)).resolves.toBe(false);
            expect(client.sendToDevice).not.toHaveBeenCalled();
            // Nothing went out, so asking again is allowed.
            expect(requests.askState(PLAYER)).toBe("ask");
        });
    });

    describe("being asked", () => {
        const valid = (): object => ({ v: 1, room_id: ROOM, ts: now });

        it("shows a request from someone in the call, and streams the game on Stream", async () => {
            const { receive, fake } = setup({ people: { [ME]: ["MINE"], [PLAYER]: ["P1"] } });
            receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(1);
            expect(shown[0]).toMatchObject({ userId: PLAYER, displayName: "player", game: "Factorio" });

            shown[0].accept();
            await vi.runAllTimersAsync();
            expect(hidden).toEqual([shown[0].key]);
            expect(prepareStream).toHaveBeenCalledWith(4242);
            expect(fake.call.toggleScreenShare).toHaveBeenCalledTimes(1);
            expect(cancelStream).not.toHaveBeenCalled();
        });

        it("Not now only closes the request", async () => {
            const { receive, fake } = setup();
            receive(request(PLAYER, valid()));
            shown[0].decline();
            await vi.runAllTimersAsync();
            expect(hidden).toEqual([shown[0].key]);
            expect(fake.call.toggleScreenShare).not.toHaveBeenCalled();
        });

        it.each([
            ["unencrypted", () => request(PLAYER, valid(), { encrypted: false })],
            ["from another sender than it claims", () => request(PLAYER, valid(), { from: OTHER })],
            ["from someone not in the call", () => request(OTHER, valid())],
            ["for another call", () => request(PLAYER, { v: 1, room_id: "!other:example.org", ts: now })],
            ["too old", () => request(PLAYER, { v: 1, room_id: ROOM, ts: now - 3 * 60_000 })],
            ["malformed", () => request(PLAYER, { v: 1, room_id: 5, ts: now })],
        ])("ignores a request that is %s", (_name, make) => {
            const { receive } = setup({ people: { [ME]: ["MINE"], [PLAYER]: ["P1"] } });
            receive(make());
            expect(shown).toHaveLength(0);
        });

        it("ignores requests from ignored people", () => {
            const { receive, client } = setup();
            vi.spyOn(client, "getIgnoredUsers").mockReturnValue([PLAYER]);
            receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(0);
        });

        it("ignores requests while nothing they may see is running, while sharing, or on the web", () => {
            game = undefined;
            const first = setup();
            first.receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(0);

            game = { name: "Factorio", pid: 1 };
            first.fake.screenShare.sharing = true;
            first.receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(0);

            const web = setup({ desktop: false });
            web.receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(0);
        });

        it("shows one request per person a minute", () => {
            const { receive } = setup();
            receive(request(PLAYER, valid()));
            receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(1);
            now += STREAM_REQUEST_COOLDOWN_MS;
            vi.advanceTimersByTime(STREAM_REQUEST_COOLDOWN_MS);
            receive(request(PLAYER, valid()));
            expect(shown).toHaveLength(2);
        });

        it("closes the request when the asker leaves, the call ends or a share starts", async () => {
            const { receive, fake, callStore } = setup({
                people: { [ME]: ["MINE"], [PLAYER]: ["P1"], [OTHER]: ["O1"] },
            });
            receive(request(PLAYER, valid()));
            receive(request(OTHER, valid()));
            fake.setPeople({ [ME]: ["MINE"], [OTHER]: ["O1"] });
            expect(hidden).toEqual([shown[0].key]);

            fake.screenShare.sharing = true;
            fake.emitter.emit(CallEvent.ScreenShare);
            expect(hidden).toEqual([shown[0].key, shown[1].key]);

            fake.screenShare.sharing = false;
            now += STREAM_REQUEST_COOLDOWN_MS;
            vi.advanceTimersByTime(STREAM_REQUEST_COOLDOWN_MS);
            receive(request(OTHER, valid()));
            callStore.set([]);
            expect(hidden).toHaveLength(3);
        });

        it("does not stream when the game closed while the request was open", async () => {
            const { receive, fake } = setup();
            receive(request(PLAYER, valid()));
            game = undefined;
            shown[0].accept();
            await vi.runAllTimersAsync();
            expect(fake.call.toggleScreenShare).not.toHaveBeenCalled();
        });

        it("stops listening and closes requests when stopped", () => {
            const { receive, requests } = setup();
            receive(request(PLAYER, valid()));
            requests.stop();
            expect(hidden).toEqual([shown[0].key]);
            receive(request(PLAYER, { v: 1, room_id: ROOM, ts: now }));
            expect(shown).toHaveLength(1);
            expect(requests.askState(PLAYER)).toBeUndefined();
        });
    });
});
