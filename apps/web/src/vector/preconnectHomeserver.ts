/**
 * Starts the connection to the saved session's homeserver while the app is still loading, so its first request does
 * not also pay for DNS, TCP and TLS.
 *
 * Only a homeserver someone is signed in to is used, and only its origin. A preconnect sends no request and no
 * credentials. `crossorigin` makes it the same kind of connection the client's own requests use, which send no
 * cookies, so the browser can hand it to them.
 *
 * The desktop app makes its homeserver requests from its main process, which warms its own connection, so it is
 * skipped there.
 */
export function preconnectHomeserver(): void {
    if (window.electron) return;
    let homeserverUrl: string | null;
    try {
        if (!window.localStorage?.getItem("mx_user_id")) return;
        homeserverUrl = window.localStorage.getItem("mx_hs_url");
    } catch {
        return;
    }
    if (!homeserverUrl) return;

    let origin: string;
    try {
        const url = new URL(homeserverUrl);
        if (url.protocol !== "https:" && url.protocol !== "http:") return;
        origin = url.origin;
    } catch {
        return;
    }

    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = origin;
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
}
