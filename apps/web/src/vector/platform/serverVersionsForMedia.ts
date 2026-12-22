import { type IServerVersions } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { lastServerVersions } from "../../utils/lastServerVersions";

/** The Matrix version that added authenticated media. */
const AUTHENTICATED_MEDIA_VERSION = "v1.11";

/**
 * The homeserver's versions, for deciding how media is requested. Every media request waits for this, even for media
 * already in the browser's cache, so once the server is known to offer authenticated media it is not asked again.
 * @returns The versions, or undefined without a client or when the server cannot be asked.
 */
export async function serverVersionsForMedia(): Promise<IServerVersions | undefined> {
    const client = MatrixClientPeg.get();
    if (!client) return undefined;
    const last = lastServerVersions(client);
    if (last?.versions.includes(AUTHENTICATED_MEDIA_VERSION)) return last;
    try {
        return await client.getVersions();
    } catch (error) {
        logger.warn("Could not ask the server how media is requested", error);
        return undefined;
    }
}
