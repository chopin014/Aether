import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";

import { FileTileViewModel } from "./FileTileViewModel";
import { FileDownloader } from "../../utils/FileDownloader";
import { type MediaEventHelper } from "../../utils/MediaEventHelper";
import { openDocumentViewer } from "../../utils/documentViewer";

vi.mock("../../utils/documentViewer", () => ({
    documentViewerForEvent: () => ({ openLabel: () => "Open PDF" }),
    openDocumentViewer: vi.fn(),
}));

const blob = new Blob(["pdf"]);

/** What a new attempt at fetching the file gives. */
const again = vi.hoisted(() => ({ source: (): Promise<Blob> => Promise.reject(new Error("still offline")) }));
vi.mock("../../utils/MediaEventHelper", () => ({
    MediaEventHelper: class {
        public readonly sourceBlob = { value: again.source() };
    },
}));

function makeEvent(info?: Record<string, unknown>): MatrixEvent {
    return new MatrixEvent({
        type: "m.room.message",
        event_id: "$file",
        room_id: "!room:x",
        content: { msgtype: "m.file", body: "report.pdf", url: "mxc://x/file", info },
    });
}

describe("FileTileViewModel", () => {
    let save: MockInstance<FileDownloader["download"]>;

    beforeEach(() => {
        save = vi.spyOn(FileDownloader.prototype, "download").mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function create(source: Promise<Blob>, mxEvent = makeEvent({ mimetype: "application/pdf", size: 2048 })) {
        const mediaEventHelper = {
            fileName: "report.pdf",
            sourceBlob: { value: source },
        } as unknown as MediaEventHelper;
        return new FileTileViewModel({ mxEvent, mediaEventHelper, documentPreviewsEnabled: false });
    }

    it("shows the file, whatever its message says about it", () => {
        expect(create(Promise.resolve(blob)).getSnapshot()).toEqual({
            name: "report.pdf",
            mimetype: "application/pdf",
            size: 2048,
            openLabel: undefined,
            downloadState: "idle",
        });
        expect(create(Promise.resolve(blob), makeEvent()).getSnapshot().size).toBeUndefined();
    });

    it("is there for a message whose details are not what they should be", () => {
        const mxEvent = makeEvent({ mimetype: {}, size: -1 });
        const mediaEventHelper = { fileName: ["a"], sourceBlob: {} } as unknown as MediaEventHelper;
        const vm = new FileTileViewModel({ mxEvent, mediaEventHelper, documentPreviewsEnabled: false });
        expect(vm.getSnapshot()).toMatchObject({ name: "Attachment", mimetype: undefined, size: undefined });
    });

    it("opens documents only with previews on", () => {
        const vm = create(Promise.resolve(blob));
        vm.setDocumentPreviewsEnabled(true);
        expect(vm.getSnapshot().openLabel).toBe("Open PDF");
        vm.open();
        expect(openDocumentViewer).toHaveBeenCalled();
        vm.setDocumentPreviewsEnabled(false);
        expect(vm.getSnapshot().openLabel).toBeUndefined();
    });

    it("downloads once at a time", async () => {
        const vm = create(Promise.resolve(blob));
        vm.download();
        vm.download();
        expect(vm.getSnapshot().downloadState).toBe("busy");
        await vi.waitFor(() => expect(vm.getSnapshot().downloadState).toBe("idle"));
        expect(save).toHaveBeenCalledExactlyOnceWith({ blob, name: "report.pdf" });
    });

    it("fetches the file anew after a failure", async () => {
        const vm = create(Promise.reject(new Error("offline")));
        vm.download();
        await vi.waitFor(() => expect(vm.getSnapshot().downloadState).toBe("failed"));
        expect(save).not.toHaveBeenCalled();

        again.source = async () => blob;
        vm.download();
        await vi.waitFor(() => expect(vm.getSnapshot().downloadState).toBe("idle"));
        expect(save).toHaveBeenCalledWith({ blob, name: "report.pdf" });
    });
});
