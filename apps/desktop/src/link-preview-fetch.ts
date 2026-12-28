import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, type Readable } from "node:stream";
import zlib from "node:zlib";
import type { LinkPreviewFetchKind, LinkPreviewFetchResult } from "shared-types";

/** How long a site has to answer in full, redirects included. */
export const LINK_PREVIEW_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 5;
/** What describes a page is at its start; only a few sites put more than this before it. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Many sites only describe their pages to the apps known to show previews. They go by this name, which other
 * messengers also start with.
 */
const USER_AGENT = "WhatsApp/2 (compatible; Aether)";
/** Twitch only describes its clips to this one. */
const TWITCH_USER_AGENT = "WhatsApp/2 (compatible; Aether; like TwitterBot)";

/** Addresses that are not on the internet, or that lead back into the network this machine is in. */
const notPublic = new BlockList();
for (const [network, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
] as const) {
    notPublic.addSubnet(network, prefix, "ipv4");
}
// Tunnels to IPv4 addresses, which could be any of the above, and ranges for documentation.
for (const [network, prefix] of [
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["3fff::", 20],
] as const) {
    notPublic.addSubnet(network, prefix, "ipv6");
}
/** The only IPv6 addresses given out on the internet so far. */
const publicIPv6 = new BlockList();
publicIPv6.addSubnet("2000::", 3, "ipv6");
/** How networks with only IPv6 reach IPv4 addresses, which are the last 32 bits. */
const nat64 = new BlockList();
nat64.addSubnet("64:ff9b::", 96, "ipv6");

/** Whether an IP address is one on the internet, rather than of this machine or its network. */
export function isPublicAddress(address: string): boolean {
    switch (isIP(address)) {
        case 4:
            return !notPublic.check(address, "ipv4");
        case 6:
            if (nat64.check(address, "ipv6")) return isPublicAddress(lastIPv4(address));
            return publicIPv6.check(address, "ipv6") && !notPublic.check(address, "ipv6");
        default:
            return false;
    }
}

/** The IPv4 address in the last 32 bits of an IPv6 one. */
function lastIPv4(address: string): string {
    // The URL parser writes any form of an address in the same way, without dots.
    const groups = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
    const last = (groups.at(-1) ?? "").split(":").filter(Boolean);
    const [high, low] = [last.at(-2) ?? "0", last.at(-1) ?? "0"].map((group) => Number.parseInt(group, 16));
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/**
 * Checks an address before anything is asked of it: only ordinary websites, by a public name and on the usual ports.
 * Where a name leads to is checked when connecting (see {@link publicLookup}).
 *
 * @throws when it is not one.
 */
export function checkPreviewUrl(address: unknown): URL {
    if (typeof address !== "string" || address.length > 4096 || !URL.canParse(address)) throw new Error("Not a link");
    const url = new URL(address);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Not a link to a website");
    if (url.port) throw new Error("Not on the usual port");
    if (url.username || url.password) throw new Error("Has a password");
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (isIP(host)) {
        if (!isPublicAddress(host)) throw new Error("Not on the internet");
    } else if (
        !host.includes(".") ||
        /\.(local|localhost|internal|intranet|lan|home|corp|home\.arpa|onion)$/i.test(host)
    ) {
        throw new Error("Not on the internet");
    }
    return url;
}

/** Finds an address by its name, for the connection that is about to be made, and refuses any that is not public. */
export function publicLookup(resolve: typeof dnsLookup = dnsLookup): LookupFunction {
    return (hostname, options, callback) => {
        resolve(hostname, { ...options, all: true }, (error, found) => {
            if (error) return callback(error, "", 0);
            const addresses = found;
            // One private address among others is how a site would lead here on purpose.
            if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) {
                return callback(new Error("Not on the internet"), "", 0);
            }
            if (options.all) return callback(null, addresses);
            callback(null, addresses[0].address, addresses[0].family);
        });
    };
}

/** One answer, before any redirect in it is followed. */
export interface LinkPreviewResponse {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Readable;
    /** Whether the body still has to be uncompressed. */
    encoded: boolean;
}

/** Asks one address, without following redirects, and stops when the signal says so. */
export type LinkPreviewRequest = (
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
) => Promise<LinkPreviewResponse>;

/** Asks a site straight from here, with every connection made to an address that was checked. */
export const requestDirectly: LinkPreviewRequest = (url, headers, signal) =>
    new Promise((resolve, reject) => {
        const { request } = url.protocol === "https:" ? https : http;
        request(
            url,
            {
                method: "GET",
                headers: { ...headers, "Accept-Encoding": "gzip, deflate, br" },
                lookup: publicLookup(),
                // Nothing is kept from one request to the next.
                agent: false,
                signal,
            },
            (response) =>
                resolve({
                    status: response.statusCode ?? 0,
                    headers: response.headers,
                    body: response,
                    encoded: true,
                }),
        )
            .on("error", reject)
            .end();
    });

const header = (response: LinkPreviewResponse, name: string): string => String(response.headers[name] ?? "");

/**
 * Gets a page or a picture for a link preview. Nothing that identifies the person is sent, and only public websites
 * are asked, whatever they redirect to.
 *
 * @param address - What to get.
 * @param kind - What is expected there.
 * @param language - The language to ask for the page in.
 * @param request - How to ask, which depends on whether there is a proxy.
 * @throws when the address is not allowed or does not answer in time.
 */
export async function fetchForLinkPreview(
    address: unknown,
    kind: LinkPreviewFetchKind,
    language: string,
    request: LinkPreviewRequest = requestDirectly,
): Promise<LinkPreviewFetchResult> {
    const signal = AbortSignal.timeout(LINK_PREVIEW_TIMEOUT_MS);
    let url = checkPreviewUrl(address);
    for (let redirects = 0; ; redirects++) {
        const response = await request(url, requestHeaders(url, kind, language), signal);
        // A body that nobody reads yet can still fail, when it times out.
        response.body.on("error", () => {});
        const location = header(response, "location");
        if (response.status >= 300 && response.status < 400 && location) {
            response.body.destroy();
            if (redirects === MAX_REDIRECTS) throw new Error("Too many redirects");
            const next = checkPreviewUrl(new URL(location, url).href);
            if (url.protocol === "https:" && next.protocol === "http:")
                throw new Error("Redirect to an open connection");
            url = next;
            continue;
        }

        const contentType = header(response, "content-type");
        const limit = response.status >= 200 && response.status < 300 ? sizeLimit(kind, contentType) : 0;
        if (!limit) response.body.destroy();
        return {
            status: response.status,
            url: url.href,
            contentType,
            body: limit ? await read(response, limit, isPage(contentType), signal) : new Uint8Array(),
        };
    }
}

function requestHeaders(url: URL, kind: LinkPreviewFetchKind, language: string): Record<string, string> {
    return {
        "User-Agent": /(^|\.)twitch\.tv$/.test(url.hostname) ? TWITCH_USER_AGENT : USER_AGENT,
        "Accept": {
            page: "text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5",
            image: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
            json: "application/json",
        }[kind],
        "Accept-Language": /^[A-Za-z0-9-]{2,20}$/.test(language) ? `${language},en;q=0.5` : "en",
    };
}

const isPage = (contentType: string): boolean => /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(contentType);

/** How much to read of an answer of some type, or 0 for one that says nothing about the link. */
function sizeLimit(kind: LinkPreviewFetchKind, contentType: string): number {
    if (/^\s*image\//i.test(contentType)) return kind === "json" ? 0 : MAX_IMAGE_BYTES;
    if (isPage(contentType)) return kind === "page" ? MAX_PAGE_BYTES : 0;
    return kind === "json" && /\bjson\b/i.test(contentType) ? MAX_PAGE_BYTES : 0;
}

const decoders: Record<string, () => zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress> = {
    "gzip": zlib.createGunzip,
    "x-gzip": zlib.createGunzip,
    "deflate": zlib.createInflate,
    "br": zlib.createBrotliDecompress,
};

/** Reads an answer up to a limit, which counts what comes out rather than what was sent. */
async function read(
    { body, encoded, headers }: LinkPreviewResponse,
    limit: number,
    page: boolean,
    signal: AbortSignal,
): Promise<Uint8Array> {
    const encoding = String(headers["content-encoding"] ?? "")
        .trim()
        .toLowerCase();
    let stream: Readable = body;
    if (encoded && encoding && encoding !== "identity") {
        const decoder = decoders[encoding]?.();
        if (!decoder) throw new Error("Unknown encoding");
        // Either one failing ends both, and what went wrong is thrown while reading.
        stream = pipeline(body, decoder, () => {});
    }
    const stop = (): void => {
        stream.destroy(new Error("Took too long"));
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();

    const chunks: Buffer[] = [];
    let total = 0;
    try {
        for await (const chunk of stream as AsyncIterable<Buffer>) {
            chunks.push(chunk);
            total += chunk.byteLength;
            if (total > limit) {
                if (!page) throw new Error("Too large");
                break;
            }
            if (page && headEnds(chunks)) break;
        }
    } finally {
        signal.removeEventListener("abort", stop);
        body.destroy();
        stream.destroy();
    }
    return Buffer.concat(chunks).subarray(0, limit);
}

/**
 * Whether all that describes a page has been read. The end of its head only counts once it has said something about
 * the page, as some sites say it further down.
 */
function headEnds(chunks: Buffer[]): boolean {
    const recent = Buffer.concat(chunks.slice(-2));
    if (!recent.includes("</head>") && !recent.includes("</HEAD>")) return false;
    return chunks.some((chunk) => chunk.includes("og:title"));
}
