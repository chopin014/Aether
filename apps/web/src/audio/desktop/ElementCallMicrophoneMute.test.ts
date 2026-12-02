/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// These run the installed fork's own code, so a lost or reworded patch fails here rather than in a call.
const require = createRequire(import.meta.url);
const bundle = readFileSync(
    path.join(path.dirname(require.resolve("@element-hq/element-call-component")), "element-call.js"),
    "utf8",
);

/** The bundle's text from `start` up to, but not including, `end`. */
function slice(start: string, end: string): string {
    const from = bundle.indexOf(start);
    const to = bundle.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error(`Could not find ${start} in the Element Call bundle`);
    return bundle.slice(from, to);
}

/** LiveKit's async helper (tslib's __awaiter), run on a generator. */
function awaiter(thisArg: unknown, _args: unknown, _promise: unknown, generator: () => Generator): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const iterator = generator.call(thisArg);
        const step = (method: "next" | "throw", value?: unknown): void => {
            let result: IteratorResult<unknown>;
            try {
                result = iterator[method](value);
            } catch (error) {
                reject(error);
                return;
            }
            if (result.done) resolve(result.value);
            else
                Promise.resolve(result.value).then(
                    (next) => step("next", next),
                    (error) => step("throw", error),
                );
        };
        step("next");
    });
}

const Z = {
    Kind: { Audio: "audio", Video: "video" },
    Source: {
        Microphone: "microphone",
        Camera: "camera",
        ScreenShare: "screen_share",
        ScreenShareAudio: "screen_share_audio",
    },
};

const retryHelper = slice("function aetherRetryEndedMicrophone(track) {", "\nfunction Hg(e) {");

/** A fake device list that the test can announce changes on. */
function fakeDevices(): EventTarget {
    return new EventTarget();
}

describe("Element Call microphone the system mutes", () => {
    // LiveKit pauses a track whose capture the system mutes for five seconds, which tells everyone it is muted.
    const handler = slice("this.debouncedTrackMuteHandler = A_(", ", 5e3), this.handleTrackUnmuteEvent");
    const createHandler = runInNewContext(
        `(function () { return ${handler.replace("this.debouncedTrackMuteHandler = A_(", "")}; })`,
        { K: awaiter, Z },
    ) as (this: unknown) => () => Promise<void>;

    it("keeps sending a microphone the system mutes, so nobody else sees it muted", async () => {
        const track = { kind: "audio", source: "microphone", pauseUpstream: vi.fn() };
        await createHandler.call(track)();
        expect(track.pauseUpstream).not.toHaveBeenCalled();
    });

    it("still pauses other tracks the system mutes", async () => {
        for (const [kind, source] of [
            ["video", "camera"],
            ["audio", "screen_share_audio"],
        ]) {
            const track = { kind, source, pauseUpstream: vi.fn() };
            await createHandler.call(track)();
            expect(track.pauseUpstream).toHaveBeenCalledOnce();
        }
    });
});

describe("Element Call microphone that is disconnected", () => {
    const handler = slice("this.handleTrackEnded = (e) => K(", ", this.audioTrackPublications = ");

    function participant(devices: EventTarget): {
        handleTrackEnded: (track: unknown) => Promise<void>;
        log: { warn: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> };
        unpublishTrack: ReturnType<typeof vi.fn>;
    } {
        const self = { log: { warn: vi.fn(), debug: vi.fn() }, unpublishTrack: vi.fn() };
        type Track = { isLocal?: boolean; kind: string };
        const isLocal = (track: Track): boolean => !!track?.isLocal;
        const context = {
            K: awaiter,
            Z,
            Th: () => ({}),
            lg: () => false,
            Vg: (track: Track) => isLocal(track) && track.kind === "audio",
            Bg: (track: Track) => isLocal(track) && track.kind === "video",
            navigator: { mediaDevices: devices },
        };
        const create = runInNewContext(
            `${retryHelper}; (function () { ${handler.replace("this.handleTrackEnded = ", "return ")}; })`,
            context,
        ) as (this: unknown) => (track: unknown) => Promise<void>;
        return Object.assign(self, { handleTrackEnded: create.call(self) });
    }

    /** A published LiveKit track whose capture has ended; `restartTrack` fails until `available` is set. */
    function endedTrack(kind: "audio" | "video", source: string) {
        const track = {
            kind,
            source,
            isLocal: true,
            isUserProvided: false,
            isMuted: false,
            sender: {},
            available: false,
            log: { debug: vi.fn() },
            _mediaStreamTrack: { readyState: "ended" },
            mute: vi.fn(async () => {
                track.isMuted = true;
            }),
            restartTrack: vi.fn(async () => {
                if (!track.available) throw new Error("NotFoundError");
                track._mediaStreamTrack = { readyState: "live" };
            }),
        };
        return track;
    }

    it("leaves a microphone with no device to move to unmuted, and picks one up once it is connected", async () => {
        const devices = fakeDevices();
        const { handleTrackEnded } = participant(devices);
        const track = endedTrack("audio", "microphone");
        await handleTrackEnded(track);
        expect(track.restartTrack).toHaveBeenCalledWith({ deviceId: "default" });
        expect(track.mute).not.toHaveBeenCalled();

        // An unrelated device change while there is still no microphone.
        devices.dispatchEvent(new Event("devicechange"));
        await vi.waitFor(() => expect(track.restartTrack).toHaveBeenCalledTimes(2));

        track.available = true;
        devices.dispatchEvent(new Event("devicechange"));
        await vi.waitFor(() => expect(track._mediaStreamTrack.readyState).toBe("live"));
        expect(track.restartTrack).toHaveBeenCalledTimes(3);

        // It stops trying once the microphone captures again.
        devices.dispatchEvent(new Event("devicechange"));
        await Promise.resolve();
        expect(track.restartTrack).toHaveBeenCalledTimes(3);
        expect(track.mute).not.toHaveBeenCalled();
    });

    it.each([
        ["the user muted it, as unmuting reacquires it", { isMuted: true }],
        ["it left the call", { sender: undefined }],
    ])("stops trying once %s", async (_reason, change) => {
        const devices = fakeDevices();
        const { handleTrackEnded } = participant(devices);
        const track = endedTrack("audio", "microphone");
        await handleTrackEnded(track);
        Object.assign(track, change, { available: true });
        devices.dispatchEvent(new Event("devicechange"));
        devices.dispatchEvent(new Event("devicechange"));
        await Promise.resolve();
        expect(track.restartTrack).toHaveBeenCalledOnce();
    });

    it("tries once at a time, however many times devices change", async () => {
        const devices = fakeDevices();
        const { handleTrackEnded } = participant(devices);
        const track = endedTrack("audio", "microphone");
        await handleTrackEnded(track);
        // A second end before the first retry finished must not add a second listener.
        await handleTrackEnded(track);
        let finish!: () => void;
        track.restartTrack.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    finish = (): void => {
                        track._mediaStreamTrack = { readyState: "live" };
                        resolve();
                    };
                }),
        );
        devices.dispatchEvent(new Event("devicechange"));
        devices.dispatchEvent(new Event("devicechange"));
        expect(track.restartTrack).toHaveBeenCalledTimes(3);
        finish();
        await vi.waitFor(() => expect(track._mediaStreamTrack.readyState).toBe("live"));
    });

    it("tries again when devices change while a try is still under way", async () => {
        const devices = fakeDevices();
        const { handleTrackEnded } = participant(devices);
        const track = endedTrack("audio", "microphone");
        await handleTrackEnded(track);
        let fail!: () => void;
        track.restartTrack.mockImplementationOnce(
            () =>
                new Promise<void>((_resolve, reject) => {
                    fail = (): void => reject(new Error("NotReadableError"));
                }),
        );
        // A headset announces its output first: the try then finds no microphone.
        devices.dispatchEvent(new Event("devicechange"));
        // Its microphone appears while that try is still under way.
        track.available = true;
        devices.dispatchEvent(new Event("devicechange"));
        expect(track.restartTrack).toHaveBeenCalledTimes(2);
        fail();
        await vi.waitFor(() => expect(track._mediaStreamTrack.readyState).toBe("live"));
        expect(track.restartTrack).toHaveBeenCalledTimes(3);
    });

    it("still mutes a camera that cannot be restarted", async () => {
        const { handleTrackEnded } = participant(fakeDevices());
        const track = endedTrack("video", "camera");
        await handleTrackEnded(track);
        expect(track.mute).toHaveBeenCalledOnce();
    });
});

describe("Element Call microphone mute state while devices come and go", () => {
    // Only the part that decides whether the mute button works; the rest of the constructor needs the call's streams.
    const constructor = slice("constructor(e, t, n, r, aetherKeepWhenUnplugged = !1) {", ", this.data$ = ");
    const MuteState = runInNewContext(`(class { ${constructor}; } })`, {
        Rt: class {},
        b7: undefined,
        // combineLatest(...).pipe(map(f)) becomes f itself, called with the latest values.
        Lk: () => ({ pipe: (operator: unknown) => operator }),
        F: (project: unknown) => project,
    }) as new (
        scope: unknown,
        device: unknown,
        enabledByDefault: boolean,
        forceMute: unknown,
        keepWhenUnplugged?: boolean,
    ) => { canControlDevices$: (latest: [Map<string, unknown>, boolean]) => boolean };

    const none = new Map<string, unknown>();
    const one = new Map([["mic", {}]]);

    it("keeps the microphone's state when its only device is unplugged during a call", () => {
        const microphone = new MuteState({}, {}, true, undefined, true);
        expect(microphone.canControlDevices$([one, false])).toBe(true);
        expect(microphone.canControlDevices$([none, false])).toBe(true);
    });

    it("still disables a microphone when there has never been a device", () => {
        const microphone = new MuteState({}, {}, true, undefined, true);
        expect(microphone.canControlDevices$([none, false])).toBe(false);
    });

    it("leaves the camera as Element Call has it", () => {
        const camera = new MuteState({}, {}, true, undefined);
        expect(camera.canControlDevices$([one, false])).toBe(true);
        expect(camera.canControlDevices$([none, false])).toBe(false);
        expect(camera.canControlDevices$([one, true])).toBe(false);
    });

    it("builds the call's microphone state with devices kept", () => {
        expect(bundle).toContain(
            "this.audio = new x7(this.scope, this.mediaDevices.audioInput, this.initialMuteState.audioEnabled, IL(!1), !0)",
        );
    });
});
