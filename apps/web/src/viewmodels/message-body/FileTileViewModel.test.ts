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

    describe("preview", () => {
        const csv = `Loja,Perfil\n${"Aurora,@aurora\n".repeat(8)}`;

        function createFile(name: string, source: () => Promise<Blob>, size = 200) {
            const value = vi.fn(source);
            const mediaEventHelper = {
                fileName: name,
                sourceBlob: {
                    get value() {
                        return value();
                    },
                },
            } as unknown as MediaEventHelper;
            const vm = new FileTileViewModel({
                mxEvent: makeEvent({ size }),
                mediaEventHelper,
                documentPreviewsEnabled: false,
            });
            return { vm, value };
        }

        it("keeps the space while the file is on its way, then shows how it starts", async () => {
            const { vm } = createFile("lojas.csv", async () => new Blob([csv]));
            const shown = vm.showPreview();
            expect(vm.getSnapshot().preview).toEqual({ hasMore: false, expanded: false });
            await shown;
            expect(vm.getSnapshot()).toMatchObject({
                lineCount: 8,
                preview: { hasMore: true, expanded: false, contents: { kind: "table" } },
            });
            const rows = () => {
                const contents = vm.getSnapshot().preview?.contents;
                return contents?.kind === "table" ? contents.rows.length : 0;
            };
            expect(rows()).toBe(5);

            vm.togglePreview();
            await vi.waitFor(() => expect(vm.getSnapshot().preview?.expanded).toBe(true));
            expect(rows()).toBe(9);
            vm.togglePreview();
            await vi.waitFor(() => expect(vm.getSnapshot().preview?.expanded).toBe(false));
            expect(rows()).toBe(5);
        });

        it.each([
            ["a big file", "lojas.csv", 5_000_000],
            ["a file that is not text", "foto.zip", 200],
        ])("does not fetch %s", async (_, name, size) => {
            const { vm, value } = createFile(name, async () => new Blob([csv]), size);
            await vm.showPreview();
            expect(value).not.toHaveBeenCalled();
            expect(vm.getSnapshot().preview).toBeUndefined();
        });

        it.each([
            ["is not text after all", new Blob([new Uint8Array([0, 1, 2, 3])])],
            ["is larger than its message said", new Blob(["a".repeat(70_000)])],
            ["is empty", new Blob([" ".repeat(0)])],
        ])("goes away when the file %s", async (_, blob) => {
            const { vm } = createFile("notas.txt", async () => blob);
            await vm.showPreview();
            expect(vm.getSnapshot()).toMatchObject({ preview: undefined, lineCount: undefined });
        });

        it("does not come back after being hidden", async () => {
            const { vm } = createFile("lojas.csv", async () => new Blob([csv]));
            const shown = vm.showPreview();
            vm.hidePreview();
            await shown;
            expect(vm.getSnapshot().preview).toBeUndefined();
        });

        it("leaves the download working after it could not be fetched", async () => {
            const { vm } = createFile("notas.txt", () => Promise.reject(new Error("offline")));
            await vm.showPreview();
            expect(vm.getSnapshot()).toMatchObject({ preview: undefined, downloadState: "idle" });

            again.source = async () => blob;
            // The helper made after the failure is used, not the one that failed.
            const { vm: retried } = createFile("notas.txt", () => Promise.reject(new Error("offline")));
            await retried.showPreview();
            retried.download();
            await vi.waitFor(() => expect(save).toHaveBeenCalledWith({ blob, name: "notas.txt" }));
        });
    });
});
