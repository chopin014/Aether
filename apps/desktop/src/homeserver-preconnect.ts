import type { Session } from "electron";

/** The part of the desktop store that holds the signed-in homeserver's origin. */
export interface HomeserverOriginStore {
    get(key: "homeserverOrigin"): string | undefined;
    set(key: "homeserverOrigin", value: string): void;
    delete(key: "homeserverOrigin"): void;
}

/** How long the warm-up request may take before it is given up. */
export const WARM_UP_TIMEOUT_MS = 10_000;

/** The origin saved last, so that a request to the same server does not write the store again. */
let remembered: string | undefined;

/** Whether a URL is one the app may send homeserver requests to: HTTPS, or a server on this machine. */
function isAllowedOrigin(url: URL): boolean {
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/**
 * Notes the origin of a homeserver request made with someone's access token, so that the next launch can connect to
 * it before the app has loaded. Only client-server API requests carry a homeserver access token, so other servers the
 * app talks to (identity servers, integration managers) are never saved.
 *
 * @param store - The desktop store.
 * @param url - The request's URL.
 * @param headerNames - The request's header names, in lower case.
 */
export function rememberHomeserverOrigin(store: HomeserverOriginStore, url: URL, headerNames: string[]): void {
    if (!headerNames.includes("authorization") || !url.pathname.startsWith("/_matrix/client/")) return;
    if (!isAllowedOrigin(url) || url.origin === remembered) return;
    remembered = url.origin;
    store.set("homeserverOrigin", url.origin);
}

/**
 * Forgets the saved homeserver, as on logout.
 *
 * @param store - The desktop store.
 */
export function forgetHomeserverOrigin(store: HomeserverOriginStore): void {
    remembered = undefined;
    store.delete("homeserverOrigin");
}

/**
 * Opens a connection to the saved homeserver while the app loads, so that its first request does not wait for DNS, TCP
 * and TLS.
 *
 * This sends one small request rather than calling `session.preconnect`: the app's homeserver requests send no
 * credentials, and Chromium keeps those connections apart from the ones a preconnect opens, which allow credentials.
 * A request without credentials opens the connection those requests share. `/_matrix/client/versions` is public, and
 * it is the request the app makes first anyway.
 *
 * @param store - The desktop store.
 * @param session - The session the app's homeserver requests are made on.
 */
export function warmHomeserverConnection(store: HomeserverOriginStore, session: Pick<Session, "fetch">): void {
    const saved = store.get("homeserverOrigin");
    if (typeof saved !== "string") return;
    let origin: URL;
    try {
        origin = new URL(saved);
    } catch {
        return;
    }
    // Only an origin exactly as saved above: no path, no credentials in the URL.
    if (!isAllowedOrigin(origin) || origin.origin !== saved) return;
    remembered = saved;

    session
        .fetch(`${saved}/_matrix/client/versions`, {
            credentials: "omit",
            // The first hop already opens the connection; a redirect could only lead somewhere unchecked.
            redirect: "error",
            signal: AbortSignal.timeout(WARM_UP_TIMEOUT_MS),
        })
        .then((response) => response.arrayBuffer())
        .catch(() => {
            // Offline or unreachable: the app's own requests will say so.
        });
}
