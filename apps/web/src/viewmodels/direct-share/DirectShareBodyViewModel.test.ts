// @vitest-environment happy-dom

// The fakes need real event subscription and cleanup.
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient, MatrixEvent, User, UserEvent } from "matrix-js-sdk/src/matrix";
import { type DirectSharePerson } from "@element-hq/web-shared-components";

import { cardState, DirectShareBodyViewModel } from "./DirectShareBodyViewModel";
import { DirectShareEvent, type DirectShareManager, type DirectShareView } from "../../direct-share/DirectShareManager";
import { AetherPresenceService } from "../../presence/AetherPresenceService";
import { askDirectShareConsent, explainDirectShare } from "../../components/views/direct-share/DirectShareDialog";

const presence = vi.hoisted(() => ({ current: "online", source: "server" }));
vi.mock("../../presence/useMergedPresence", () => ({
    getMergedPresence: () => ({ state: presence.current, source: presence.source }),
}));
vi.mock("../../presence/AetherPresenceService", () => ({
    AetherPresenceService: { instance: { activity: undefined, store: undefined } },
}));

vi.mock("../../components/views/direct-share/DirectShareDialog", () => ({
    askDirectShareConsent: vi.fn(),
    explainDirectShare: vi.fn(),
}));

const info = {
    v: 1,
    id: "share",
    name: "Modpack",
    kind: "folder",
    size: 1000,
    files: 3,
    manifest: "A".repeat(43),
    device_id: "ALICEDEVICE",
};

function makeEvent(
    content: Record<string, unknown> = {
        "msgtype": "io.aether.direct_share",
        "body": "",
        "io.aether.direct_share": info,
    },
): MatrixEvent {
    return new MatrixEvent({
        type: "m.room.message",
        sender: "@alice:x",
        event_id: "$share",
        room_id: "!room:x",
        content,
    });
}

const client = Object.assign(new EventEmitter(), {
    getRoom: () => ({
        getMember: (userId: string) => ({
            name: userId === "@alice:x" ? "Alice" : "Bob",
            getMxcAvatarUrl: () => undefined,
        }),
    }),
    getUser: () => null,
}) as unknown as MatrixClient & EventEmitter;

const person = (id: string): DirectSharePerson => ({
    id,
    name: id.slice(1, 2).toUpperCase(),
    colour: "red",
    presence: "online",
});

describe("cardState", () => {
    it("says what each transfer state means on the card", () => {
        expect(cardState({ state: "sharing", to: [{ userId: "@bob:x", progress: 0.5 }], rate: 5 }, person)).toEqual({
            kind: "sharing",
            to: [{ person: person("@bob:x"), progress: 0.5 }],
            rate: 5,
        });
        expect(cardState({ state: "idle" }, person)).toEqual({ kind: "ready" });
        expect(cardState({ state: "connecting", to: ["@bob:x"] }, person)).toEqual({ kind: "connecting", to: ["B"] });
        expect(
            cardState(
                { state: "downloading", done: 1, rate: 2, eta: 3, from: [{ userId: "@alice:x", bytes: 1 }] },
                person,
            ),
        ).toEqual({ kind: "downloading", done: 1, rate: 2, eta: 3, from: [{ id: "@alice:x", bytes: 1 }] });
        expect(cardState({ state: "paused", done: 7 }, person)).toEqual({ kind: "paused", done: 7 });
        expect(cardState({ state: "complete", peers: 1, rate: 0 }, person)).toEqual({ kind: "complete", uploading: 1 });
        expect(cardState({ state: "failed", reason: "no_space", needed: 9 }, person)).toEqual({
            kind: "no_space",
            needed: 9,
            free: null,
        });
        expect(cardState({ state: "failed", reason: "changed" }, person)).toEqual({ kind: "changed" });
        expect(cardState({ state: "waiting" }, person)).toEqual({ kind: "waiting" });
    });
});

describe("DirectShareBodyViewModel", () => {
    let manager: EventEmitter;
    let actions: Record<string, ReturnType<typeof vi.fn>>;
    let view: DirectShareView;
    let vm: DirectShareBodyViewModel | undefined;

    beforeEach(() => {
        view = { status: { state: "idle" }, mine: false, people: ["@alice:x", "@bob:x"] };
        presence.current = "online";
        actions = {
            viewOf: vi.fn(() => view),
            download: vi.fn(async () => {}),
            pause: vi.fn(),
            resume: vi.fn(),
            cancel: vi.fn(),
            retry: vi.fn(),
            open: vi.fn(async () => {}),
            showInFolder: vi.fn(async () => {}),
            stopSharing: vi.fn(),
            lookUpPeople: vi.fn(async () => {}),
        };
        manager = Object.assign(new EventEmitter(), { ready: Promise.resolve() }, actions);
    });

    afterEach(() => {
        vm?.dispose();
        vi.resetAllMocks();
    });

    function create(supported = true, event = makeEvent()): DirectShareBodyViewModel {
        vm = new DirectShareBodyViewModel({
            client,
            mxEvent: event,
            manager: manager as unknown as DirectShareManager,
            supported,
        });
        return vm;
    }

    it("shows the share and who shared it", () => {
        expect(create().getSnapshot()).toEqual({
            name: "Modpack",
            kind: "folder",
            size: 1000,
            fileCount: 3,
            mine: false,
            sharerName: "Alice",
            mimetype: undefined,
            people: [
                expect.objectContaining({ id: "@alice:x", name: "Alice", presence: "online" }),
                expect.objectContaining({ id: "@bob:x", name: "Bob", presence: "online" }),
            ],
            state: { kind: "ready" },
        });
    });

    it("tells the web app to open the desktop app", () => {
        expect(create(false).getSnapshot().state).toEqual({ kind: "unsupported" });
        expect(actions.viewOf).not.toHaveBeenCalled();
        expect(actions.lookUpPeople).not.toHaveBeenCalled();
    });

    it("asks who has the files, once the message is really there", () => {
        create();
        expect(actions.lookUpPeople).toHaveBeenCalledWith(
            expect.objectContaining({ id: "share" }),
            "!room:x",
            "$share",
        );
        vm!.dispose();
        actions.lookUpPeople.mockClear();
        const sending = makeEvent();
        sending.event.event_id = "~!room:x:m1";
        create(true, sending);
        expect(actions.lookUpPeople).not.toHaveBeenCalled();
    });

    it("follows whether the people who have it are around", () => {
        create();
        presence.current = "offline";
        /** Someone's first status, offline, which the SDK does not count as a change. */
        const receiveFrom = (userId: string): void => {
            const user = new User(userId);
            for (const event of [UserEvent.Presence, UserEvent.LastPresenceTs]) {
                user.on(event, (...args: unknown[]) => void client.emit(event, ...args));
            }
            user.setPresenceEvent(
                new MatrixEvent({ type: "m.presence", sender: userId, content: { presence: "offline" } }),
            );
        };
        receiveFrom("@carol:x");
        expect(vm!.getSnapshot().people[0].presence).toBe("online");
        receiveFrom("@alice:x");
        expect(vm!.getSnapshot().people[0].presence).toBe("offline");
    });

    it("stops calling someone online for something they did long ago", () => {
        vi.useFakeTimers();
        const seenAt = Date.now() - 29 * 60_000;
        const activity = Object.assign(new EventEmitter(), { getLastActive: () => seenAt });
        Object.assign(AetherPresenceService.instance, { activity });
        presence.source = "activity";
        try {
            create();
            expect(vm!.getSnapshot().people[0].presence).toBe("online");
            presence.current = "offline";
            vi.advanceTimersByTime(59_000);
            expect(vm!.getSnapshot().people[0].presence).toBe("online");
            vi.advanceTimersByTime(2_000);
            expect(vm!.getSnapshot().people[0].presence).toBe("unknown");
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            presence.source = "server";
            Object.assign(AetherPresenceService.instance, { activity: undefined });
            vi.useRealTimers();
        }
    });

    it("shows an error for a share message it cannot read", () => {
        expect(create(true, makeEvent({ msgtype: "io.aether.direct_share", body: "x" })).getSnapshot().state).toEqual({
            kind: "error",
        });
    });

    it("follows the transfer as it changes", () => {
        create();
        view = { ...view, status: { state: "paused", done: 10 } };
        manager.emit(DirectShareEvent.Update, "another share");
        expect(vm!.getSnapshot().state).toEqual({ kind: "ready" });
        manager.emit(DirectShareEvent.Update, "share");
        expect(vm!.getSnapshot().state).toEqual({ kind: "paused", done: 10 });
    });

    it("downloads once the person agrees to connect directly", async () => {
        vi.mocked(askDirectShareConsent).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        create();

        vm!.download();
        await vi.waitFor(() => expect(askDirectShareConsent).toHaveBeenCalledTimes(1));
        expect(actions.download).not.toHaveBeenCalled();

        vm!.download();
        await vi.waitFor(() => expect(actions.download).toHaveBeenCalled());
        expect(askDirectShareConsent).toHaveBeenCalledWith({ mode: "download", sharerName: "Alice" });
    });

    it("shows a video as its hint, then plays it, and falls back to a card if it cannot", () => {
        const preview = {
            image: "UklGRh4AAABXRUJQVlA4TBEAAAAvDwACAAdQlCIXpf+BiOh/AAA=",
            width: 1920,
            height: 1080,
            duration: 72.5,
        };
        const event = makeEvent({
            "msgtype": "io.aether.direct_share",
            "body": "",
            "io.aether.direct_share": { ...info, name: "clip.mp4", kind: "file", files: 1, preview },
        });
        const video = {
            width: 1920,
            height: 1080,
            duration: 72.5,
            poster: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvDwACAAdQlCIXpf+BiOh/AAA=",
        };
        create(false, event);
        expect(vm!.getSnapshot().video).toEqual(video);
        vm!.dispose();

        create(true, event);
        expect(vm!.getSnapshot().video).toEqual(video);
        view = { ...view, status: { state: "complete", peers: 0, rate: 0 }, mediaUrl: "aether-media://x/1" };
        manager.emit(DirectShareEvent.Update, "share");
        expect(vm!.getSnapshot().video).toEqual({ ...video, src: "aether-media://x/1" });

        vm!.videoFailed();
        expect(vm!.getSnapshot().video).toBeUndefined();
        manager.emit(DirectShareEvent.Update, "share");
        expect(vm!.getSnapshot().video).toBeUndefined();
        vm!.dispose();

        // An older desktop app has no way to play it.
        view = { ...view, mediaUrl: undefined };
        expect(create(true, event).getSnapshot().video).toBeUndefined();
    });

    it("passes the card's buttons on to the manager", () => {
        create();
        vm!.pause();
        vm!.resume();
        vm!.cancel();
        vm!.retry();
        vm!.open();
        vm!.showInFolder();
        vm!.stopSharing();
        vm!.explain();
        for (const action of ["pause", "resume", "cancel", "retry", "open", "showInFolder", "stopSharing"]) {
            expect(actions[action]).toHaveBeenCalledWith("share");
        }
        expect(explainDirectShare).toHaveBeenCalled();
    });

    it("stops following the transfer once gone", () => {
        create();
        vm!.dispose();
        expect(manager.listenerCount(DirectShareEvent.Update)).toBe(0);
        expect(client.listenerCount(UserEvent.LastPresenceTs)).toBe(0);
        vm = undefined;
    });
});
