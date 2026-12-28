import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { net, type Session } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requestDirectly } from "./link-preview-fetch.js";
import { linkPreviewRequest } from "./link-preview-proxy.js";

vi.mock("electron", () => ({ net: { request: vi.fn() } }));
vi.mock("./link-preview-fetch.js", () => ({ requestDirectly: vi.fn() }));

const url = new URL("https://example.org/a");
const session = (proxy: string): Session => ({ resolveProxy: vi.fn().mockResolvedValue(proxy) }) as unknown as Session;

describe("linkPreviewRequest", () => {
    let request: EventEmitter & Record<"setHeader" | "end" | "abort", ReturnType<typeof vi.fn>>;
    let signal: AbortSignal;

    beforeEach(() => {
        vi.clearAllMocks();
        request = Object.assign(new EventEmitter(), { setHeader: vi.fn(), end: vi.fn(), abort: vi.fn() });
        vi.mocked(net.request).mockReturnValue(request as never);
        signal = new AbortController().signal;
    });

    it("asks straight when there is no proxy", async () => {
        const answer = { status: 200, headers: {}, body: Readable.from([]), encoded: true };
        vi.mocked(requestDirectly).mockResolvedValue(answer);
        await expect(linkPreviewRequest(session("DIRECT"))(url, { A: "b" }, signal)).resolves.toBe(answer);
        expect(net.request).not.toHaveBeenCalled();
    });

    it("asks straight when that comes first", async () => {
        await linkPreviewRequest(session("DIRECT; PROXY p:1"))(url, {}, signal);
        expect(requestDirectly).toHaveBeenCalledExactlyOnceWith(url, {}, signal);
    });

    it.each([
        ["when it could be asked straight after all, without a check", "PROXY p:1; DIRECT", url],
        ["when there is no telling how it would be asked", "", url],
        ["when nothing proves which site answered", "PROXY p:1", new URL("http://example.org/a")],
    ])("asks nothing %s", async (_reason, proxy, address) => {
        await expect(linkPreviewRequest(session(proxy))(address, {}, signal)).rejects.toThrow();
        expect(requestDirectly).not.toHaveBeenCalled();
        expect(net.request).not.toHaveBeenCalled();
    });

    it("does not wait longer for the proxy settings than for a site", async () => {
        const ses = { resolveProxy: vi.fn().mockReturnValue(new Promise(() => {})) } as unknown as Session;
        const stop = new AbortController();
        const asked = linkPreviewRequest(ses)(url, {}, stop.signal);
        stop.abort();
        await expect(asked).rejects.toThrow("Took too long");
        await expect(linkPreviewRequest(session("PROXY p:1"))(url, {}, stop.signal)).rejects.toThrow();
        expect(net.request).not.toHaveBeenCalled();
    });

    it("never goes around a proxy, and sends it no cookies", async () => {
        const ses = session("SOCKS5 127.0.0.1:9050");
        const asked = linkPreviewRequest(ses)(url, { A: "b" }, signal);
        await vi.waitFor(() => expect(request.end).toHaveBeenCalled());
        expect(requestDirectly).not.toHaveBeenCalled();
        expect(net.request).toHaveBeenCalledWith(
            expect.objectContaining({ session: ses, url: url.href, credentials: "omit", redirect: "manual" }),
        );
        expect(request.setHeader).toHaveBeenCalledWith("A", "b");

        const response = Object.assign(Readable.from([Buffer.from("x")]), { statusCode: 200, headers: { b: "c" } });
        request.emit("response", response);
        const { status, headers, body, encoded } = await asked;
        expect({ status, headers, encoded }).toEqual({ status: 200, headers: { b: "c" }, encoded: false });
        const chunks: Buffer[] = [];
        for await (const chunk of body) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString()).toBe("x");
        await vi.waitFor(() => expect(request.abort).toHaveBeenCalled());
    });

    it("hands a redirect back to be checked", async () => {
        const asked = linkPreviewRequest(session("PROXY p:1"))(url, {}, signal);
        await vi.waitFor(() => expect(request.end).toHaveBeenCalled());
        request.emit("redirect", 302, "GET", "http://127.0.0.1/");
        await expect(asked).resolves.toMatchObject({ status: 302, headers: { location: "http://127.0.0.1/" } });
        expect(request.abort).toHaveBeenCalled();
    });

    it("stops when it takes too long or fails", async () => {
        const stop = new AbortController();
        const slow = linkPreviewRequest(session("PROXY p:1"))(url, {}, stop.signal);
        await vi.waitFor(() => expect(request.end).toHaveBeenCalled());
        stop.abort();
        await expect(slow).rejects.toThrow("Took too long");
        expect(request.abort).toHaveBeenCalled();

        const failing = linkPreviewRequest(session("PROXY p:1"))(url, {}, signal);
        await vi.waitFor(() => expect(request.end).toHaveBeenCalledTimes(2));
        request.emit("error", new Error("No route"));
        await expect(failing).rejects.toThrow("No route");
    });
});
