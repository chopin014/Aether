// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import UIStore from "../stores/UIStore";
import { FIRST_SCREEN_OPENED_ROOM_TIMEOUT_MS, FirstScreen } from "./FirstScreen";

describe("FirstScreen", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "performance"] });
    });

    afterEach(() => {
        document.body.innerHTML = "";
        vi.useRealTimers();
    });

    /** Run the frame that looks for pictures, the one the screen is drawn in, and the task after it. */
    const drawFrame = (): void => {
        vi.advanceTimersToNextFrame();
        vi.advanceTimersToNextFrame();
        vi.advanceTimersByTime(1);
    };

    it("tells the host after the next frame when a screen with nothing more to wait for shows", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.screenShown();
        expect(firstScreen.shown).toBe(true);
        expect(tell).not.toHaveBeenCalled();

        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it("waits for every part of a signed-in screen", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.signedInScreenShowing(["chats", "room"]);
        firstScreen.partDrawn("chats");
        drawFrame();
        expect(tell).not.toHaveBeenCalled();
        expect(firstScreen.shown).toBe(false);

        firstScreen.partDrawn("room");
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it("waits for the pictures in view, but not for long", () => {
        const addImage = (top: number): { complete: boolean } => {
            const image = document.createElement("img");
            const state = { complete: false };
            Object.defineProperty(image, "complete", { get: () => state.complete });
            image.getBoundingClientRect = () => new DOMRect(0, top, 32, 32);
            document.body.append(image);
            return state;
        };
        const inView = addImage(10);
        addImage(UIStore.instance.windowHeight + 10);

        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);
        firstScreen.signedInScreenShowing(["chats"]);
        firstScreen.partDrawn("chats");
        drawFrame();
        expect(tell).not.toHaveBeenCalled();
        inView.complete = true;
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);

        inView.complete = false;
        const tellLate = vi.fn();
        const slow = new FirstScreen(tellLate, 1000);
        slow.signedInScreenShowing(["chats"]);
        slow.partDrawn("chats");
        vi.advanceTimersByTime(250);
        expect(tellLate).not.toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        expect(tellLate).toHaveBeenCalledTimes(1);
    });

    it("counts parts drawn before the signed-in screen said what it waits for", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.partDrawn("chats");
        firstScreen.signedInScreenShowing(["chats"]);
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it("waits for a part that only some screens have while it loads", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.signedInScreenShowing(["chats"]);
        const loaded = firstScreen.partLoading("members");
        firstScreen.partDrawn("chats");
        drawFrame();
        expect(tell).not.toHaveBeenCalled();

        loaded();
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it("does not wait longer than for the other parts while one loads", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.signedInScreenShowing(["chats"]);
        firstScreen.partLoading("members");
        firstScreen.partDrawn("chats");
        vi.advanceTimersByTime(1000);
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it("tells the host with what it has when a part never comes", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.signedInScreenShowing(["chats", "room"]);
        firstScreen.partDrawn("chats");
        vi.advanceTimersByTime(900);
        drawFrame();
        expect(tell).not.toHaveBeenCalled();

        vi.advanceTimersByTime(100);
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["is drawn", true],
        ["never comes", false],
    ])("waits for a room that was clicked on before, until it %s", (_how, comes) => {
        const tell = vi.fn();
        const catchUp = vi.fn(() => true);
        const firstScreen = new FirstScreen(tell, 1000, catchUp);

        firstScreen.signedInScreenShowing(["chats", "room"]);
        firstScreen.partDrawn("chats");
        firstScreen.partDrawn("room");
        expect(catchUp).not.toHaveBeenCalled();
        drawFrame();
        expect(catchUp).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(100);
        expect(tell).not.toHaveBeenCalled();
        // The view of the opened room only says that it is drawn while the screen is not shown.
        expect(firstScreen.shown).toBe(false);

        if (comes) firstScreen.partDrawn("room");
        else vi.advanceTimersByTime(FIRST_SCREEN_OPENED_ROOM_TIMEOUT_MS - 100);
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
        expect(catchUp).toHaveBeenCalledTimes(1);
    });

    it("tells the host once", () => {
        const tell = vi.fn();
        const firstScreen = new FirstScreen(tell, 1000);

        firstScreen.screenShown();
        firstScreen.signedInScreenShowing(["chats"]);
        firstScreen.partDrawn("chats");
        firstScreen.screenShown();
        drawFrame();
        vi.advanceTimersByTime(5000);
        drawFrame();
        expect(tell).toHaveBeenCalledTimes(1);
    });
});
