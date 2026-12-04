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

import ToastStore from "../stores/ToastStore";
import { DirectShareEvent, type DirectShareManager } from "../direct-share/DirectShareManager";
import { type DirectShareInfo } from "../direct-share/content";
import { askDirectShareConsent } from "../components/views/direct-share/DirectShareDialog";
import { watchDirectShareCalls } from "./DirectShareCallToast";

vi.mock("../components/views/direct-share/DirectShareDialog", () => ({ askDirectShareConsent: vi.fn() }));

const info: DirectShareInfo = {
    v: 1,
    id: "modpack",
    name: "Modpack",
    kind: "folder",
    size: 2 * 1024 ** 3,
    files: 300,
    manifest: "A".repeat(43),
    device_id: "ALICEDEVICE",
};

describe("DirectShareCallToast", () => {
    const client = {
        getRoom: () => ({ getMember: () => ({ name: "Alice" }) }),
    } as unknown as MatrixClient;
    const event = new MatrixEvent({ type: "m.room.message", sender: "@alice:x", room_id: "!call:x", event_id: "$e" });
    let manager: EventEmitter & { download: ReturnType<typeof vi.fn> };
    let stop: () => void;

    beforeEach(() => {
        manager = Object.assign(new EventEmitter(), { download: vi.fn(async () => {}) });
        stop = watchDirectShareCalls(client, manager as unknown as DirectShareManager);
        vi.spyOn(ToastStore.sharedInstance(), "addOrReplaceToast");
        vi.spyOn(ToastStore.sharedInstance(), "dismissToast");
    });

    afterEach(() => {
        stop();
        vi.restoreAllMocks();
    });

    function shown(): any {
        manager.emit(DirectShareEvent.CallShare, event, info);
        return vi.mocked(ToastStore.sharedInstance().addOrReplaceToast).mock.calls[0][0];
    }

    it("says who shared what in the call", () => {
        const toast = shown();
        expect(toast.key).toBe("direct_share_modpack");
        expect(toast.title).toBe("Alice shared files in the call");
        expect(toast.props).toEqual(
            expect.objectContaining({ description: "Modpack", detail: "Folder · 2 GB", primaryLabel: "Download" }),
        );
    });

    it("downloads in one click once the person agrees to connect directly", async () => {
        vi.mocked(askDirectShareConsent).mockResolvedValue(true);
        shown().props.onPrimaryClick();

        await vi.waitFor(() => expect(manager.download).toHaveBeenCalledWith(event));
        expect(askDirectShareConsent).toHaveBeenCalledWith({ mode: "download", sharerName: "Alice" });
        expect(ToastStore.sharedInstance().dismissToast).toHaveBeenCalledWith("direct_share_modpack");
    });

    it("does not download when the person says no", async () => {
        vi.mocked(askDirectShareConsent).mockResolvedValue(false);
        shown().props.onPrimaryClick();

        await vi.waitFor(() => expect(askDirectShareConsent).toHaveBeenCalled());
        expect(manager.download).not.toHaveBeenCalled();
    });

    it("can be dismissed, and stops once no longer watched", () => {
        shown().props.onSecondaryClick();
        expect(ToastStore.sharedInstance().dismissToast).toHaveBeenCalledWith("direct_share_modpack");

        stop();
        expect(manager.listenerCount(DirectShareEvent.CallShare)).toBe(0);
    });
});
