import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import path from "node:path";

/** How the launcher starts the app the next time. */
export interface LaunchTarget {
    /** The program to run, such as the AppImage. */
    exec: string;
    args: string[];
    env: Record<string, string>;
}

/** What someone who opened the app again asked for. */
export interface OpenRequest {
    /** The arguments, such as a link. */
    args: string[];
    workingDirectory: string;
}

/** The longest message taken from the launcher. A link in it can be long, but not this long. */
const MAX_REQUEST_BYTES = 256 * 1024;

const PROGRAM = "aether-launcher";

/** Write a file beside its place and then move it there, so that nobody finds half of it. */
async function replaceFile(file: string, content: Buffer | string, mode: number): Promise<void> {
    const wanted = Buffer.from(content);
    const existing = await readFile(file).catch(() => undefined);
    if (existing?.equals(wanted)) return;
    const partial = `${file}.${process.pid}.new`;
    await writeFile(partial, wanted, { mode });
    await chmod(partial, mode);
    await rename(partial, file);
}

/**
 * The app's side of its launcher: the small program that desktop entries on Linux (native/aether-launcher.c) and
 * shortcuts on Windows (native/aether-launcher-windows.c) run. It opens the app that is running, or else starts it and
 * covers its window with a picture of the last screen until the app is up.
 *
 * On Linux it lives in a folder of its own outside the app, because an AppImage takes a while to open and is one file.
 * On Windows it stays where the app is installed, and only its files are in that folder.
 */
export class Launcher {
    private server?: Server;
    private readonly covers = new Set<Socket>();
    private uncovered = false;
    private sharing: Promise<void> = Promise.resolve();

    /** Called when a launcher covers the window. */
    public onCover?: () => void;

    /** Called when someone clicks on a launcher's cover, with the place in pixels of the screen from its corner. */
    public onClick?: (x: number, y: number) => void;

    /**
     * @param folder - Where the launcher's files are, in the app's own data folder.
     * @param program - The launcher itself. It is in the folder once {@link install} is done, if left out.
     */
    public constructor(
        private readonly folder: string,
        public readonly program = path.join(folder, PROGRAM),
    ) {}

    /**
     * Put the launcher in place, or update it.
     * @param source - The launcher that the app came with.
     * @param target - How it starts the app from now on.
     */
    public async install(source: string, target: LaunchTarget): Promise<void> {
        const lines = [
            `exec=${target.exec}`,
            ...target.args.map((arg) => `arg=${arg}`),
            ...Object.entries(target.env).map(([name, value]) => `env=${name}=${value}`),
        ];
        if (lines.some((line) => line.includes("\n"))) throw new Error("The app's path has a line break in it");
        await mkdir(this.folder, { recursive: true, mode: 0o700 });
        await replaceFile(path.join(this.folder, "target"), lines.join("\n") + "\n", 0o600);
        await replaceFile(this.program, await readFile(source), 0o755);
    }

    /**
     * Listen to launchers.
     * @param open - Shows the window. False if it cannot be done from here, and the launcher should start the app a
     *     second time instead.
     */
    public async listen(open: (request: OpenRequest) => boolean): Promise<void> {
        await mkdir(this.folder, { recursive: true, mode: 0o700 });
        const windows = process.platform === "win32";
        // Windows has no sockets in folders. The name is another one each time, so that no other program can have it.
        const file = windows ? `\\\\.\\pipe\\aether-launcher-${randomUUID()}` : path.join(this.folder, "socket");
        // Only one app runs for each folder, so one that is still there is from an app that crashed.
        if (!windows) await rm(file, { force: true });
        const server = createServer((socket) => this.onConnection(socket, open));
        this.server = server;
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(file, resolve);
        });
        server.on("error", (e) => console.warn("Lost the launcher's socket", e));
        // The app does not stay open for it.
        server.unref();
        if (windows) await replaceFile(path.join(this.folder, "pipe"), file, 0o600);
        else await chmod(file, 0o600);
    }

    /** Whether a launcher covers the window right now. */
    public get isCovering(): boolean {
        return this.covers.size > 0;
    }

    /** Take the cover off the window: it now shows the app. */
    public uncover(): void {
        this.uncovered = true;
        // At once: Windows would otherwise wait a moment for the launcher to close its end.
        for (const cover of this.covers) cover.destroy();
        this.covers.clear();
    }

    /**
     * Give the launcher the key of the last screen's picture, or take it back.
     * @param inKeyring - Whether the app's own secrets are in the desktop's keyring, so that the key can be too. The
     *     launcher otherwise only has it until the computer restarts.
     */
    public async shareKey(key: Buffer | undefined, inKeyring = false): Promise<void> {
        // One at a time, so that a key given after another was taken back is the one that stays.
        this.sharing = this.sharing
            .then(async () => {
                if (!key && inKeyring) await writeFile(this.forgetFile, "", { mode: 0o600 });
                const option = (key ? "--keep-key" : "--forget-key") + (inKeyring ? "-in-keyring" : "");
                const done = await this.runProgram(option, key);
                // A new key in the keyring takes the place of the one there.
                if (done && inKeyring) await rm(this.forgetFile, { force: true });
            })
            .catch((e) => console.warn("Could not share the last screen's key", e));
        await this.sharing;
    }

    /** Take the key back that could not be before, such as because the keyring was locked. */
    public async finishForgetting(): Promise<void> {
        const unfinished = await stat(this.forgetFile).then(
            () => true,
            () => false,
        );
        if (unfinished) await this.shareKey(undefined, true);
    }

    /** There while the keyring may still hold a key that was taken back. */
    private get forgetFile(): string {
        return path.join(this.folder, "forget-key");
    }

    /** Run the launcher. False if it could not do what it was asked. */
    private runProgram(option: string, input?: Buffer): Promise<boolean> {
        return new Promise((resolve) => {
            const child = spawn(this.program, [option], {
                stdio: ["pipe", "ignore", "ignore"],
                // For the Windows one, which is not in the folder itself.
                env: { ...process.env, AETHER_LAUNCHER_FOLDER: this.folder },
            });
            // It may not be there, such as in a package without it. Then it has no key either.
            child.on("error", () => resolve(true));
            child.on("exit", (code) => resolve(code === 0));
            child.stdin.on("error", () => {});
            child.stdin.end(input ?? "");
        });
    }

    public close(): void {
        this.uncover();
        this.server?.close();
    }

    private onConnection(socket: Socket, open: (request: OpenRequest) => boolean): void {
        let received = Buffer.alloc(0);
        socket.on("error", () => {});
        socket.on("close", () => this.covers.delete(socket));
        const onData = (data: Buffer): void => {
            received = Buffer.concat([received, data]);
            if (received.length > MAX_REQUEST_BYTES) {
                socket.destroy();
                return;
            }
            // Every string of the message ends with a zero byte, and an empty string ends the message.
            const end = received.indexOf("\0\0");
            if (end < 0) return;
            const [action, workingDirectory, ...args] = received.toString("utf8", 0, end).split("\0");
            received = received.subarray(end + 2);
            if (this.covers.has(socket)) {
                // Clicks are all that a cover has to say after this.
                const [x, y] = [Number(workingDirectory), Number(args[0])];
                if (action === "click" && Number.isInteger(x) && Number.isInteger(y)) this.onClick?.(x, y);
                onData(Buffer.alloc(0));
                return;
            }
            if (action !== "cover") socket.off("data", onData);
            if (action === "cover") {
                if (this.uncovered) {
                    socket.end();
                } else {
                    this.covers.add(socket);
                    this.onCover?.();
                    // Clicks from before the app could be reached come right behind.
                    onData(Buffer.alloc(0));
                }
            } else if (action === "open") {
                socket.end(open({ args, workingDirectory }) ? "ok" : "no");
            } else {
                socket.destroy();
            }
        };
        socket.on("data", onData);
    }
}
