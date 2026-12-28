import { type LookupAddress } from "node:dns";
import http from "node:http";
import { type AddressInfo } from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
    checkPreviewUrl,
    fetchForLinkPreview,
    isPublicAddress,
    LINK_PREVIEW_TIMEOUT_MS,
    type LinkPreviewRequest,
    type LinkPreviewResponse,
    MAX_IMAGE_BYTES,
    MAX_PAGE_BYTES,
    publicLookup,
    requestDirectly,
} from "./link-preview-fetch.js";

const text = (body: Uint8Array): string => Buffer.from(body).toString();

describe("isPublicAddress", () => {
    it.each(["93.184.216.34", "8.8.8.8", "2606:4700::6810:84e5", "64:ff9b::808:808"])("lets %s through", (address) => {
        expect(isPublicAddress(address)).toBe(true);
    });

    it.each([
        "127.0.0.1",
        "10.1.2.3",
        "172.31.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.100.0.1",
        "0.0.0.0",
        "224.0.0.1",
        "255.255.255.255",
        "::1",
        "::",
        "fe80::1",
        "fd12::1",
        "ff02::1",
        "::ffff:127.0.0.1",
        "::ffff:8.8.8.8",
        "64:ff9b::7f00:1",
        "64:ff9b::192.168.1.1",
        "2002:7f00:1::",
        "2001:0:7f00:1::",
        "2001:db8::1",
        "example.org",
        "",
    ])("keeps %s out", (address) => {
        expect(isPublicAddress(address)).toBe(false);
    });
});

describe("checkPreviewUrl", () => {
    it("takes ordinary websites", () => {
        expect(checkPreviewUrl("https://example.org/a?b").href).toBe("https://example.org/a?b");
        expect(checkPreviewUrl("http://example.org:80/").href).toBe("http://example.org/");
    });

    it.each([
        undefined,
        42,
        "nonsense",
        "file:///etc/passwd",
        "ftp://example.org/",
        "javascript:alert(1)",
        "https://example.org:8443/",
        "https://ann:secret@example.org/",
        "https://localhost/",
        "https://router/",
        "https://printer.local/",
        "https://db.internal./",
        "http://127.0.0.1/",
        // The same address, written in other ways.
        "http://2130706433/",
        "http://0x7f.1/",
        "http://[::1]/",
        "http://[::ffff:127.0.0.1]/",
        `https://example.org/${"a".repeat(5000)}`,
    ])("refuses %s", (address) => {
        expect(() => checkPreviewUrl(address)).toThrow();
    });
});

describe("publicLookup", () => {
    const find = (addresses: string[], all: boolean): Promise<unknown> =>
        new Promise((resolve, reject) => {
            const answer = addresses.map((address): LookupAddress => ({
                address,
                family: address.includes(":") ? 6 : 4,
            }));
            const resolver = vi.fn((_name, _options, callback) => callback(null, answer));
            publicLookup(resolver as never)("example.org", { all }, (error, address, family) => {
                if (error) reject(error);
                else resolve(all ? address : [address, family]);
            });
        });

    it("gives public addresses", async () => {
        await expect(find(["8.8.8.8"], false)).resolves.toEqual(["8.8.8.8", 4]);
        await expect(find(["8.8.8.8"], true)).resolves.toEqual([{ address: "8.8.8.8", family: 4 }]);
    });

    it("refuses a name that leads into this network, even only sometimes", async () => {
        await expect(find(["127.0.0.1"], false)).rejects.toThrow("Not on the internet");
        await expect(find(["8.8.8.8", "192.168.0.1"], true)).rejects.toThrow("Not on the internet");
        await expect(find([], true)).rejects.toThrow("Not on the internet");
    });

    it("passes on a name that does not exist", async () => {
        const resolver = vi.fn((_name, _options, callback) => callback(new Error("ENOTFOUND")));
        const callback = vi.fn();
        publicLookup(resolver as never)("example.org", {}, callback);
        expect(callback).toHaveBeenCalledWith(new Error("ENOTFOUND"), "", 0);
    });
});

describe("fetchForLinkPreview", () => {
    const answer = (
        body: string | Buffer | Readable,
        rest: Partial<LinkPreviewResponse> = {},
    ): LinkPreviewResponse => ({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: body instanceof Readable ? body : Readable.from([Buffer.from(body)]),
        encoded: false,
        ...rest,
    });
    const redirect = (location: string): LinkPreviewResponse => answer("", { status: 302, headers: { location } });
    const asking = (...answers: LinkPreviewResponse[]): ReturnType<typeof vi.fn<LinkPreviewRequest>> => {
        const request = vi.fn<LinkPreviewRequest>();
        for (const each of answers) request.mockResolvedValueOnce(each);
        return request;
    };
    const image = { headers: { "content-type": "image/png" } };

    afterEach(() => vi.useRealTimers());

    it("gets a page, saying nothing about the person", async () => {
        const request = asking(answer("<html>"));
        const page = await fetchForLinkPreview("https://example.org/a", "page", "pt-BR", request);
        expect(page).toMatchObject({ status: 200, url: "https://example.org/a" });
        expect(text(page.body)).toBe("<html>");
        const [, headers] = request.mock.lastCall!;
        expect(Object.keys(headers).sort()).toEqual(["Accept", "Accept-Language", "User-Agent"]);
        expect(headers["Accept-Language"]).toBe("pt-BR,en;q=0.5");
    });

    it("does not put anything strange into the headers", async () => {
        const request = asking(answer(""));
        await fetchForLinkPreview("https://example.org/", "page", "en\r\nCookie: a", request);
        expect(request.mock.lastCall![1]["Accept-Language"]).toBe("en");
    });

    it("follows redirects, and checks where they lead", async () => {
        const request = asking(redirect("/b"), redirect("https://other.example.org/c"), answer("x"));
        const page = await fetchForLinkPreview("https://example.org/a", "page", "en", request);
        expect(page.url).toBe("https://other.example.org/c");

        for (const inside of ["http://127.0.0.1/", "https://router.local/", "file:///etc/passwd"]) {
            const evil = asking(redirect(inside), answer("secret"));
            await expect(fetchForLinkPreview("https://example.org/", "page", "en", evil)).rejects.toThrow();
            expect(evil).toHaveBeenCalledOnce();
        }
    });

    it("does not go from a secure connection to an open one", async () => {
        const request = asking(redirect("http://example.org/"));
        await expect(fetchForLinkPreview("https://example.org/", "page", "en", request)).rejects.toThrow("open");
    });

    it("gives up on redirects without end", async () => {
        const request = vi.fn<LinkPreviewRequest>(async () => redirect("/again"));
        await expect(fetchForLinkPreview("https://example.org/", "page", "en", request)).rejects.toThrow("Too many");
        expect(request).toHaveBeenCalledTimes(6);
    });

    it.each([
        ["page", "application/pdf"],
        ["page", "video/mp4"],
        ["image", "text/html"],
        ["json", "text/html"],
        ["json", "image/png"],
    ] as const)("does not read what is no %s, but %s", async (kind, type) => {
        const body = Readable.from([Buffer.from("x")]);
        const request = asking(answer(body, { headers: { "content-type": type } }));
        const got = await fetchForLinkPreview("https://example.org/", kind, "en", request);
        expect(got.body).toHaveLength(0);
        expect(body.destroyed).toBe(true);
    });

    it("does not read a page that says it is not there", async () => {
        const request = asking(answer("Not found", { status: 404 }));
        await expect(fetchForLinkPreview("https://example.org/", "page", "en", request)).resolves.toMatchObject({
            status: 404,
            body: new Uint8Array(),
        });
    });

    it("stops reading a page after its head, or when it is too long", async () => {
        const chunks = vi.fn(function* () {
            yield Buffer.from(`<meta property="og:title" content="A">`);
            yield Buffer.from("</head>");
            for (let i = 0; i < 100; i++) yield Buffer.alloc(1024 * 1024, "a");
        });
        const short = asking(answer(Readable.from(chunks(), { highWaterMark: 1 })));
        const page = await fetchForLinkPreview("https://example.org/", "page", "en", short);
        expect(page.body.length).toBeLessThan(1000);

        const endless = asking(answer(Readable.from([Buffer.alloc(MAX_PAGE_BYTES + 5)])));
        const cut = await fetchForLinkPreview("https://example.org/", "page", "en", endless);
        expect(cut.body).toHaveLength(MAX_PAGE_BYTES);
    });

    it("refuses a picture that is too large, also when it is only large once unpacked", async () => {
        const large = asking(answer(Buffer.alloc(MAX_IMAGE_BYTES + 1), image));
        await expect(fetchForLinkPreview("https://example.org/", "image", "en", large)).rejects.toThrow("Too large");

        const headers = { "content-type": "image/svg+xml", "content-encoding": "gzip" };
        const bomb = asking(answer(zlib.gzipSync(Buffer.alloc(MAX_IMAGE_BYTES * 2)), { headers, encoded: true }));
        await expect(fetchForLinkPreview("https://example.org/", "image", "en", bomb)).rejects.toThrow("Too large");
    });

    it("unpacks answers, and refuses ones it cannot", async () => {
        const packed = (encoding: string, body: Buffer): LinkPreviewResponse =>
            answer(body, { headers: { "content-type": "text/html", "content-encoding": encoding }, encoded: true });
        const get = (response: LinkPreviewResponse): Promise<{ body: Uint8Array }> =>
            fetchForLinkPreview("https://example.org/", "page", "en", asking(response));
        expect(text((await get(packed("gzip", zlib.gzipSync("hello")))).body)).toBe("hello");
        expect(text((await get(packed("br", zlib.brotliCompressSync("hello")))).body)).toBe("hello");
        await expect(get(packed("rot13", Buffer.from("uryyb")))).rejects.toThrow("Unknown encoding");
        await expect(get(packed("gzip", Buffer.from("not gzip")))).rejects.toThrow("incorrect header check");
    });

    it("does not wait for a site that never finishes", async () => {
        vi.useFakeTimers();
        const timeout = new AbortController();
        vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
        const request = asking(answer(new Readable({ read: () => {} })));
        const got = fetchForLinkPreview("https://example.org/", "page", "en", request);
        const failed = got.catch((error: Error) => error.message);
        await vi.advanceTimersByTimeAsync(10);
        timeout.abort();
        await expect(failed).resolves.toBe("Took too long");
        expect(AbortSignal.timeout).toHaveBeenCalledWith(LINK_PREVIEW_TIMEOUT_MS);
        vi.restoreAllMocks();
    });

    it("cannot reach this machine even when asked straight", async () => {
        const hit = vi.fn((_request: http.IncomingMessage, response: http.ServerResponse) => void response.end("x"));
        const server = http.createServer(hit).listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        try {
            const { port } = server.address() as AddressInfo;
            // A name, as addresses are refused before it gets here.
            const url = new URL(`http://localhost:${port}/`);
            await expect(requestDirectly(url, {}, AbortSignal.timeout(2000))).rejects.toThrow("Not on the internet");
            expect(hit).not.toHaveBeenCalled();
        } finally {
            server.close();
        }
    });
});
