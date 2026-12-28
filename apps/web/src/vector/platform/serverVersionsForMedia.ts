import { type IServerVersions } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { lastServerVersions } from "../../utils/lastServerVersions";
import { offersAuthenticatedMedia } from "../../utils/mediaSession";

/**
 * The homeserver's versions, for deciding how media is requested. Every media request waits for this, even for media
 * already in the browser's cache, so once the server is known to offer authenticated media it is not asked again.
 * @returns The versions, or undefined without a client or when the server cannot be asked.
 */
export async function serverVersionsForMedia(): Promise<IServerVersions | undefined> {
    const client = MatrixClientPeg.get();
    if (!client) return undefined;
    const last = lastServerVersions(client);
    if (offersAuthenticatedMedia(last)) return last;
    try {
        return await client.getVersions();
    } catch (error) {
        logger.warn("Could not ask the server how media is requested", error);
        return undefined;
    }
}
