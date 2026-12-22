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
    public width = 0;
    public height = 0;
    public drawn?: { width: number; height: number; data: Uint8ClampedArray };
    public setAttribute(): void {}
    public append(child: FakeElement): void {
        this.children.push(child);
        child.parent = this;
    }
    public remove(): void {
        this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    }
    public getContext(): unknown {
        return { putImageData: (image: FakeElement["drawn"]) => (this.drawn = image) };
    }
}

describe("the picture of the last screen", () => {
    let body: FakeElement;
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
    const load = async (): Promise<{ appContentShown: () => void }> => {
        vi.resetModules();
        // @ts-ignore `tsc` complains about needing to enable `allowImportingTsExtensions`, but vitest is happy to import this.
        await import("./preload.cts");
        return exposed.get("electron") as { appContentShown: () => void };
    };

    beforeEach(() => {
        body = new FakeElement();
        vi.mocked(ipcRenderer.send).mockClear();
        vi.stubGlobal("document", { body, createElement: () => new FakeElement() });
        vi.stubGlobal("window", { devicePixelRatio: 2 });
        vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
        vi.stubGlobal(
            "ImageData",
            class {
                public readonly data: Uint8ClampedArray;
                public constructor(
                    public readonly width: number,
                    public readonly height: number,
                ) {
                    this.data = new Uint8ClampedArray(width * height * 4);
                }
            },
        );
    });

    afterEach(() => vi.unstubAllGlobals());

    it("covers the page until the app has drawn its first screen", async () => {
        invoke.mockResolvedValue(picture());
        const electron = await load();
        await vi.waitFor(() => expect(ipcRenderer.send).toHaveBeenCalledWith("last-screen-drawn"));
        expect(invoke).toHaveBeenCalledWith("last-screen");
        const canvas = body.children[0].children[0];
        expect([canvas.width, canvas.height]).toEqual([3, 2]);
        // One pixel of the picture for each pixel of the screen.
        expect(canvas.style.cssText).toContain("width:1.5px");
        expect([...canvas.drawn!.data]).toEqual(
            [
                [3, 2, 1, 255],
                [3, 2, 1, 255],
                [3, 2, 1, 255],
                [6, 5, 4, 255],
                [9, 8, 7, 255],
                [9, 9, 9, 255],
            ].flat(),
        );

        electron.appContentShown();
        expect(body.children).toEqual([]);
        expect(ipcRenderer.send).toHaveBeenLastCalledWith("app-content-shown");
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
