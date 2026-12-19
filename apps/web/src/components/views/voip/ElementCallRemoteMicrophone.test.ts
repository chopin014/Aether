import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// These run the installed fork's own code, so a lost or reworded patch fails here rather than in a call.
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

/** The smallest stand-in for RxJS's Observable the code needs: subscribe runs the producer. */
class Observable<T> {
    public constructor(private readonly produce: (observer: { next: (value: T) => void }) => () => void) {}
    public subscribe(next: (value: T) => void): { unsubscribe: () => void } {
        return { unsubscribe: this.produce({ next }) };
    }
}

const ParticipantEvent = {
    TrackMuted: "trackMuted",
    TrackUnmuted: "trackUnmuted",
    TrackPublished: "trackPublished",
    TrackUnpublished: "trackUnpublished",
    TrackSubscriptionStatusChanged: "trackSubscriptionStatusChanged",
};

interface Microphone {
    aetherMicrophonePublishGraceMs: number;
    aetherParticipantArrivedAt: WeakMap<object, number>;
    aetherTakeMuteAnnouncement: (identity: string, payload: Uint8Array) => void;
    aetherObserveRemoteMicrophone: (participant: object) => Observable<boolean>;
}

function loadMicrophone(): Microphone {
    return new Function(
        "C",
        "J",
        "Z",
        "aetherVoiceStateType",
        `${slice("const aetherMicrophonePublishGraceMs", "// Aether: what the host asked of the call's audio")}
        return { aetherMicrophonePublishGraceMs, aetherParticipantArrivedAt, aetherTakeMuteAnnouncement,
            aetherObserveRemoteMicrophone };`,
    )(Observable, ParticipantEvent, { Source: { Microphone: "microphone" } }, "io.aether.voice_state");
}

/** A remote LiveKit participant whose microphone publication the test controls. */
class Participant extends EventEmitter {
    public microphone?: { isMuted: boolean };
    public joinedAt?: Date;
    public constructor(public readonly identity = "@alice:x:ALICE") {
        super();
    }
    public getTrackPublication(source: string): { isMuted: boolean } | undefined {
        return source === "microphone" ? this.microphone : undefined;
    }
    public publish(isMuted = false): void {
        this.microphone = { isMuted };
        this.emit(ParticipantEvent.TrackPublished);
    }
    public unpublish(): void {
        this.microphone = undefined;
        this.emit(ParticipantEvent.TrackUnpublished);
    }
}

describe("Element Call's remote microphones", () => {
    let mic: Microphone;
    beforeEach(() => {
        vi.useFakeTimers();
        mic = loadMicrophone();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** Watches a participant's microphone, returning everything it showed, true being on. */
    const watch = (participant: Participant): boolean[] => {
        const shown: boolean[] = [];
        mic.aetherObserveRemoteMicrophone(participant).subscribe((enabled) => shown.push(enabled));
        return shown;
    };
    const arrive = (participant: Participant): void => {
        mic.aetherParticipantArrivedAt.set(participant, Date.now());
    };
    const announce = (identity: string, muted: boolean): void =>
        mic.aetherTakeMuteAnnouncement(
            identity,
            new TextEncoder().encode(JSON.stringify({ type: "io.aether.voice_state", muted })),
        );

    it("never shows someone muted who joins unmuted, while their microphone is on its way", () => {
        const alice = new Participant();
        arrive(alice);
        const shown = watch(alice);
        vi.advanceTimersByTime(300);
        alice.publish();
        vi.advanceTimersByTime(mic.aetherMicrophonePublishGraceMs * 2);
        expect(shown).toEqual([true]);
    });

    it("never shows someone muted while they leave, as their microphone is unpublished first", () => {
        const alice = new Participant();
        alice.publish();
        const shown = watch(alice);
        alice.unpublish();
        vi.advanceTimersByTime(mic.aetherMicrophonePublishGraceMs * 2);
        expect(shown).toEqual([true]);
    });

    it("shows the mute of a published microphone as it changes", () => {
        const alice = new Participant();
        alice.publish(true);
        const shown = watch(alice);
        alice.microphone!.isMuted = false;
        alice.emit(ParticipantEvent.TrackUnmuted);
        alice.microphone!.isMuted = true;
        alice.emit(ParticipantEvent.TrackMuted);
        // Leaving muted keeps showing muted.
        alice.unpublish();
        expect(shown).toEqual([false, true, false]);
    });

    it("shows someone who joins muted as muted at once once their device says so", () => {
        const alice = new Participant();
        // The announcement can come before the media room tells us about her.
        announce(alice.identity, true);
        arrive(alice);
        expect(watch(alice)).toEqual([false]);
    });

    it("shows someone who joins muted as muted when the announcement comes after them", () => {
        const alice = new Participant();
        arrive(alice);
        const shown = watch(alice);
        announce(alice.identity, true);
        announce("@bob:x:BOB", false);
        alice.publish();
        expect(shown).toEqual([true, false, true]);
    });

    it("shows a client that publishes no microphone and says nothing as muted once it had time to publish one", () => {
        const alice = new Participant();
        arrive(alice);
        const shown = watch(alice);
        vi.advanceTimersByTime(mic.aetherMicrophonePublishGraceMs - 1);
        expect(shown).toEqual([true]);
        vi.advanceTimersByTime(2);
        expect(shown).toEqual([true, false]);
    });

    it("shows someone already in the call without a microphone as muted from the start", () => {
        const alice = new Participant();
        alice.joinedAt = new Date(Date.now() - 60_000);
        expect(watch(alice)).toEqual([false]);
    });

    it("counts someone who joined the media room just before us from when the media server says they joined", () => {
        const alice = new Participant();
        alice.joinedAt = new Date(Date.now() - 500);
        const shown = watch(alice);
        vi.advanceTimersByTime(mic.aetherMicrophonePublishGraceMs - 600);
        expect(shown).toEqual([true]);
        vi.advanceTimersByTime(200);
        expect(shown).toEqual([true, false]);
    });

    it("does not take a mute announced before an earlier time in the call for a later arrival", () => {
        const alice = new Participant();
        announce(alice.identity, true);
        vi.advanceTimersByTime(60_000);
        arrive(alice);
        expect(watch(alice)).toEqual([true]);
    });

    it("ignores announcements that say nothing about the microphone", () => {
        const alice = new Participant();
        arrive(alice);
        mic.aetherTakeMuteAnnouncement(
            alice.identity,
            new TextEncoder().encode(JSON.stringify({ type: "io.aether.voice_state", deafened: true })),
        );
        mic.aetherTakeMuteAnnouncement(alice.identity, new TextEncoder().encode("not json"));
        expect(watch(alice)).toEqual([true]);
    });

    it("lets go of the participant when no longer watched", () => {
        const alice = new Participant();
        arrive(alice);
        const subscription = mic.aetherObserveRemoteMicrophone(alice).subscribe(() => {});
        subscription.unsubscribe();
        expect(alice.eventNames()).toEqual([]);
    });
});

describe("Element Call's remote user media", () => {
    it("takes its microphone state from aetherObserveRemoteMicrophone, and shows no participant as not muted", () => {
        const remoteMedia = slice("function x3(e, { pretendToBeDisconnected$: t, ...n }) {", "//#endregion");
        expect(remoteMedia).toContain(
            "audioEnabled$: e.behavior(n.participant$.pipe(wA((participant) => participant ? aetherObserveRemoteMicrophone(participant) : Ck(!0)))),",
        );
    });

    it("announces a muted microphone, but not one off only because no device is listed yet", () => {
        const announcement = slice("// Aether: a device whose microphone is muted says so", "if (p.deafen$) {");
        expect(announcement).toContain("if (!participant?.publishData || !canControl || enabled) return;");
        expect(announcement).toContain("muted: !0");
    });
});
