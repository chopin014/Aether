import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ipcRenderer } from "electron";

import { encodePicture } from "./last-screen.js";

const { exposed, invoke } = vi.hoisted(() => ({
    exposed: new Map<string, unknown>(),
    invoke: vi.fn<(channel: string) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
    contextBridge: { exposeInMainWorld: (key: string, api: unknown) => exposed.set(key, api) },
    ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn(), emit: vi.fn() },
}));

/** The few parts of a page that the picture is drawn with. */
class FakeElement {
    public readonly style: Record<string, string> = {};
    public readonly children: FakeElement[] = [];
    public parent?: FakeElement;
    public src = "";
    public readonly naturalWidth = 3;
    public decode = async (): Promise<void> => {};
    public value = "";
    public readonly listeners = new Map<string, (event: object) => void>();
    public setAttribute(): void {}
    public addEventListener(type: string, listener: (event: object) => void): void {
        this.listeners.set(type, listener);
    }
    public focus(): void {
        const page = document as unknown as { activeElement?: FakeElement };
        const before = page.activeElement;
        if (before === this) return;
        page.activeElement = undefined;
        before?.listeners.get("blur")?.({ relatedTarget: this });
        // As in a browser, a focus given while the old one is told about it goes first.
        page.activeElement ??= this;
    }
    public append(child: FakeElement): void {
        this.children.push(child);
        child.parent = this;
    }
    public remove(): void {
        this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    }
}

describe("the picture of the last screen", () => {
    let body: FakeElement;
    let bitmap: Blob | undefined;
    const bgra = (...pixels: number[][]): Uint8Array => new Uint8Array(pixels.flat());
    const picture = (): Uint8Array =>
        new Uint8Array(
            encodePicture(
                bgra([1, 2, 3, 255], [1, 2, 3, 255], [1, 2, 3, 255], [4, 5, 6, 255], [7, 8, 9, 255], [9, 9, 9, 255]),
                3,
                2,
                { maximized: true },
            ),
        );
    const load = async (): Promise<{ appContentShown: () => string }> => {
        vi.resetModules();
        // @ts-ignore `tsc` complains about needing to enable `allowImportingTsExtensions`, but vitest is happy to import this.
        await import("./preload.cts");
        return exposed.get("electron") as { appContentShown: () => string };
    };

    beforeEach(() => {
        body = new FakeElement();
        bitmap = undefined;
        vi.mocked(ipcRenderer.send).mockClear();
        vi.stubGlobal("document", { body, createElement: () => new FakeElement() });
        vi.stubGlobal("window", { devicePixelRatio: 2 });
        vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
        vi.stubGlobal("Image", FakeElement);
        vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
            bitmap = blob as Blob;
            return "blob:picture";
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("covers the page until the app has drawn its first screen", async () => {
        invoke.mockResolvedValue(picture());
        const electron = await load();
        await vi.waitFor(() => expect(ipcRenderer.send).toHaveBeenCalledWith("last-screen-drawn"));
        expect(invoke).toHaveBeenCalledWith("last-screen");
        const image = body.children[0].children[0];
        expect(image.src).toBe("blob:picture");
        // One pixel of the picture for each pixel of the screen.
        expect(image.style.cssText).toContain("width:1.5px");
        const data = Buffer.from(await bitmap!.arrayBuffer());
        expect(data.toString("latin1", 0, 2)).toBe("BM");
        expect([data.readInt32LE(18), data.readInt32LE(22)]).toEqual([3, -2]);
        expect([...data.subarray(data.readUInt32LE(10))]).toEqual(
            [
                [1, 2, 3, 255],
                [1, 2, 3, 255],
                [1, 2, 3, 255],
                [4, 5, 6, 255],
                [7, 8, 9, 255],
                [9, 9, 9, 255],
            ].flat(),
        );

        electron.appContentShown();
        expect(body.children).toEqual([]);
        expect(ipcRenderer.send).toHaveBeenLastCalledWith("app-content-shown");
    });

    it("tells where it was clicked last when it goes", async () => {
        invoke.mockResolvedValue(picture());
        const electron = await load();
        await vi.waitFor(() => expect(ipcRenderer.send).toHaveBeenCalledWith("last-screen-drawn"));
        const click = body.children[0].listeners.get("click");
        click?.({ isTrusted: true, clientX: 1, clientY: 1 });
        click?.({ isTrusted: true, clientX: 10, clientY: 20.5 });
        click?.({ isTrusted: false, clientX: 3, clientY: 3 });
        electron.appContentShown();
        expect(vi.mocked(ipcRenderer.send).mock.calls.slice(-2)).toEqual([
            ["last-screen-clicked", 20, 41],
            ["app-content-shown"],
        ]);
    });

    describe.each([
        ["on it", picture, "last-screen-drawn"],
        ["on the launcher's cover", () => "covered", undefined],
    ])("typing %s", (_where, answer, sent) => {
        let electron: { appContentShown: () => string };
        let field: FakeElement;

        beforeEach(async () => {
            invoke.mockResolvedValue(answer());
            electron = await load();
            await vi.waitFor(() => expect(body.children).toHaveLength(sent ? 2 : 1));
            if (sent) await vi.waitFor(() => expect(ipcRenderer.send).toHaveBeenCalledWith(sent));
            field = body.children.at(-1)!;
        });

        it("is kept for the app, even after the app moved the focus", () => {
            const messageBox = new FakeElement();
            expect(document.activeElement).toBe(field);
            messageBox.focus();
            expect(document.activeElement).toBe(field);
            field.value = "olá";

            expect(electron.appContentShown()).toBe("olá");
            expect(body.children).toEqual([]);
            expect(document.activeElement).toBe(messageBox);
            expect(electron.appContentShown()).toBe("");
        });

        it.each([
            ["a letter", { key: "a" }, true, false],
            ["Enter", { key: "Enter" }, true, true],
            ["a new line", { key: "Enter", shiftKey: true }, true, false],
            ["a shortcut", { key: "k", ctrlKey: true }, false, false],
        ])("treats %s in the right way", (_what, keys, stops, prevents) => {
            const event = { ...keys, stopPropagation: vi.fn(), preventDefault: vi.fn() };
            field.listeners.get("keydown")?.(event);
            expect(event.stopPropagation).toHaveBeenCalledTimes(stops ? 1 : 0);
            expect(event.preventDefault).toHaveBeenCalledTimes(prevents ? 1 : 0);
        });
    });

    it("is not drawn once the app has drawn its first screen", async () => {
        const slow = Promise.withResolvers<unknown>();
        invoke.mockReturnValue(slow.promise);
        const electron = await load();
        electron.appContentShown();
        slow.resolve(picture());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(body.children).toEqual([]);
        expect(ipcRenderer.send).not.toHaveBeenCalledWith("last-screen-drawn");
    });

    it("is left out when there is none or it is damaged", async () => {
        const damaged = picture();
        damaged[24] = 200;
        for (const answer of [undefined, damaged]) {
            invoke.mockResolvedValue(answer);
            await load();
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(body.children).toEqual([]);
        }
    });
});
