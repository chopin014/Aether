import { describe, expect, it, vi } from "vitest";

import { RemotePlayControlGate, type ControlDeps, type ControlTarget, type StopKey } from "./remote-play-control.js";

vi.mock("electron", () => ({
    dialog: { showMessageBox: vi.fn() },
    globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
    BrowserWindow: { fromWebContents: vi.fn() },
    Notification: Object.assign(
        vi.fn(() => ({ show: vi.fn() })),
        { isSupported: () => true },
    ),
}));

vi.mock("./language-helper.js", () => ({
    _t: (key: string, vars?: object): string => (vars ? `${key} ${JSON.stringify(vars)}` : key),
}));

function fixture(answer: boolean | Promise<boolean> = true) {
    let armed = false;
    const target: ControlTarget & { endControl: ReturnType<typeof vi.fn> } = {
        arm: vi.fn(() => (armed = true)),
        get isArmed() {
            return armed;
        },
        endControl: vi.fn(() => (armed = false)),
    };
    let onStopKey: (() => void) | undefined;
    const stopKey: StopKey = {
        register: vi.fn(async (onPress: () => void) => {
            onStopKey = onPress;
            return true;
        }),
        unregister: vi.fn(),
    };
    let onTray: (() => void) | null = null;
    const deps: ControlDeps = {
        confirm: vi.fn(async () => answer),
        stopKey,
        setTrayStop: vi.fn((handler) => (onTray = handler)),
        notify: vi.fn(),
    };
    const gate = new RemotePlayControlGate(target, deps);
    return { gate, target, deps, stopKey, pressStopKey: () => onStopKey?.(), clickTray: () => onTray?.() };
}

describe("RemotePlayControlGate", () => {
    it("arms the keyboard and mouse only when the host agrees, and then watches for them to stop", async () => {
        const declined = fixture(false);
        expect(await declined.gate.confirm("Bob", "@bob:example.org")).toBe(false);
        expect(declined.target.arm).not.toHaveBeenCalled();
        expect(declined.stopKey.register).not.toHaveBeenCalled();

        const { gate, target, deps, stopKey } = fixture(true);
        expect(await gate.confirm("Bob", "@bob:example.org")).toBe(true);
        expect(deps.confirm).toHaveBeenCalledWith("Bob", "@bob:example.org");
        expect(target.arm).toHaveBeenCalledOnce();
        expect(stopKey.register).toHaveBeenCalledOnce();
        expect(deps.setTrayStop).toHaveBeenCalledWith(expect.any(Function));
    });

    it("refuses malformed names, a second person and a second question", async () => {
        const { gate, deps } = fixture(new Promise(() => {}));
        expect(await gate.confirm("", "@bob:example.org")).toBe(false);
        expect(await gate.confirm("x".repeat(256), "@bob:example.org")).toBe(false);
        expect(await gate.confirm(42, "@bob:example.org")).toBe(false);
        void gate.confirm("Bob", "@bob:example.org");
        expect(await gate.confirm("Carol", "@carol:example.org")).toBe(false);
        expect(deps.confirm).toHaveBeenCalledOnce();

        const armed = fixture(true);
        await armed.gate.confirm("Bob", "@bob:example.org");
        expect(await armed.gate.confirm("Carol", "@carol:example.org")).toBe(false);
    });

    it("tells the host outside the app when control starts and when it ends", async () => {
        const declined = fixture(false);
        await declined.gate.confirm("Bob", "@bob:example.org");
        declined.gate.stopWatching();
        expect(declined.deps.notify).not.toHaveBeenCalled();

        const { gate, deps, pressStopKey } = fixture(true);
        await gate.confirm("Bob", "@bob:example.org");
        expect(deps.notify).toHaveBeenCalledExactlyOnceWith(
            'remote_play|control_started_title {"name":"Bob"}',
            'remote_play|control_started_body {"stopKey":"Ctrl+Alt+Shift+Esc"}',
        );
        pressStopKey();
        // Ending again, as the page closing the keyboard and mouse does, says nothing more.
        gate.stopWatching();
        expect(deps.notify).toHaveBeenCalledTimes(2);
        expect(deps.notify).toHaveBeenLastCalledWith(
            "remote_play|control_ended_title",
            'remote_play|control_ended_body {"name":"Bob"}',
        );
    });

    it("takes back control with the stop key or the tray, and stops watching", async () => {
        const viaKey = fixture(true);
        await viaKey.gate.confirm("Bob", "@bob:example.org");
        viaKey.pressStopKey();
        expect(viaKey.target.endControl).toHaveBeenCalledWith("stop_key");
        expect(viaKey.stopKey.unregister).toHaveBeenCalledOnce();
        expect(viaKey.deps.setTrayStop).toHaveBeenLastCalledWith(null);

        const viaTray = fixture(true);
        await viaTray.gate.confirm("Bob", "@bob:example.org");
        viaTray.clickTray();
        expect(viaTray.target.endControl).toHaveBeenCalledWith("tray");
    });

    it("stops watching when control ends in the page", async () => {
        const { gate, stopKey, deps } = fixture(true);
        await gate.confirm("Bob", "@bob:example.org");
        gate.stopWatching();
        gate.stopWatching();
        expect(stopKey.unregister).toHaveBeenCalledOnce();
        expect(deps.setTrayStop).toHaveBeenLastCalledWith(null);
    });

    it("discards a confirmation from before the screen was locked", async () => {
        const answer = Promise.withResolvers<boolean>();
        const { gate, target, stopKey } = fixture(answer.promise);
        const confirming = gate.confirm("Bob", "@bob:example.org");
        gate.end("locked");
        answer.resolve(true);
        await expect(confirming).resolves.toBe(false);
        expect(target.arm).not.toHaveBeenCalled();
        expect(stopKey.register).not.toHaveBeenCalled();
    });

    it("treats a dialog that failed as a no", async () => {
        const { gate, target, deps } = fixture(true);
        vi.mocked(deps.confirm).mockRejectedValueOnce(new Error("no window"));
        expect(await gate.confirm("Bob", "@bob:example.org")).toBe(false);
        expect(target.arm).not.toHaveBeenCalled();
    });
});
