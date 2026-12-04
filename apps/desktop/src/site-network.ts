/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect, isIP } from "node:net";
import type { Duplex } from "node:stream";

import type { Session } from "electron";

const blocked = new BlockList();
for (const [network, bits] of [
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
    ["224.0.0.0", 3],
] as const) {
    blocked.addSubnet(network, bits);
}
for (const [network, bits] of [
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["3fff::", 20],
] as const) {
    blocked.addSubnet(network, bits, "ipv6");
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

/** Only public unicast addresses may be reached from the embedded browser. */
export function isPublicSiteAddress(address: string): boolean {
    switch (isIP(address)) {
        case 4:
            return !blocked.check(address, "ipv4");
        case 6:
            return globalIpv6.check(address, "ipv6") && !blocked.check(address, "ipv6");
        default:
            return false;
    }
}

function addressHost(url: URL): string {
    return url.hostname.replace(/^\[|\]$/g, "");
}

/** Validates the URL before navigation. The proxy separately validates resolved addresses. */
export function isSiteUrl(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 4096) return false;
    const url = URL.parse(value);
    if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return false;
    const host = addressHost(url);
    if (isIP(host)) return isPublicSiteAddress(host);
    const name = host.toLowerCase().replace(/\.$/, "");
    return name.includes(".") && !/\.(localhost|local|internal|home\.arpa)$/.test(name);
}

/** Resolves a URL once and rejects any answer outside public address space. */
export async function resolveSiteAddress(value: string): Promise<{ address: string; family: number } | undefined> {
    if (!isSiteUrl(value)) return;
    const addresses = await lookup(addressHost(new URL(value)), { all: true });
    if (!addresses.length || addresses.some(({ address }) => !isPublicSiteAddress(address))) return;
    return addresses.find((answer) => answer.family === 4) ?? addresses[0];
}

/**
 * Routes the site's HTTPS and secure WebSocket traffic through checked CONNECT tunnels. The literal address used
 * for each socket is the same one just validated, while Chromium still verifies TLS for the original hostname.
 */
export async function startSiteNetwork(sites: Session): Promise<() => void> {
    const proxy = createServer((_request, response) => response.writeHead(403).end());
    const sockets = new Set<Duplex>();
    proxy.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.on("error", () => socket.destroy());
    });
    proxy.on("connect", async (request, client, head) => {
        const authority = request.url ?? "";
        if (!/^(?:\[[\da-f:.]+\]|[a-z0-9.-]+):443$/i.test(authority)) {
            client.destroy();
            return;
        }
        const url = `https://${authority}/`;
        try {
            const destination = await resolveSiteAddress(url);
            if (!destination || client.destroyed) {
                client.destroy();
                return;
            }
            const { address, family } = destination;
            const upstream = connect({ host: address, port: 443, family });
            upstream.setTimeout(15_000, () => upstream.destroy());
            client.once("close", () => upstream.destroy());
            upstream.once("error", () => client.destroy());
            upstream.once("close", () => client.destroy());
            upstream.once("connect", () => {
                upstream.setTimeout(0);
                client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                if (head.length) upstream.write(head);
                client.pipe(upstream).pipe(client);
            });
        } catch {
            client.destroy();
        }
    });
    const close = (): void => {
        for (const socket of sockets) socket.destroy();
        proxy.close();
    };
    try {
        await new Promise<void>((resolve, reject) => {
            proxy.once("error", reject);
            proxy.listen(0, "127.0.0.1", resolve);
        });
        const address = proxy.address();
        if (!address || typeof address === "string") throw new Error("The site proxy did not start");
        // Disable Chromium's implicit loopback bypass and require the proxy for both HTTP and HTTPS.
        await sites.setProxy({
            mode: "fixed_servers",
            proxyRules: `http://127.0.0.1:${address.port}`,
            proxyBypassRules: "<-loopback>",
        });
        await sites.closeAllConnections();
        sites.webRequest.onBeforeRequest((request, callback) => {
            const url = URL.parse(request.url);
            const network = url && ["http:", "https:", "ws:", "wss:"].includes(url.protocol);
            callback({ cancel: !!network && !isSiteUrl(request.url.replace(/^wss:/, "https:")) });
        });
        return close;
    } catch (error) {
        close();
        throw error;
    }
}
