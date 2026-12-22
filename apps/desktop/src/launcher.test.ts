import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Launcher } from "./launcher.js";

describe.runIf(process.platform === "linux")("Launcher", () => {
    let folder: string;
    let launcher: Launcher;

    beforeEach(async () => {
        folder = path.join(await mkdtemp(path.join(tmpdir(), "launcher-")), "launcher");
        launcher = new Launcher(folder);
    });

    afterEach(async () => {
        launcher.close();
        await rm(path.dirname(folder), { recursive: true, force: true });
    });

    const send = async (...strings: string[]): Promise<Socket> => {
        const socket = connect(path.join(folder, "socket"));
        await new Promise((resolve) => socket.once("connect", resolve));
        socket.write(strings.map((text) => `${text}\0`).join("") + "\0");
        return socket;
    };
    const answer = async (socket: Socket): Promise<string> => {
        let text = "";
        for await (const data of socket) text += data;
        return text;
    };

    it("writes down how to start the app, beside the program", async () => {
        const source = path.join(path.dirname(folder), "source");
        await writeFile(source, "program");
        await launcher.install(source, { exec: "/opt/A B.AppImage", args: ["--one"], env: { NAME: "a=b" } });
        await expect(readFile(path.join(folder, "target"), "utf8")).resolves.toBe(
            "exec=/opt/A B.AppImage\narg=--one\nenv=NAME=a=b\n",
        );
        await expect(readFile(launcher.program, "utf8")).resolves.toBe("program");
        expect((await stat(launcher.program)).mode & 0o777).toBe(0o755);
        await expect(launcher.install(source, { exec: "/opt/a\nenv=X=1", args: [], env: {} })).rejects.toThrow(
            "line break",
        );
    });

    it("opens the app for a launcher, or tells it that it cannot", async () => {
        const open = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
        await launcher.listen(open);
        await expect(answer(await send("open", "/home", "matrix:r/a:b", "ç"))).resolves.toBe("ok");
        expect(open).toHaveBeenCalledWith({ workingDirectory: "/home", args: ["matrix:r/a:b", "ç"] });
        await expect(answer(await send("open", "/"))).resolves.toBe("no");
        await expect(answer(await send("other", "/"))).resolves.toBe("");
        expect(open).toHaveBeenCalledTimes(2);
    });

    it("keeps a cover until the app's window shows the app", async () => {
        await launcher.listen(() => true);
        const onCover = vi.fn();
        launcher.onCover = onCover;
        const cover = await send("cover");
        const gone = vi.fn();
        cover.on("close", gone).resume();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(gone).not.toHaveBeenCalled();
        expect(launcher.isCovering).toBe(true);
        expect(onCover).toHaveBeenCalledTimes(1);
        launcher.uncover();
        expect(launcher.isCovering).toBe(false);
        await vi.waitFor(() => expect(gone).toHaveBeenCalled());
        // One that comes too late is not wanted.
        await expect(answer(await send("cover"))).resolves.toBe("");
        expect(onCover).toHaveBeenCalledTimes(1);
    });

    it("passes clicks on a cover on, but none from others", async () => {
        const onClick = vi.fn();
        launcher.onClick = onClick;
        await launcher.listen(() => true);
        const cover = await send("cover");
        const message = (...strings: string[]): string => strings.map((text) => `${text}\0`).join("") + "\0";
        const [half, rest] = [message("click", "5", "6").slice(0, 7), message("click", "5", "6").slice(7)];
        cover.write(message("click", "12", "34") + half);
        await vi.waitFor(() => expect(onClick).toHaveBeenCalledExactlyOnceWith(12, 34));
        cover.write(rest + message("click", "x", "1") + message("open", "/") + message("click", "7", "8"));
        await vi.waitFor(() => expect(onClick).toHaveBeenCalledTimes(3));
        expect(onClick.mock.calls).toEqual([
            [12, 34],
            [5, 6],
            [7, 8],
        ]);
        expect(launcher.isCovering).toBe(true);

        await expect(answer(await send("click", "1", "2"))).resolves.toBe("");
        expect(onClick).toHaveBeenCalledTimes(3);
        cover.destroy();
    });

    it("takes the place of an app that crashed", async () => {
        await mkdir(folder);
        await writeFile(path.join(folder, "socket"), "");
        await launcher.listen(() => true);
        await expect(answer(await send("open", "/"))).resolves.toBe("ok");
    });

    it("takes the key back again later when the keyring was locked", async () => {
        await mkdir(folder);
        const log = path.join(folder, "log");
        const program = (exitCode: number): Promise<void> =>
            writeFile(launcher.program, `#!/bin/sh\necho "$1 $(cat)" >> "${log}"\nexit ${exitCode}\n`, { mode: 0o755 });
        const asked = async (): Promise<string[]> => (await readFile(log, "utf8")).trim().split("\n");

        await program(1);
        await Promise.all([launcher.shareKey(Buffer.from("key"), true), launcher.shareKey(undefined, true)]);
        await expect(asked()).resolves.toEqual(["--keep-key-in-keyring key", "--forget-key-in-keyring"]);

        await program(0);
        // Such as after the app was started again.
        launcher = new Launcher(folder);
        await launcher.finishForgetting();
        await launcher.finishForgetting();
        await expect(asked()).resolves.toHaveLength(3);
    });

    describe("the program", () => {
        const build = (): boolean => {
            try {
                const source = path.resolve(import.meta.dirname, "../native/aether-launcher.c");
                execFileSync("cc", ["-O1", source, "-ldl", "-lm", "-o", launcher.program], { stdio: "pipe" });
                return true;
            } catch (e) {
                // Without a compiler or the headers of X11 there is nothing to test, but broken code must not pass.
                const output = String((e as { stderr?: Buffer }).stderr ?? "");
                if ((e as NodeJS.ErrnoException).code === "ENOENT" || output.includes("X11/")) return false;
                throw e;
            }
        };
        const run = async (args: string[], env: NodeJS.ProcessEnv = {}): Promise<number | null> => {
            const child = spawn(launcher.program, args, { env: { PATH: process.env.PATH, ...env }, stdio: "ignore" });
            return new Promise((resolve) => child.once("exit", resolve));
        };

        beforeEach(async (context) => {
            await mkdir(folder);
            if (!build()) context.skip();
        });

        it("opens the app that is running", async () => {
            const open = vi.fn(() => true);
            await launcher.listen(open);
            await expect(run(["aether://room"])).resolves.toBe(0);
            expect(open).toHaveBeenCalledWith({ workingDirectory: process.cwd(), args: ["aether://room"] });
        });

        it("starts the app as it was written down when none is running or that one cannot open", async () => {
            const result = path.join(folder, "result");
            const script = `echo "$FROM_TARGET $*" > "${result}"`;
            const target = ["exec=/bin/sh", "arg=-c", `arg=${script}`, "arg=sh", "env=FROM_TARGET=yes", ""].join("\n");
            await writeFile(path.join(folder, "target"), target);
            const started = async (args: string[], expected: string): Promise<void> => {
                await rm(result, { force: true });
                await expect(run(args)).resolves.toBe(0);
                await vi.waitFor(async () => expect(await readFile(result, "utf8")).toBe(`yes ${expected}\n`));
            };
            await started(["matrix:r/a:b"], "matrix:r/a:b");
            const open = vi.fn(() => false);
            await launcher.listen(open);
            await started(["one", "two"], "one two");
            // A switch is for the app itself, such as another profile.
            await started(["--profile", "x"], "--profile x");
            expect(open).toHaveBeenCalledTimes(1);
        });
    });
});
