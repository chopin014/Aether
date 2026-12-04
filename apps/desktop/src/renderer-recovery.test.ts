/*
Copyright 2026 hayaksi1

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { type BrowserWindow, type RenderProcessGoneDetails } from "electron";

import {
    CRASH_REASONS,
    HANG_PROMPT_DELAY_MS,
    type HangChoice,
    RELOAD_AFTER_STOP_MS,
    RECOVERY_ATTEMPT_CAP,
    RECOVERY_WINDOW_MS,
    decideRendererRecoveryAction,
    RendererRecovery,
    setupRendererRecovery,
} from "./renderer-recovery.js";

// `_t` is irrelevant to the recovery logic; stub it so importing the module under test (which pulls in
// language-helper transitively via the dialog copy) never touches the real i18n machinery.
vi.mock("./language-helper.js", () => ({
    _t: (key: string): string => key,
}));

vi.mock("./config.js", () => ({
    getConfig: (): { brand: string } => ({ brand: "Element" }),
}));

describe("decideRendererRecoveryAction", () => {
    it.each(CRASH_REASONS)("returns 'reload' for the crash-class reason %s", (reason) => {
        expect(decideRendererRecoveryAction({ reason, appQuitting: false, attemptsInWindow: 0 })).toBe("reload");
    });

    it.each(["clean-exit", "killed", "abnormal-exit", "memory-eviction"] as const)(
        "returns 'ignore' for the non-crash reason %s",
        (reason) => {
            expect(decideRendererRecoveryAction({ reason, appQuitting: false, attemptsInWindow: 0 })).toBe("ignore");
        },
    );

    it("returns 'ignore' when a quit is in progress even for a crash reason", () => {
        expect(decideRendererRecoveryAction({ reason: "crashed", appQuitting: true, attemptsInWindow: 0 })).toBe(
            "ignore",
        );
    });

    it("returns 'reload' while still under the attempt cap", () => {
        expect(
            decideRendererRecoveryAction({
                reason: "crashed",
                appQuitting: false,
                attemptsInWindow: RECOVERY_ATTEMPT_CAP - 1,
            }),
        ).toBe("reload");
    });

    it("returns 'dialog' once the attempt cap is reached (crash-loop guard)", () => {
        expect(
            decideRendererRecoveryAction({
                reason: "crashed",
                appQuitting: false,
                attemptsInWindow: RECOVERY_ATTEMPT_CAP,
            }),
        ).toBe("dialog");
    });
});

// A fake BrowserWindow that captures the webContents listeners into a map so tests can fire them,
// mirroring the window-state.test.ts buildWin() pattern.
function buildFakeWin(): {
    win: BrowserWindow;
    handlers: Record<string, (...args: unknown[]) => void>;
    reload: ReturnType<typeof vi.fn>;
    stopRenderer: ReturnType<typeof vi.fn<() => void>>;
    isCrashed: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    isVisible: ReturnType<typeof vi.fn>;
} {
    const handlers: Record<string, (...args: unknown[]) => void> = {};
    const reload = vi.fn();
    const stopRenderer = vi.fn<() => void>();
    const isCrashed = vi.fn(() => false);
    const isDestroyed = vi.fn(() => false);
    const isVisible = vi.fn(() => true);
    const win = {
        isDestroyed,
        isVisible,
        webContents: {
            on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
                handlers[event] = cb;
            }),
            reload,
            isCrashed,
            forcefullyCrashRenderer: vi.fn(),
        },
    } as unknown as BrowserWindow;
    return { win, handlers, reload, stopRenderer, isCrashed, isDestroyed, isVisible };
}

/** A hang question that stays open until the test answers it, recording whether it was withdrawn. */
function buildHangQuestion(): {
    askAboutHang: ReturnType<typeof vi.fn<(signal: AbortSignal) => Promise<HangChoice>>>;
    answer: (choice: HangChoice) => Promise<void>;
    withdrawn: () => boolean;
} {
    let resolve: ((choice: HangChoice) => void) | undefined;
    let signal: AbortSignal | undefined;
    const askAboutHang = vi.fn((s: AbortSignal) => {
        signal = s;
        return new Promise<HangChoice>((r) => (resolve = r));
    });
    return {
        askAboutHang,
        answer: async (choice): Promise<void> => {
            resolve?.(choice);
            // Let the recovery act on the answer.
            await Promise.resolve();
            await Promise.resolve();
        },
        withdrawn: (): boolean => signal?.aborted ?? false,
    };
}

const noQuestion = (): Promise<HangChoice> => Promise.resolve("wait");

const goneDetails = (reason: RenderProcessGoneDetails["reason"]): RenderProcessGoneDetails =>
    ({ reason }) as RenderProcessGoneDetails;

describe("RendererRecovery", () => {
    let now = 0;
    const clock = (): number => now;
    const showDialog = vi.fn<() => void>();

    beforeEach(() => {
        now = 0;
        showDialog.mockClear();
    });

    it("reloads the window on a 'crashed' render-process-gone event", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        }).register();

        handlers["render-process-gone"]({}, goneDetails("crashed"));

        expect(reload).toHaveBeenCalledTimes(1);
        expect(showDialog).not.toHaveBeenCalled();
    });

    it.each(["oom", "launch-failed", "integrity-failure"] as const)(
        "reloads the window on a '%s' render-process-gone event",
        (reason) => {
            const { win, handlers, reload, stopRenderer } = buildFakeWin();
            new RendererRecovery({
                win,
                clock,
                isQuitting: (): boolean => false,
                showDialog,
                askAboutHang: noQuestion,
                stopRenderer,
            }).register();

            handlers["render-process-gone"]({}, goneDetails(reason));

            expect(reload).toHaveBeenCalledTimes(1);
        },
    );

    it("does NOT reload for 'clean-exit' or 'killed'", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        }).register();

        handlers["render-process-gone"]({}, goneDetails("clean-exit"));
        handlers["render-process-gone"]({}, goneDetails("killed"));

        expect(reload).not.toHaveBeenCalled();
        expect(showDialog).not.toHaveBeenCalled();
    });

    it("does NOT reload while the app is quitting (legitimate shutdown / macOS app.hide path)", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => true,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        }).register();

        handlers["render-process-gone"]({}, goneDetails("crashed"));

        expect(reload).not.toHaveBeenCalled();
        expect(showDialog).not.toHaveBeenCalled();
    });

    it("does NOT reload a window that has already been destroyed", () => {
        const { win, handlers, reload, isDestroyed, stopRenderer } = buildFakeWin();
        isDestroyed.mockReturnValue(true);
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        }).register();

        handlers["render-process-gone"]({}, goneDetails("crashed"));

        expect(reload).not.toHaveBeenCalled();
    });

    it("stops reloading after the attempt cap and shows the error dialog instead (crash-loop guard)", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        }).register();

        // The first RECOVERY_ATTEMPT_CAP crashes reload; the next one trips the cap and shows the dialog.
        for (let i = 0; i < RECOVERY_ATTEMPT_CAP; i++) {
            handlers["render-process-gone"]({}, goneDetails("crashed"));
        }
        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP);
        expect(showDialog).not.toHaveBeenCalled();

        handlers["render-process-gone"]({}, goneDetails("crashed"));
        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP); // no further reload
        expect(showDialog).toHaveBeenCalledTimes(1);
    });

    it("resets the attempt counter once crashes fall outside the rolling window", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        }).register();

        for (let i = 0; i < RECOVERY_ATTEMPT_CAP; i++) {
            handlers["render-process-gone"]({}, goneDetails("crashed"));
        }
        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP);

        // Advance past the rolling window: the earlier attempts no longer count, so we reload again.
        now += RECOVERY_WINDOW_MS + 1;
        handlers["render-process-gone"]({}, goneDetails("crashed"));

        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP + 1);
        expect(showDialog).not.toHaveBeenCalled();
    });
});

// A frozen page is never reloaded on its own: under memory pressure that repeats the slowest part of starting and can
// loop. The user is asked after a sustained freeze, and reopening or closing the app deals with a page still frozen.
describe("RendererRecovery frozen page", () => {
    let now = 0;
    const clock = (): number => now;
    const showDialog = vi.fn<() => void>();

    beforeEach(() => {
        now = 0;
        showDialog.mockClear();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not reload when the page stops responding", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const { askAboutHang } = buildHangQuestion();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang,
            stopRenderer,
        });
        recovery.register();

        handlers["unresponsive"]();

        expect(recovery.isHung()).toBe(true);
        expect(reload).not.toHaveBeenCalled();
        expect(stopRenderer).not.toHaveBeenCalled();
        expect(askAboutHang).not.toHaveBeenCalled();
    });

    it("asks the user once the page has stayed frozen, and reloads it in a new process on request", async () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        });
        recovery.register();

        handlers["unresponsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS - 1);
        expect(question.askAboutHang).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(question.askAboutHang).toHaveBeenCalledTimes(1);

        await question.answer("reload");

        // The frozen process is ended first, and the page loads again once it is reported gone: a reload sent to
        // the frozen process would wait behind it.
        expect(stopRenderer).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
        handlers["render-process-gone"]({}, goneDetails("killed"));
        expect(reload).toHaveBeenCalledTimes(1);
        expect(recovery.isHung()).toBe(false);
        // The ending it caused is not counted as a crash, and does not reload twice.
        vi.advanceTimersByTime(RELOAD_AFTER_STOP_MS);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(showDialog).not.toHaveBeenCalled();
    });

    it("asks again later when the user chooses to wait", async () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        }).register();

        handlers["unresponsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS);
        await question.answer("wait");
        expect(reload).not.toHaveBeenCalled();

        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS);
        expect(question.askAboutHang).toHaveBeenCalledTimes(2);
    });

    it("withdraws the question and forgets the freeze when the page responds again", async () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        });
        recovery.register();

        handlers["unresponsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS);
        handlers["responsive"]();

        expect(question.withdrawn()).toBe(true);
        expect(recovery.isHung()).toBe(false);
        // An answer arriving after the page recovered is ignored.
        await question.answer("reload");
        expect(reload).not.toHaveBeenCalled();
    });

    it("does not ask when the page responds before the delay", () => {
        const { win, handlers, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        }).register();

        handlers["unresponsive"]();
        handlers["responsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS * 2);

        expect(question.askAboutHang).not.toHaveBeenCalled();
    });

    it("does not ask while the window is hidden in the tray", () => {
        const { win, handlers, isVisible, stopRenderer } = buildFakeWin();
        isVisible.mockReturnValue(false);
        const question = buildHangQuestion();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        }).register();

        handlers["unresponsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS);

        expect(question.askAboutHang).not.toHaveBeenCalled();
    });

    it("ignores a freeze while quitting", () => {
        const { win, handlers, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => true,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        });
        recovery.register();

        handlers["unresponsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS);

        expect(recovery.isHung()).toBe(false);
        expect(question.askAboutHang).not.toHaveBeenCalled();
    });

    it("keeps waiting rather than reloading when the page stays frozen for minutes", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        }).register();

        // A slow start under memory pressure: the page freezes, answers, and freezes again, again and again.
        for (let i = 0; i < 5; i++) {
            handlers["unresponsive"]();
            now += 70_000;
            handlers["responsive"]();
        }

        expect(reload).not.toHaveBeenCalled();
    });

    it("restarts a frozen page when the app is opened again", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const question = buildHangQuestion();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: question.askAboutHang,
            stopRenderer,
        });
        recovery.register();

        handlers["unresponsive"]();
        vi.advanceTimersByTime(HANG_PROMPT_DELAY_MS);

        expect(recovery.recoverIfHung()).toBe(true);
        expect(stopRenderer).toHaveBeenCalledTimes(1);
        // The open question is withdrawn: the page it asked about is gone.
        expect(question.withdrawn()).toBe(true);
        expect(recovery.isHung()).toBe(false);
        handlers["render-process-gone"]({}, goneDetails("killed"));
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it("loads the page again even if the stopped process is never reported gone", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: buildHangQuestion().askAboutHang,
            stopRenderer,
        });
        recovery.register();

        handlers["unresponsive"]();
        recovery.recoverIfHung();
        vi.advanceTimersByTime(RELOAD_AFTER_STOP_MS - 1);
        expect(reload).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it("leaves a responsive page alone when the app is opened again", () => {
        const { win, reload, stopRenderer } = buildFakeWin();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: buildHangQuestion().askAboutHang,
            stopRenderer,
        });
        recovery.register();

        expect(recovery.recoverIfHung()).toBe(false);
        expect(stopRenderer).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
    });

    it("stops a frozen page without reloading it when the app quits", () => {
        const { win, handlers, reload, stopRenderer } = buildFakeWin();
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: buildHangQuestion().askAboutHang,
            stopRenderer,
        });
        recovery.register();

        expect(recovery.discardIfHung()).toBe(false);
        handlers["unresponsive"]();

        expect(recovery.discardIfHung()).toBe(true);
        expect(stopRenderer).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
        expect(recovery.isHung()).toBe(false);
    });
});

// A user-initiated relaunch (dock activate / second-instance) must reload a crashed renderer through the
// SAME crash-loop cap, so a relaunch can't silently re-arm a loop the recovery has already given up on.
describe("RendererRecovery.recoverIfCrashed", () => {
    let now = 0;
    const clock = (): number => now;
    const showDialog = vi.fn<() => void>();

    beforeEach(() => {
        now = 0;
        showDialog.mockClear();
    });

    it("reloads a crashed renderer when under the cap", () => {
        const { win, reload, isCrashed, stopRenderer } = buildFakeWin();
        isCrashed.mockReturnValue(true);
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        });
        recovery.register();

        recovery.recoverIfCrashed();

        expect(reload).toHaveBeenCalledTimes(1);
        expect(showDialog).not.toHaveBeenCalled();
    });

    it("does nothing when the renderer is not crashed", () => {
        const { win, reload, stopRenderer } = buildFakeWin(); // isCrashed defaults to false
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        });
        recovery.register();

        recovery.recoverIfCrashed();

        expect(reload).not.toHaveBeenCalled();
        expect(showDialog).not.toHaveBeenCalled();
    });

    it("does NOT reload (and shows the dialog) when crashed but the crash-loop cap was already hit", () => {
        const { win, handlers, reload, isCrashed, stopRenderer } = buildFakeWin();
        isCrashed.mockReturnValue(true);
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        });
        recovery.register();

        // Exhaust the cap via genuine crash events so the loop has already been given up on.
        for (let i = 0; i < RECOVERY_ATTEMPT_CAP; i++) {
            handlers["render-process-gone"]({}, goneDetails("crashed"));
        }
        showDialog.mockClear();
        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP);

        // A user-initiated relaunch must not silently re-arm the loop.
        recovery.recoverIfCrashed();

        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP); // no extra reload
        expect(showDialog).toHaveBeenCalledTimes(1);
    });

    it("counts its OWN reloads toward the crash-loop cap (relaunch can't reload past the cap)", () => {
        const { win, reload, isCrashed, stopRenderer } = buildFakeWin();
        isCrashed.mockReturnValue(true);
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        });
        recovery.register();

        // Mashing dock-activate / second-instance on a crashed renderer must not reload past the cap:
        // recoverIfCrashed records each of its own reloads, so the shared cap is fed both ways.
        for (let i = 0; i < RECOVERY_ATTEMPT_CAP; i++) {
            recovery.recoverIfCrashed();
        }
        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP);
        expect(showDialog).not.toHaveBeenCalled();

        recovery.recoverIfCrashed();
        expect(reload).toHaveBeenCalledTimes(RECOVERY_ATTEMPT_CAP); // no extra reload — loop given up on
        expect(showDialog).toHaveBeenCalledTimes(1);
    });

    it("does nothing when the window is destroyed", () => {
        const { win, reload, isCrashed, isDestroyed, stopRenderer } = buildFakeWin();
        isCrashed.mockReturnValue(true);
        isDestroyed.mockReturnValue(true);
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => false,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        });
        recovery.register();

        recovery.recoverIfCrashed();

        expect(reload).not.toHaveBeenCalled();
        expect(showDialog).not.toHaveBeenCalled();
    });

    it("does nothing while the app is quitting", () => {
        const { win, reload, isCrashed, stopRenderer } = buildFakeWin();
        isCrashed.mockReturnValue(true);
        const recovery = new RendererRecovery({
            win,
            clock,
            isQuitting: (): boolean => true,
            showDialog,
            askAboutHang: noQuestion,
            stopRenderer,
        });
        recovery.register();

        recovery.recoverIfCrashed();

        expect(reload).not.toHaveBeenCalled();
    });
});

describe("setupRendererRecovery", () => {
    it("registers render-process-gone and unresponsive listeners on the window's webContents", () => {
        const { win } = buildFakeWin();

        setupRendererRecovery(win);

        const on = vi.mocked(win.webContents.on);
        const events = on.mock.calls.map((c) => c[0]);
        expect(events).toContain("render-process-gone");
        expect(events).toContain("unresponsive");
        expect(events).toContain("responsive");
    });

    it("asks Electron to discard its frozen renderer", () => {
        const { win, handlers } = buildFakeWin();
        const recovery = setupRendererRecovery(win);
        handlers.unresponsive();
        expect(recovery.discardIfHung()).toBe(true);
        expect(win.webContents.forcefullyCrashRenderer).toHaveBeenCalledOnce();
    });

    it("returns the RendererRecovery instance so callers can route relaunch recovery through the cap", () => {
        const { win } = buildFakeWin();

        const recovery = setupRendererRecovery(win);

        expect(recovery).toBeInstanceOf(RendererRecovery);
    });
});
