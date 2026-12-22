import { type IServerVersions, type MatrixClient } from "matrix-js-sdk/src/matrix";

import PlatformPeg from "../PlatformPeg";
import { lastServerVersions } from "./lastServerVersions";
import { getStoredAccessTokenExpiry } from "./tokens/AccessTokenRenewal";

/** Whether a homeserver that answered with these versions offers authenticated media. */
export function offersAuthenticatedMedia(answer: IServerVersions | undefined): boolean {
    return !!answer?.versions.includes("v1.11");
}

/**
 * Tell the platform what media requests need, so pictures do not wait for a page that is busy, such as while it draws
 * the first screen. A session that cannot be used yet is not told, and the platform asks the page for each request.
 * @param client - The client.
 * @param refreshedToken - The access token a refresh just gave, before the client uses it.
 */
export function shareMediaSession(client: MatrixClient, refreshedToken?: string): void {
    const accessToken = refreshedToken ?? client.getAccessToken();
    // A stored token that has expired is about to be refreshed, and would only make requests fail until then.
    const expired = !refreshedToken && (getStoredAccessTokenExpiry() ?? Infinity) <= Date.now();
    const usable = !!accessToken && !expired && offersAuthenticatedMedia(lastServerVersions(client));
    PlatformPeg.get()?.setMediaSession(usable ? { homeserverUrl: client.getHomeserverUrl(), accessToken } : undefined);
}

/** Have the platform forget the session, once its client stops. */
export function endMediaSession(): void {
    PlatformPeg.get()?.setMediaSession(undefined);
}
