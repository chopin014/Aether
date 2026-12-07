/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdtemp, rm, stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encodeFrame, Op, parseActivity, RichPresenceServer, socketDirectories } from "./RichPresenceServer.js";

/** Read frames from a client socket. */
function reader(socket: Socket): () => Promise<{ op: number; data: Record<string, unknown> }> {
    let buffer = Buffer.alloc(0);
    const waiting: ((frame: { op: number; data: Record<string, unknown> }) => void)[] = [];
    const frames: { op: number; data: Record<string, unknown> }[] = [];
    socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 8 && buffer.length >= 8 + buffer.readInt32LE(4)) {
            const length = buffer.readInt32LE(4);
            const frame = { op: buffer.readInt32LE(0), data: JSON.parse(buffer.subarray(8, 8 + length).toString()) };
            buffer = buffer.subarray(8 + length);
            const w = waiting.shift();
            if (w) w(frame);
            else frames.push(frame);
        }
    });
    return () => (frames.length ? Promise.resolve(frames.shift()!) : new Promise((r) => waiting.push(r)));
}

describe("parseActivity", () => {
    it("keeps Discord's fields within limits and drops asset keys", () => {
        expect(
            parseActivity("123", 42, {
                details: "Ranked",
                state: "In queue",
                timestamps: { start: 1_700_000_000 },
                assets: { large_image: "map_ascent", large_text: "Ascent" },
                party: { id: "p1", size: [2, 5] },
                buttons: [
                    { label: "Watch", url: "https://example.org" },
                    { label: "Bad", url: "javascript:alert(1)" },
                ],
                unknown: true,
            }),
        ).toEqual({
            clientId: "123",
            pid: 42,
            type: 0,
            details: "Ranked",
            state: "In queue",
            startedAt: 1_700_000_000_000,
            largeText: "Ascent",
            party: { id: "p1", size: 2, max: 5 },
            buttons: [{ label: "Watch", url: "https://example.org" }],
        });
    });

    it("treats a join secret as joinable and never keeps buttons with it", () => {
        const a = parseActivity("1", undefined, {
            secrets: { join: "abc" },
            buttons: [{ label: "x", url: "https://x" }],
        });
        expect(a).toMatchObject({ joinable: true });
        expect(a?.buttons).toBeUndefined();
    });

    it("drops too-short or too-long text", () => {
        expect(parseActivity("1", 1, { details: "x", state: "y".repeat(200) })).toEqual({
            clientId: "1",
            pid: 1,
            type: 0,
        });
    });
});

describe("socketDirectories", () => {
    it("adds Discord's Flatpak and Snap folders under the runtime dir", () => {
        expect(socketDirectories({ XDG_RUNTIME_DIR: "/run/user/1000" })).toEqual([
            "/run/user/1000",
            "/run/user/1000/app/com.discordapp.Discord",
            "/run/user/1000/snap.discord",
        ]);
        expect(socketDirectories({ TMPDIR: "/var/tmp" })).toEqual(["/var/tmp"]);
    });
});

describe.skipIf(process.platform === "win32")("RichPresenceServer", () => {
    let runtime: string;
    let server: RichPresenceServer;
    const onActivity = vi.fn();
    const saved = process.env.XDG_RUNTIME_DIR;

    beforeEach(async () => {
        runtime = await mkdtemp(path.join(tmpdir(), "aether-rp-"));
        process.env.XDG_RUNTIME_DIR = runtime;
        onActivity.mockReset();
        server = new RichPresenceServer({ onActivity });
        await server.start();
    });
    afterEach(async () => {
        await server.stop();
        process.env.XDG_RUNTIME_DIR = saved;
        await rm(runtime, { recursive: true, force: true });
    });

    it("listens on discord-ipc-0 in the runtime dir and Discord's sandbox folders, owner-only", async () => {
        expect(server.paths).toEqual([
            path.join(runtime, "discord-ipc-0"),
            path.join(runtime, "app", "com.discordapp.Discord", "discord-ipc-0"),
            path.join(runtime, "snap.discord", "discord-ipc-0"),
        ]);
        expect((await stat(server.paths[0])).mode & 0o777).toBe(0o600);
    });

    it("answers the handshake, stores SET_ACTIVITY and clears it when the game disconnects", async () => {
        const socket = connect(server.paths[0]);
        const next = reader(socket);
        socket.write(encodeFrame(Op.Handshake, { v: 1, client_id: "383226320970055681" }));
        expect((await next()).data).toMatchObject({ cmd: "DISPATCH", evt: "READY" });

        socket.write(
            encodeFrame(Op.Frame, {
                cmd: "SET_ACTIVITY",
                nonce: "n1",
                args: { pid: 4242, activity: { details: "Editing main.ts", state: "Workspace: aether" } },
            }),
        );
        expect((await next()).data).toMatchObject({ cmd: "SET_ACTIVITY", nonce: "n1", evt: null });
        expect(onActivity).toHaveBeenLastCalledWith(
            expect.any(Number),
            expect.objectContaining({ clientId: "383226320970055681", pid: 4242, details: "Editing main.ts" }),
        );

        socket.write(encodeFrame(Op.Ping, { x: 1 }));
        expect(await next()).toEqual({ op: Op.Pong, data: { x: 1 } });

        socket.destroy();
        await vi.waitFor(() => expect(onActivity).toHaveBeenLastCalledWith(expect.any(Number), null));
    });

    it("closes connections that skip the handshake or send oversized frames", async () => {
        const socket = connect(server.paths[0]);
        const next = reader(socket);
        socket.write(encodeFrame(Op.Frame, { cmd: "SET_ACTIVITY", args: {} }));
        expect(await next()).toMatchObject({ op: Op.Close, data: { message: "did not handshake" } });

        const big = connect(server.paths[0]);
        const nextBig = reader(big);
        const header = Buffer.alloc(8);
        header.writeInt32LE(Op.Handshake, 0);
        header.writeInt32LE(10 * 1024 * 1024, 4);
        big.write(header);
        expect(await nextBig()).toMatchObject({ op: Op.Close, data: { message: "message too large" } });
        big.destroy();
        socket.destroy();
    });

    it("closes connections that send something other than a JSON object", async () => {
        for (const op of [Op.Handshake, Op.Frame, Op.Ping]) {
            const socket = connect(server.paths[0]);
            const next = reader(socket);
            if (op === Op.Frame) {
                socket.write(encodeFrame(Op.Handshake, { v: 1, client_id: "1" }));
                await next();
            }
            socket.write(encodeFrame(op, null));
            expect(await next()).toMatchObject({ op: Op.Close, data: { message: "protocol error" } });
            socket.destroy();
        }
        expect(onActivity).not.toHaveBeenCalled();
    });

    it("cuts off a client that does not read its replies", async () => {
        const socket = connect(server.paths[0]);
        const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
        socket.on("error", () => undefined);
        socket.pause();
        const ping = encodeFrame(Op.Ping, { pad: "x".repeat(60_000) });
        for (let i = 0; i < 200 && !socket.destroyed; i++) socket.write(ping);
        await closed;
        expect(socket.destroyed).toBe(true);
    });

    it("closes a connection that never says who it is", async () => {
        const quick = new RichPresenceServer({ onActivity: vi.fn() }, { handshakeTimeoutMs: 50 });
        await quick.start();
        const socket = connect(quick.paths[0]);
        const next = reader(socket);
        expect(await next()).toMatchObject({ op: Op.Close, data: { message: "no handshake" } });
        socket.destroy();
        await quick.stop();
    });

    it("leaves discord-ipc-0 to a client that is already listening and takes the next free one", async () => {
        const second = new RichPresenceServer({ onActivity: vi.fn() });
        await second.start();
        expect(second.paths[0]).toBe(path.join(runtime, "discord-ipc-1"));
        await second.stop();
    });
});
