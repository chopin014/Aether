import { net, type Session } from "electron";
import { Readable } from "node:stream";

import { type LinkPreviewRequest, requestDirectly } from "./link-preview-fetch.js";

/**
 * Asks a site for a link preview the way this machine reaches the internet. Behind a proxy, asking it straight would
 * go around the proxy, which some people have to keep their own address from being seen.
 *
 * Through a proxy, only the proxy knows where a name leads to, and looking it up here would tell others about the
 * link. So only secure sites are asked then: one inside the network cannot prove to be a site on the internet, and
 * without that nothing is asked of it.
 *
 * @param session - The session of the app's window, which has its proxy settings.
 */
export function linkPreviewRequest(session: Session): LinkPreviewRequest {
    return async (url, headers, signal) => {
        const proxies = (await untilAborted(session.resolveProxy(url.href), signal))
            .split(";")
            .map((proxy) => proxy.trim())
            .filter(Boolean);
        if (proxies[0] === "DIRECT") return requestDirectly(url, headers, signal);
        // When the proxy does not answer, the site would be asked straight, without checking where its name leads to.
        if (!proxies.length || proxies.includes("DIRECT")) throw new Error("Might not go through the proxy");
        if (url.protocol !== "https:") throw new Error("Not a secure site, and it cannot be checked");
        return requestThroughProxy(session)(url, headers, signal);
    };
}

/** Waits for something that cannot be stopped itself. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const aborted = Promise.withResolvers<never>();
    const stop = (): void => aborted.reject(new Error("Took too long"));
    signal.addEventListener("abort", stop, { once: true });
    try {
        return await Promise.race([work, aborted.promise]);
    } finally {
        signal.removeEventListener("abort", stop);
    }
}

const requestThroughProxy =
    (session: Session): LinkPreviewRequest =>
    (url, headers, signal) =>
        new Promise((resolve, reject) => {
            const request = net.request({
                session,
                url: url.href,
                method: "GET",
                credentials: "omit",
                useSessionCookies: false,
                cache: "no-store",
                redirect: "manual",
            });
            for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
            const stop = (): void => {
                request.abort();
                reject(new Error("Took too long"));
            };
            signal.addEventListener("abort", stop, { once: true });
            request.on("redirect", (status, _method, location) => {
                resolve({ status, headers: { location }, body: Readable.from([]), encoded: false });
                // It is asked again as a new request, once its address was checked.
                request.abort();
            });
            request.on("response", (response) => {
                const body = Readable.from(response as unknown as AsyncIterable<Buffer>);
                // What is left is not wanted once the reader stops.
                body.on("close", () => request.abort());
                resolve({ status: response.statusCode, headers: response.headers, body, encoded: false });
            });
            request.on("error", reject);
            request.end();
        });
