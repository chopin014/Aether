// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LastScreenForPage, PictureClick, PictureTarget } from "./last-screen.js";

const { exposed, invoke, listeners } = vi.hoisted(() => ({
    exposed: new Map<string, unknown>(),
    invoke: vi.fn<(channel: string) => Promise<unknown>>(),
    listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));

vi.mock("electron", () => ({
    contextBridge: { exposeInMainWorld: (key: string, api: unknown) => exposed.set(key, api) },
    ipcRenderer: {
        invoke,
        on: (channel: string, listener: never) => listeners.set(channel, listener),
        removeListener: vi.fn(),
        send: vi.fn(),
        emit: vi.fn(),
    },
}));

interface Electron {
    appReady: (onTyped: (text: string, roomId?: string) => void) => boolean;
    appContentShown: (onTyped: (text: string, roomId?: string) => void) => void;
    pictureTargets: () => PictureTarget[];
}

/** Rows of 100 by 10, one under the other from the top of the page, of rooms unless they say something else. */
const row = (id: string, name = id): string => `<button data-opens="${id}">${name}</button>`;
const button = (name: string): string => `<button>${name}</button>`;

describe("clicks and typing on the picture of the last screen", () => {
    const clicked: string[] = [];
    const onTyped = vi.fn();
    let electron: Electron;
    let now: number;

    const show = (rows: string[], roomId?: string): void => {
        document.querySelector("main")?.remove();
        const main = document.createElement("main");
        if (roomId) main.dataset.roomId = roomId;
        main.innerHTML = rows.join("");
        main.addEventListener("click", ({ target }) => void clicked.push((target as Element).textContent!));
        document.body.append(main);
    };
    const click = (rowNumber: number, at = now): PictureClick => ({ x: 100, y: rowNumber * 20 + 10, at });
    const field = (): HTMLTextAreaElement => document.querySelector("textarea")!;
    /** Type one letter after another, each a second after the one before. */
    const type = (text: string): void => {
        for (const letter of text) {
            now += 1000;
            const key = new KeyboardEvent("keydown", { key: letter });
            Object.defineProperty(key, "timeStamp", { value: now - performance.timeOrigin });
            field().dispatchEvent(key);
            field().value += letter;
            field().dispatchEvent(new Event("input"));
        }
    };
    const clickCover = (rowNumber: number): void => {
        now += 1000;
        listeners.get("last-screen-clicked")!({}, click(rowNumber));
    };

    /** Start the app after a session that showed `before`, under the launcher's cover. */
    const start = async (before: string[], clicks: PictureClick[] = [], roomId?: string): Promise<void> => {
        vi.resetModules();
        const load = async (last?: LastScreenForPage): Promise<Electron> => {
            invoke.mockResolvedValue(last);
            // @ts-ignore `tsc` complains about needing to enable `allowImportingTsExtensions`, but vitest is happy to import this.
            await import("./preload.cts");
            return exposed.get("electron") as Electron;
        };
        show(before, roomId);
        const targets = (await load()).pictureTargets();
        show([]);
        vi.resetModules();
        electron = await load({ targets, clicks });
        await vi.waitFor(() => expect(field()).not.toBeNull());
    };

    beforeEach(() => {
        clicked.length = 0;
        onTyped.mockClear();
        now = Date.now();
        vi.spyOn(Date, "now").mockImplementation(() => now);
        vi.stubGlobal("devicePixelRatio", 2);
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
            const place = [...(this.parentElement?.children ?? [])].indexOf(this);
            return new DOMRect(0, place * 10, 100, 10);
        });
        document.elementFromPoint = (_x, y) => document.querySelector("main")?.children[Math.floor(y / 10)] ?? null;
    });

    afterEach(() => {
        document.body.replaceChildren();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("clicks the same room wherever it is by then, whatever it is called", async () => {
        await start([row("!a"), row("!b", "Same"), row("!c", "Same")], [click(2)]);
        show([row("!c", "Same, 3 unread"), row("!a"), row("!b", "Same")]);
        electron.appReady(onTyped);
        expect(clicked).toEqual(["Same, 3 unread"]);
        // Nothing yet, but there may be some once the room is drawn.
        expect(onTyped.mock.calls).toEqual([["", "!c", true]]);
    });

    it("clicks nothing if what was clicked is gone, is covered or could be another thing", async () => {
        await start([row("!a"), button("Mute")], [click(0)]);
        show([row("!b"), button("Mute")]);
        electron.appReady(onTyped);

        await start([row("!a"), button("Mute")], [click(0)]);
        show([row("!a"), button("Mute")]);
        document.elementFromPoint = () => document.body;
        electron.appReady(onTyped);
        document.elementFromPoint = (_x, y) => document.querySelector("main")!.children[Math.floor(y / 10)];

        await start([row("!a"), button("Mute")], [click(1)]);
        show([row("!a"), button("Mute"), button("Mute")]);
        electron.appReady(onTyped);
        expect(clicked).toEqual([]);
    });

    it("clicks something that acts on the open room only while the same room is open", async () => {
        const send = button("Send message");
        for (const [roomId, expected] of [
            ["!b", []],
            ["!a", ["Send message"]],
        ] as const) {
            await start([send], [click(0)], "!a");
            show([send], roomId);
            electron.appReady(onTyped);
            expect(clicked).toEqual(expected);
        }
    });

    it("knows the open room by the address too, as a video room has no timeline", async () => {
        const send = button("Send message");
        for (const [hash, expected] of [
            ["#/room/!b", []],
            ["#/room/!a?via=server", ["Send message"]],
        ] as const) {
            location.hash = "#/room/!a";
            await start([send], [click(0)]);
            location.hash = hash;
            show([send]);
            electron.appReady(onTyped);
            expect(clicked).toEqual(expected);
        }
        location.hash = "";
    });

    it("tells the app whether another room is opening, which the picture stays for", async () => {
        for (const [rowNumber, opens] of [
            [0, false],
            [1, true],
            [2, false],
        ] as const) {
            const rows = [row("!a"), row("!b"), button("Members")];
            await start(rows, [click(rowNumber)], "!a");
            show(rows, "!a");
            expect(electron.appReady(onTyped)).toBe(opens);
            expect(electron.appReady(onTyped)).toBe(false);
        }
        expect(clicked).toEqual(["!a", "!b", "Members"]);
        await start([row("!b")]);
        expect(electron.appReady(onTyped)).toBe(false);
    });

    it("keeps what is typed until the room that opens is drawn", async () => {
        const rows = [row("!a"), row("!b")];
        await start(rows, [click(1)], "!a");
        type("on");
        show(rows, "!a");
        expect(electron.appReady(onTyped)).toBe(true);
        expect(onTyped.mock.calls).toEqual([["on", "!b", true]]);

        // The app draws the message box, and gives it the focus.
        const messageBox = document.createElement("div");
        messageBox.contentEditable = "true";
        messageBox.textContent = "Draft";
        document.body.append(messageBox);
        messageBox.tabIndex = 0;
        // What a browser says before it moves the focus, which this page does in another order.
        field().dispatchEvent(new FocusEvent("blur", { relatedTarget: messageBox }));
        expect(document.activeElement).toBe(field());
        type("e");
        electron.appContentShown(onTyped);
        expect(onTyped.mock.lastCall).toEqual(["e", "!b", false]);
        expect(field()).toBeNull();
        expect(document.activeElement).toBe(messageBox);
        const selection = window.getSelection()!;
        expect([selection.isCollapsed, selection.anchorOffset > 0]).toEqual([true, true]);
        electron.appContentShown(onTyped);
        expect(onTyped).toHaveBeenCalledTimes(2);
    });

    it("does not show the outline for keyboards on what it clicks", async () => {
        const focus = vi.spyOn(HTMLElement.prototype, "focus");
        await start([row("!b")], [click(0)]);
        show([row("!b")]);
        electron.appReady(onTyped);
        expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false });
    });

    it("says that a room was opened with the text for it", async () => {
        await start([row("!a")]);
        clickCover(0);
        type("hi");
        show([row("!a")]);
        electron.appReady(onTyped);
        expect(onTyped.mock.calls).toEqual([["hi", "!a", true]]);
    });

    it("clicks only the last thing clicked, not one from long ago, and at once when the app is there", async () => {
        await start([row("!a"), row("!b")]);
        clickCover(0);
        clickCover(1);
        // Next to everything
        clickCover(5);
        show([row("!a"), row("!b")]);
        electron.appReady(onTyped);
        expect(clicked).toEqual(["!b"]);
        clickCover(0);
        expect(clicked).toEqual(["!b", "!a"]);

        clicked.length = 0;
        await start([row("!a")], [click(0, now - 5001)]);
        show([row("!a")]);
        electron.appReady(onTyped);
        expect(clicked).toEqual([]);
    });

    it("gives each room what was typed after it was clicked", async () => {
        await start([row("!a"), row("!b"), row("!gone")]);
        type("one");
        clickCover(1);
        type("two");
        clickCover(2);
        type("six");
        show([row("!a"), row("!b")]);
        electron.appReady(onTyped);
        expect(onTyped.mock.calls).toEqual([["one"], ["two", "!b", false], ["six", "!gone", false]]);
        expect(field()).toBeNull();
    });

    it("goes by when a key was pressed, not by when the busy page got to see it", async () => {
        await start([row("!a")]);
        type("a");
        const at = now + 500;
        type("b");
        listeners.get("last-screen-clicked")!({}, click(0, at));
        electron.appReady(onTyped);
        expect(onTyped.mock.calls).toEqual([["a"], ["b", "!a", false]]);
    });

    it("types into the text field that was clicked, and leaves out text for anything else", async () => {
        const execCommand = vi.fn();
        document.execCommand = execCommand;
        await start([`<input aria-label="Search">`, button("Mute")]);
        clickCover(0);
        type("cat");
        show([button("Mute"), `<input aria-label="Search">`]);
        electron.appReady(onTyped);
        expect(document.activeElement).toBe(document.querySelector("input"));
        expect(execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "cat");

        await start([button("Mute")]);
        clickCover(0);
        type("dog");
        show([button("Mute")]);
        electron.appReady(onTyped);
        expect(clicked).toEqual(["", "Mute"]);
        expect(execCommand).toHaveBeenCalledTimes(1);
        expect(onTyped).not.toHaveBeenCalled();
    });

    it("keeps what was typed when the picture goes before the app is there", async () => {
        await start([row("!a")]);
        type("hi");
        listeners.get("last-screen-over")!({});
        // What the page shows by now can have the focus.
        const input = document.createElement("input");
        document.body.append(input);
        input.focus();
        expect(document.activeElement).toBe(input);
        electron.appReady(onTyped);
        expect(onTyped.mock.calls).toEqual([["hi"]]);
    });
});
