import { clipboard, ipcMain, type WebContents } from "electron";
import type { RemotePlayClipboardValue } from "shared-types";

const INTERVAL_MS = 500;
// Leave room for Olm, the event envelope and JSON escaping in a to-device message.
const MAX_BYTES = 16_384;
const fits = (text: string): boolean =>
    text.length <= MAX_BYTES && Buffer.byteLength(JSON.stringify(text)) <= MAX_BYTES + 2;
const valueOf = (text: string): RemotePlayClipboardValue => (fits(text) ? { text } : { tooLarge: true });

interface Access {
    readonly role: "host" | "guest";
    received?: string;
}

/** Local clipboard access for opted-in sessions, with one watcher even when hosting several guests. */
export class RemotePlayClipboard {
    private readonly access = new Map<string, Access>();
    private timer?: ReturnType<typeof setInterval>;
    private watching = 0;
    private polling = false;
    private lastText?: string;
    private writing?: Promise<boolean>;

    public constructor(
        private readonly system: Pick<typeof clipboard, "readText" | "writeText">,
        private readonly changed: (id: string, value: RemotePlayClipboardValue) => void,
    ) {}

    public setAccess(id: unknown, role: unknown): void {
        if (typeof id !== "string" || id.length === 0 || id.length > 64) return;
        if (role === null) this.access.delete(id);
        else if (role === "host" || role === "guest") {
            if (this.access.get(id)?.role !== role) this.access.set(id, { role });
        } else return;
        if ([...this.access.values()].some((access) => access.role === "host")) {
            if (!this.timer) {
                this.timer = setInterval(() => void this.poll(), INTERVAL_MS);
                void this.poll();
            }
        } else {
            this.stopPolling();
        }
    }

    /** Reads only for a guest who opted in. Hosts get changes from the watcher. */
    public async read(id: unknown): Promise<RemotePlayClipboardValue | null> {
        if (typeof id !== "string") return null;
        const access = this.access.get(id);
        if (access?.role !== "guest" || this.writing) return null;
        const version = this.watching;
        const text = await this.system.readText();
        if (this.access.get(id) !== access || version !== this.watching || this.writing || access.received === text) {
            return null;
        }
        access.received = undefined;
        return valueOf(text);
    }

    /** Writes text for a currently enabled session without sending it back through the watcher. */
    public async write(id: unknown, text: unknown): Promise<boolean> {
        if (typeof id !== "string" || typeof text !== "string" || !fits(text)) return false;
        const access = this.access.get(id);
        if (!access) return false;
        const write = (this.writing ?? Promise.resolve())
            .then(async () => {
                // An earlier write may have been in flight when this session withdrew access.
                if (this.access.get(id) !== access) return false;
                this.watching++;
                await this.system.writeText(text);
                // The operating system can change line endings when it stores text.
                const written = await this.system.readText().catch(() => text);
                if (this.timer) this.lastText = written;
                for (const session of this.access.values()) if (session.role === "guest") session.received = written;
                return true;
            })
            .catch(() => false);
        this.writing = write;
        try {
            return await write;
        } finally {
            if (this.writing === write) this.writing = undefined;
        }
    }

    private async poll(): Promise<void> {
        if (this.polling || this.writing) return;
        this.polling = true;
        const hosts = [...this.access].filter(([, access]) => access.role === "host");
        const version = this.watching;
        try {
            const text = await this.system.readText();
            if (!this.timer || this.writing || version !== this.watching) return;
            const before = this.lastText;
            this.lastText = text;
            if (before === undefined || text === before || text === "") return;
            const value = valueOf(text);
            for (const [id, access] of hosts) if (this.access.get(id) === access) this.changed(id, value);
        } catch {
            // The clipboard may be temporarily unavailable. Poll again on the next tick.
        } finally {
            this.polling = false;
        }
    }

    private stopPolling(): void {
        if (this.timer) this.watching++;
        clearInterval(this.timer);
        this.timer = undefined;
        this.lastText = undefined;
    }

    public stop(): void {
        this.access.clear();
        this.stopPolling();
    }
}

/** Exposes only text clipboard operations to the trusted main frame. */
export function setupRemotePlayClipboard(owner: WebContents): void {
    const remote = new RemotePlayClipboard(clipboard, (id, value) => {
        if (!owner.isDestroyed()) owner.send("aether:remote-play-clipboard-changed", id, value);
    });
    const fromOwner = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
        event.sender === owner && event.senderFrame === owner.mainFrame;
    ipcMain.removeAllListeners("aether:remote-play-clipboard-access");
    ipcMain.on("aether:remote-play-clipboard-access", (event, id: unknown, role: unknown) => {
        if (fromOwner(event)) remote.setAccess(id, role);
    });
    ipcMain.removeHandler("aether:remote-play-read-clipboard");
    ipcMain.handle("aether:remote-play-read-clipboard", (event, id: unknown) =>
        fromOwner(event) ? remote.read(id) : null,
    );
    ipcMain.removeHandler("aether:remote-play-write-clipboard");
    ipcMain.handle("aether:remote-play-write-clipboard", (event, id: unknown, text: unknown) =>
        fromOwner(event) ? remote.write(id, text) : false,
    );
    const stop = (): void => remote.stop();
    owner.on("did-start-loading", stop);
    owner.on("render-process-gone", stop);
    owner.once("destroyed", stop);
}
