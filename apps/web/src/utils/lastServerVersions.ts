import { type IServerVersions, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

/** Where this device keeps, per homeserver, what it last answered when asked for its versions. */
function versionsKey(client: MatrixClient): string {
    return `mx_last_server_versions:${client.baseUrl}`;
}

/**
 * What a client's homeserver answered the last time this device asked for its versions, so the next start can use it
 * instead of waiting for the server.
 * @param client - The client.
 * @returns The answer, or undefined when there is none that can be read.
 */
export function lastServerVersions(client: MatrixClient): IServerVersions | undefined {
    try {
        const saved: Partial<IServerVersions> | null = JSON.parse(localStorage.getItem(versionsKey(client)) ?? "null");
        if (!Array.isArray(saved?.versions)) return undefined;
        return { versions: saved.versions, unstable_features: saved.unstable_features ?? {} };
    } catch {
        return undefined;
    }
}

/**
 * Keep what a client's homeserver answered for {@link lastServerVersions}.
 * @param client - The client.
 * @param answer - The server's answer.
 */
export function keepServerVersions(client: MatrixClient, answer: IServerVersions): void {
    // A server that names no versions is not one to start from.
    if (!Array.isArray(answer?.versions)) return;
    const { versions, unstable_features } = answer;
    try {
        localStorage.setItem(versionsKey(client), JSON.stringify({ versions, unstable_features }));
    } catch (error) {
        // Storage is full, say. An answer that cannot be updated is dropped rather than left stale.
        logger.warn("Could not keep the server's versions for the next start", error);
        try {
            localStorage.removeItem(versionsKey(client));
        } catch {
            // Nothing more can be done.
        }
    }
}
