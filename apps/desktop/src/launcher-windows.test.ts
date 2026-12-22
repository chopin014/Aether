import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { encodePicture, type PicturePlace } from "./last-screen.js";
import { Launcher } from "./launcher.js";

const WIDTH = 320;
const HEIGHT = 200;

/** The Windows program, native/aether-launcher-windows.c. The app's side is tested in launcher.test.ts. */
describe.runIf(process.platform === "win32")("Windows launcher", () => {
    let built: string;
    let program: string;
    let folder: string;
    let launcher: Launcher;
    const children: ChildProcess[] = [];

    beforeAll(async () => {
        built = await mkdtemp(path.join(tmpdir(), "launcher-program-"));
        program = path.join(built, "aether-launcher.exe");
        const source = path.resolve(import.meta.dirname, "../native/aether-launcher-windows.c");
        const libraries = ["bcrypt", "crypt32", "dwmapi", "gdi32", "user32"].map((name) => `-l${name}`);
        const options = ["-O1", "-D_CRT_SECURE_NO_WARNINGS", "-Wl,/SUBSYSTEM:WINDOWS"];
        execFileSync("clang", [...options, source, ...libraries, "-o", program], { stdio: "inherit" });
    }, 60_000);

    afterAll(() => rm(built, { recursive: true, force: true }));

    beforeEach(async () => {
        folder = path.join(await mkdtemp(path.join(tmpdir(), "launcher ç ")), "launcher");
        await mkdir(folder);
        launcher = new Launcher(folder, program);
    });

    afterEach(async () => {
        launcher.close();
        for (const child of children.splice(0)) child.kill();
        // Its folder cannot be removed while the app's stand-in runs in it.
        const app = await readFile(path.join(folder, "pid"), "utf8").catch(() => undefined);
        try {
            if (app) process.kill(Number(app));
        } catch {
            // It ended by itself.
        }
        await rm(path.dirname(folder), { recursive: true, force: true, maxRetries: 5 });
    });

    const start = (...args: string[]): Promise<number | null> => {
        const child = spawn(program, args, { env: { ...process.env, AETHER_LAUNCHER_FOLDER: folder }, cwd: folder });
        children.push(child);
        return new Promise((resolve) => child.once("exit", resolve));
    };
    /** Stand in for the app with a script, which writes its arguments down and then stays for a while. */
    const makeApp = async (staysMs: number): Promise<{ script: string; result: string }> => {
        const [script, result] = [path.join(folder, "app.mjs"), path.join(folder, "result")];
        await writeFile(path.join(folder, "target"), `exec=${process.execPath}\n`);
        await writeFile(
            script,
            `import { writeFileSync } from "node:fs";
            writeFileSync(${JSON.stringify(path.join(folder, "pid"))}, String(process.pid));
            writeFileSync(${JSON.stringify(result)}, JSON.stringify(process.argv.slice(2)));
            setTimeout(() => {}, ${staysMs});`,
        );
        return { script, result };
    };
    const keepPicture = async (key: Buffer, place: PicturePlace): Promise<void> => {
        const picture = encodePicture(new Uint8Array(WIDTH * HEIGHT * 4).fill(0x80), WIDTH, HEIGHT, place);
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        const content = Buffer.concat([cipher.update(picture), cipher.final()]);
        await writeFile(path.join(folder, "..", "last-screen"), Buffer.concat([iv, cipher.getAuthTag(), content]));
    };

    it("opens the app that is running", async () => {
        const open = vi.fn(() => true);
        await launcher.listen(open);
        await expect(start("matrix:r/a:b", "ç ã")).resolves.toBe(0);
        expect(open).toHaveBeenCalledExactlyOnceWith({ workingDirectory: folder, args: ["matrix:r/a:b", "ç ã"] });
    });

    it("starts the app with its arguments when none is running or that one cannot open", async () => {
        const { script, result } = await makeApp(0);
        const started = async (args: string[]): Promise<void> => {
            await rm(result, { force: true });
            await expect(start(script, ...args)).resolves.toBe(0);
            await vi.waitFor(async () => expect(JSON.parse(await readFile(result, "utf8"))).toEqual(args), 5000);
        };
        await started(["matrix:r/a:b", 'a "b" \\', ""]);
        // The name of a pipe that is gone, as after a crash.
        await writeFile(path.join(folder, "pipe"), "\\\\.\\pipe\\aether-launcher-gone");
        await started(["one"]);
        const open = vi.fn(() => false);
        await launcher.listen(open);
        await started(["two"]);
        expect(open).toHaveBeenCalledTimes(1);
        await started(["--profile", "x"]);
        expect(open).toHaveBeenCalledTimes(1);
    });

    it("covers the window with the last screen until the app's window shows the app", async () => {
        const { script } = await makeApp(20_000);
        const key = randomBytes(32);
        await launcher.shareKey(key);
        await expect(readFile(path.join(folder, "key"))).resolves.not.toContain(key);
        await keepPicture(key, { maximized: false, x: 10, y: 20 });

        const ended = start(script);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await launcher.listen(() => true);
        await vi.waitFor(() => expect(launcher.isCovering).toBe(true), 5000);
        const over = vi.fn();
        void ended.then(over);
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(over).not.toHaveBeenCalled();
        const uncovered = Date.now();
        launcher.uncover();
        await expect(ended).resolves.toBe(0);
        expect(Date.now() - uncovered).toBeLessThan(500);
    }, 15_000);

    it.each([
        ["the key was taken back", { maximized: false, x: 10, y: 20 }, true],
        ["the window's place is not on a screen", { maximized: false, x: 30_000, y: 20 }, false],
        ["the screen has another size than the maximized window", { maximized: true, x: 0, y: 0 }, false],
    ])(
        "only starts the app when %s",
        async (_why, place, forget) => {
            const { script, result } = await makeApp(20_000);
            const key = randomBytes(32);
            await launcher.shareKey(key);
            await keepPicture(key, place);
            if (forget) await launcher.shareKey(undefined);
            // It would stay as long as the app if it covered the window.
            await expect(start(script)).resolves.toBe(0);
            await vi.waitFor(async () => expect(await readFile(result, "utf8")).toBe("[]"), 5000);
        },
        10_000,
    );
});
