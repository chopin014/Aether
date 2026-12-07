/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { chmod, mkdir, unlink } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import path from "node:path";

/** Opcodes of the Discord RPC IPC framing: `int32 LE opcode, int32 LE length, UTF-8 JSON`. */
export const Op = { Handshake: 0, Frame: 1, Close: 2, Ping: 3, Pong: 4 } as const;

/** Largest frame we accept. Discord allows 3 MiB; Rich Presence payloads are a few hundred bytes. */
const MAX_FRAME = 64 * 1024;
const MAX_CONNECTIONS = 32;
/** Replies waiting for a client that does not read them; past this the client is cut off rather than buffered. */
const MAX_PENDING_OUTPUT = 1024 * 1024;
/** A connection that has not said who it is by then is closed, so idle connections cannot use up the slots. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
/** How long a closed connection gets to read the close frame before it is cut off. */
const CLOSE_GRACE_MS = 1000;

/** A Rich Presence activity after validation; Discord's field names and limits. */
export interface RichPresenceActivity {
    clientId: string;
    pid?: number;
    type: 0 | 2 | 3 | 5;
    name?: string;
    details?: string;
    state?: string;
    startedAt?: number;
    endsAt?: number;
    largeText?: string;
    smallText?: string;
    party?: { id?: string; size?: number; max?: number };
    buttons?: { label: string; url: string }[];
    /** The game offered a join secret (never forwarded; it means "people can ask to join"). */
    joinable?: boolean;
    instance?: boolean;
}

/** Events the server raises; `activity: null` clears that connection's activity. */
export interface RichPresenceEvents {
    onActivity(connectionId: number, activity: RichPresenceActivity | null): void;
}

/** Encode one frame. */
export function encodeFrame(op: number, payload: unknown): Buffer {
    const json = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.alloc(8);
    header.writeInt32LE(op, 0);
    header.writeInt32LE(json.length, 4);
    return Buffer.concat([header, json]);
}

function str(value: unknown, min: number, max: number): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed.length >= min && trimmed.length <= max ? trimmed : undefined;
}

/** Seconds or milliseconds since the epoch → milliseconds (games send either). */
function toMs(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
    return value < 1e12 ? value * 1000 : value;
}

/**
 * Validate a `SET_ACTIVITY` activity against Discord's schema limits. Unknown fields are dropped; Discord asset keys
 * are dropped (fetching them would leak viewers' IPs to Discord), only their hover texts are kept.
 */
export function parseActivity(clientId: string, pid: unknown, raw: unknown): RichPresenceActivity | null {
    if (!raw || typeof raw !== "object") return null;
    const a = raw as Record<string, unknown>;
    const type = a.type === 2 || a.type === 3 || a.type === 5 ? a.type : 0;
    const timestamps = (a.timestamps ?? {}) as Record<string, unknown>;
    const assets = (a.assets ?? {}) as Record<string, unknown>;
    const party = (a.party ?? {}) as Record<string, unknown>;
    const secrets = (a.secrets ?? {}) as Record<string, unknown>;
    const size = Array.isArray(party.size) ? party.size : [];
    const buttons = Array.isArray(a.buttons)
        ? a.buttons
              .slice(0, 2)
              .map((b) => {
                  const button = (b ?? {}) as Record<string, unknown>;
                  const label = str(button.label, 1, 32);
                  const url = str(button.url, 1, 512);
                  return label && url && /^https?:\/\//i.test(url) ? { label, url } : null;
              })
              .filter((b): b is { label: string; url: string } => b !== null)
        : [];
    const activity: RichPresenceActivity = {
        clientId,
        type,
        ...(typeof pid === "number" && pid > 0 ? { pid } : {}),
    };
    const name = str(a.name, 1, 128);
    const details = str(a.details, 2, 128);
    const state = str(a.state, 2, 128);
    if (name) activity.name = name;
    if (details) activity.details = details;
    if (state) activity.state = state;
    const start = toMs(timestamps.start);
    const end = toMs(timestamps.end);
    if (start) activity.startedAt = start;
    if (end) activity.endsAt = end;
    const largeText = str(assets.large_text, 2, 128);
    const smallText = str(assets.small_text, 2, 128);
    if (largeText) activity.largeText = largeText;
    if (smallText) activity.smallText = smallText;
    const current = typeof size[0] === "number" ? size[0] : undefined;
    const max = typeof size[1] === "number" ? size[1] : undefined;
    if (typeof party.id === "string" || current !== undefined) {
        activity.party = {
            ...(typeof party.id === "string" ? { id: party.id.slice(0, 128) } : {}),
            ...(current !== undefined && current >= 0 ? { size: current } : {}),
            ...(max !== undefined && max > 0 ? { max } : {}),
        };
    }
    // Discord does not allow buttons together with join secrets; keep the same rule.
    if (typeof secrets.join === "string" && secrets.join.length >= 2) activity.joinable = true;
    else if (buttons.length > 0) activity.buttons = buttons;
    if (a.instance === true) activity.instance = true;
    return activity;
}

/** Folders games look in for `discord-ipc-N`: the runtime dir, plus Discord's Flatpak and Snap folders there. */
export function socketDirectories(env: NodeJS.ProcessEnv = process.env): string[] {
    const base = env.XDG_RUNTIME_DIR || env.TMPDIR || env.TMP || env.TEMP || "/tmp";
    if (!env.XDG_RUNTIME_DIR) return [base];
    return [base, path.join(base, "app", "com.discordapp.Discord"), path.join(base, "snap.discord")];
}

/** Whether something already answers on the socket path. */
function inUse(socketPath: string): Promise<boolean> {
    return new Promise((resolve) => {
        const probe = connect(socketPath);
        const done = (value: boolean): void => {
            probe.destroy();
            resolve(value);
        };
        probe.once("connect", () => done(true));
        probe.once("error", () => done(false));
        setTimeout(() => done(false), 1000).unref();
    });
}

/**
 * Local Rich Presence endpoint speaking Discord's IPC protocol, so games already integrated with Discord show their
 * Rich Presence in Aether with no changes. Takes the first free `discord-ipc-0…9` (Discord keeps 0 when it runs).
 */
export class RichPresenceServer {
    private readonly servers: Server[] = [];
    private readonly sockets = new Set<Socket>();
    private nextId = 1;
    public readonly paths: string[] = [];

    public constructor(
        private readonly events: RichPresenceEvents,
        private readonly options: { handshakeTimeoutMs?: number } = {},
    ) {}

    public async start(): Promise<void> {
        if (process.platform === "win32") {
            for (let n = 0; n < 10; n++) {
                const socketPath = `\\\\?\\pipe\\discord-ipc-${n}`;
                if (await inUse(socketPath)) continue;
                await this.listen(socketPath);
                return;
            }
            return;
        }
        for (const dir of socketDirectories()) {
            if (dir !== socketDirectories()[0])
                await mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => undefined);
            for (let n = 0; n < 10; n++) {
                const socketPath = path.join(dir, `discord-ipc-${n}`);
                if (await inUse(socketPath)) continue;
                await unlink(socketPath).catch(() => undefined);
                if (
                    await this.listen(socketPath).then(
                        () => true,
                        () => false,
                    )
                ) {
                    await chmod(socketPath, 0o600).catch(() => undefined);
                    break;
                }
            }
        }
    }

    public async stop(): Promise<void> {
        for (const socket of this.sockets) socket.destroy();
        await Promise.all(this.servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
        if (process.platform !== "win32") await Promise.all(this.paths.map((p) => unlink(p).catch(() => undefined)));
        this.servers.length = 0;
        this.paths.length = 0;
    }

    private listen(socketPath: string): Promise<void> {
        return new Promise((resolve, reject) => {
            const server = createServer((socket) => this.accept(socket));
            server.maxConnections = MAX_CONNECTIONS;
            server.once("error", reject);
            server.listen(socketPath, () => {
                server.off("error", reject);
                server.on("error", () => undefined);
                this.servers.push(server);
                this.paths.push(socketPath);
                resolve();
            });
        });
    }

    private accept(socket: Socket): void {
        const id = this.nextId++;
        this.sockets.add(socket);
        let buffer = Buffer.alloc(0);
        let clientId: string | undefined;
        let hasActivity = false;
        let closed = false;

        const send = (op: number, payload: unknown): void => {
            if (socket.destroyed) return;
            // A client that keeps asking (pings) without reading would otherwise make us hold every reply.
            if (socket.writableLength > MAX_PENDING_OUTPUT) return void socket.destroy();
            socket.write(encodeFrame(op, payload));
        };
        const close = (code: number, message: string): void => {
            if (closed) return;
            closed = true;
            send(Op.Close, { code, message });
            socket.end();
            setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref();
        };
        const handshakeTimer = setTimeout(
            () => clientId === undefined && close(1003, "no handshake"),
            this.options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS,
        );
        handshakeTimer.unref();

        socket.on("data", (chunk: Buffer) => {
            // Nothing more is read from a connection being closed.
            if (closed) return;
            buffer = Buffer.concat([buffer, chunk]);
            while (buffer.length >= 8) {
                const op = buffer.readInt32LE(0);
                const length = buffer.readInt32LE(4);
                if (length < 0 || length > MAX_FRAME) return close(1003, "message too large");
                if (buffer.length < 8 + length) return;
                const body = buffer.subarray(8, 8 + length).toString("utf8");
                buffer = buffer.subarray(8 + length);
                let parsed: unknown;
                try {
                    parsed = JSON.parse(body || "{}");
                } catch {
                    return close(1003, "protocol error");
                }
                // Every message is a JSON object; `null`, numbers and lists would otherwise throw below.
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                    return close(1003, "protocol error");
                const message = parsed as Record<string, unknown>;
                if (op === Op.Ping) {
                    send(Op.Pong, message);
                } else if (op === Op.Close) {
                    closed = true;
                    return void socket.end();
                } else if (op === Op.Handshake) {
                    const handshakeId = str(message.client_id, 1, 64);
                    if (clientId !== undefined || !handshakeId) return close(1003, "bad handshake");
                    clientId = handshakeId;
                    clearTimeout(handshakeTimer);
                    send(Op.Frame, {
                        cmd: "DISPATCH",
                        evt: "READY",
                        nonce: null,
                        data: {
                            v: 1,
                            config: {
                                cdn_host: "cdn.discordapp.com",
                                api_endpoint: "//discord.com/api",
                                environment: "production",
                            },
                            user: {
                                id: "0",
                                username: "aether",
                                discriminator: "0",
                                global_name: "Aether",
                                avatar: null,
                                bot: false,
                            },
                        },
                    });
                } else if (op === Op.Frame) {
                    if (clientId === undefined) return close(1003, "did not handshake");
                    this.command(id, clientId, message, send, (set) => (hasActivity = set));
                } else {
                    return close(1003, "unknown opcode");
                }
            }
        });
        const cleanup = (): void => {
            clearTimeout(handshakeTimer);
            this.sockets.delete(socket);
            if (hasActivity) this.events.onActivity(id, null);
            hasActivity = false;
        };
        socket.on("close", cleanup);
        socket.on("error", () => socket.destroy());
    }

    private command(
        id: number,
        clientId: string,
        message: Record<string, unknown>,
        send: (op: number, payload: unknown) => void,
        mark: (hasActivity: boolean) => void,
    ): void {
        const cmd = message.cmd;
        const nonce = message.nonce ?? null;
        const args = (message.args ?? {}) as Record<string, unknown>;
        if (cmd === "SET_ACTIVITY") {
            const activity = args.activity == null ? null : parseActivity(clientId, args.pid, args.activity);
            if (args.activity != null && activity === null) {
                send(Op.Frame, { cmd, evt: "ERROR", nonce, data: { code: 4000, message: "Invalid activity" } });
                return;
            }
            mark(activity !== null);
            this.events.onActivity(id, activity);
            send(Op.Frame, { cmd, evt: null, nonce, data: args.activity ?? null });
        } else if (cmd === "SUBSCRIBE" || cmd === "UNSUBSCRIBE") {
            send(Op.Frame, { cmd, evt: null, nonce, data: { evt: message.evt ?? null } });
        } else {
            send(Op.Frame, {
                cmd,
                evt: "ERROR",
                nonce,
                data: { code: 4000, message: `Unsupported command ${String(cmd)}` },
            });
        }
    }
}
