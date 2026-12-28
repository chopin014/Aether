import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";

import { FilesTogetherViewModel } from "./FilesTogetherViewModel";
import type BasePlatform from "../../BasePlatform";
import PlatformPeg from "../../PlatformPeg";
import { FileDownloader } from "../../utils/FileDownloader";

/** What fetching each file gives, by its address. */
const sources = vi.hoisted(() => new Map<string, () => Promise<Blob>>());
vi.mock("../../utils/MediaEventHelper", () => ({
    MediaEventHelper: class {
        public readonly sourceBlob: { value: Promise<Blob> };
        public constructor(event: MatrixEvent) {
            this.sourceBlob = { value: sources.get(event.getContent().url)!() };
        }
    },
}));

const blob = new Blob(["x"]);

function file(name: string, size?: unknown): MatrixEvent {
    sources.set(name, () => Promise.resolve(blob));
    return new MatrixEvent({
        type: "m.room.message",
        event_id: `$${name}`,
        room_id: "!room:x",
        content: { msgtype: "m.file", body: name, url: name, info: { size } },
    });
}

describe("FilesTogetherViewModel", () => {
    let save: MockInstance<FileDownloader["download"]>;
    const prepareDownloads = vi.fn();
    const announce = vi.fn();

    beforeEach(() => {
        save = vi.spyOn(FileDownloader.prototype, "download").mockResolvedValue(undefined);
        prepareDownloads.mockResolvedValue(announce);
        vi.spyOn(PlatformPeg, "get").mockReturnValue({ prepareDownloads } as unknown as BasePlatform);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        prepareDownloads.mockReset();
        announce.mockReset();
        sources.clear();
    });

    it("adds up the files, and leaves out a size that is not known", () => {
        const vm = new FilesTogetherViewModel({ events: [file("a", 10), file("b", 5)] });
        expect(vm.getSnapshot()).toEqual({ count: 2, size: 15 });
        vm.setEvents([file("a", 10), file("b", 5), file("c", "big")]);
        expect(vm.getSnapshot()).toEqual({ count: 3, size: undefined, failed: undefined });
    });

    it("asks once where the files go, then saves them one by one", async () => {
        const vm = new FilesTogetherViewModel({ events: [file("a"), file("b")] });
        const second = Promise.withResolvers<Blob>();
        sources.set("b", () => second.promise);
        vm.downloadAll();
        vm.downloadAll();
        await vi.waitFor(() => expect(vm.getSnapshot().downloading).toBe(2));
        expect(prepareDownloads).toHaveBeenCalledOnce();
        expect(announce.mock.calls).toEqual([["a"]]);
        expect(save).toHaveBeenCalledExactlyOnceWith({ blob, name: "a" });
        second.resolve(blob);
        await vi.waitFor(() => expect(vm.getSnapshot().downloading).toBeUndefined());
        expect(save).toHaveBeenLastCalledWith({ blob, name: "b" });
        expect(vm.getSnapshot().failed).toBeUndefined();
    });

    it("does nothing when the user changes their mind", async () => {
        prepareDownloads.mockResolvedValue(undefined);
        const vm = new FilesTogetherViewModel({ events: [file("a"), file("b")] });
        vm.downloadAll();
        await vi.waitFor(() => expect(prepareDownloads).toHaveBeenCalled());
        // It can be asked for again.
        await vi.waitFor(() => {
            vm.downloadAll();
            expect(prepareDownloads).toHaveBeenCalledTimes(2);
        });
        expect(save).not.toHaveBeenCalled();
    });

    it("carries on after a file that does not come, and tries only that one again", async () => {
        const vm = new FilesTogetherViewModel({ events: [file("a"), file("b"), file("c")] });
        sources.set("b", () => Promise.reject(new Error("offline")));
        vm.downloadAll();
        await vi.waitFor(() => expect(vm.getSnapshot().failed).toBe(1));
        expect(save).toHaveBeenCalledTimes(2);
        // The desktop host must not wait for a file that will not come.
        expect(announce.mock.calls).toEqual([["a"], ["c"]]);

        sources.set("b", () => Promise.resolve(blob));
        vm.downloadAll();
        await vi.waitFor(() => expect(vm.getSnapshot().failed).toBeUndefined());
        expect(save).toHaveBeenLastCalledWith({ blob, name: "b" });
        expect(announce.mock.calls).toEqual([["a"], ["c"], ["b"]]);
    });

    it("finishes the files after the line has left the screen", async () => {
        const vm = new FilesTogetherViewModel({ events: [file("a"), file("b")] });
        vm.downloadAll();
        vm.dispose();
        await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    });
});
