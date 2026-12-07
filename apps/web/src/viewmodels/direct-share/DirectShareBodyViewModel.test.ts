/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

// The fakes need real event subscription and cleanup.
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient, MatrixEvent } from "matrix-js-sdk/src/matrix";

import { cardState, DirectShareBodyViewModel } from "./DirectShareBodyViewModel";
import { DirectShareEvent, type DirectShareManager, type DirectShareView } from "../../direct-share/DirectShareManager";
import { askDirectShareConsent, explainDirectShare } from "../../components/views/direct-share/DirectShareDialog";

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

const client = {
    getRoom: () => ({ getMember: (userId: string) => ({ name: userId === "@alice:x" ? "Alice" : "Bob" }) }),
    getUser: () => null,
} as unknown as MatrixClient;

const names = (userId: string): string => userId.slice(1, 2).toUpperCase();

describe("cardState", () => {
    it("says what each transfer state means on the card", () => {
        expect(cardState({ state: "sharing", peers: 2, rate: 5 }, names)).toEqual({
            kind: "sharing",
            downloading: 2,
            rate: 5,
        });
        expect(cardState({ state: "idle" }, names)).toEqual({ kind: "ready" });
        expect(cardState({ state: "connecting", to: ["@bob:x"] }, names)).toEqual({ kind: "connecting", to: ["B"] });
        expect(
            cardState(
                { state: "downloading", done: 1, rate: 2, eta: 3, sources: ["@alice:x"], localNetwork: true },
                names,
            ),
        ).toEqual({ kind: "downloading", done: 1, rate: 2, eta: 3, sources: ["A"], localNetwork: true });
        expect(cardState({ state: "paused", done: 7 }, names)).toEqual({ kind: "paused", done: 7 });
        expect(cardState({ state: "complete", peers: 1, rate: 0 }, names)).toEqual({ kind: "complete", uploading: 1 });
        expect(cardState({ state: "failed", reason: "no_space", needed: 9 }, names)).toEqual({
            kind: "no_space",
            needed: 9,
            free: null,
        });
        expect(cardState({ state: "failed", reason: "changed" }, names)).toEqual({ kind: "changed" });
        expect(cardState({ state: "waiting" }, names)).toEqual({ kind: "waiting" });
    });
});

describe("DirectShareBodyViewModel", () => {
    let manager: EventEmitter;
    let actions: Record<string, ReturnType<typeof vi.fn>>;
    let view: DirectShareView;
    let vm: DirectShareBodyViewModel | undefined;

    beforeEach(() => {
        view = { status: { state: "idle" }, mine: false, helping: false, peopleWithIt: 2 };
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
            peopleWithIt: 2,
            helping: false,
            state: { kind: "ready" },
        });
    });

    it("tells the web app to open the desktop app", () => {
        expect(create(false).getSnapshot().state).toEqual({ kind: "unsupported" });
        expect(actions.viewOf).not.toHaveBeenCalled();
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
        vm = undefined;
    });
});
