import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { useIdColorHash } from "@vector-im/compound-web";
import { type DirectSharePerson } from "@element-hq/web-shared-components";

import { mediaFromMxc } from "../customisations/Media";
import { AetherPresenceService } from "../presence/AetherPresenceService";
import { msUntilLevelChange } from "../presence/activityHint";
import { getMergedPresence } from "../presence/useMergedPresence";
import { roleAppearance } from "../roles/useRoleAppearance";

const logger = rootLogger.getChild("DirectShare");

/** The size avatars are fetched at: the largest one drawn, on the densest screens. */
const AVATAR_SIZE = 48;

/** Whether someone seems to be around. Only a hint, never a reason not to try them. */
function presenceOf(client: MatrixClient, userId: string): DirectSharePerson["presence"] {
    const merged = getMergedPresence(client, userId);
    if (!merged) return "unknown";
    if (merged.state !== "offline") return "online";
    // Not having been seen doing anything says little: reading and sharing files leave no trace.
    return merged.source === "activity" ? "unknown" : "offline";
}

/**
 * How long what is known of someone may hold, in milliseconds: having seen them do something says less as time goes
 * by, with no event to tell of it. Undefined when only an event can change it.
 */
export function msUntilPresenceFades(client: MatrixClient, userId: string): number | undefined {
    const lastActive = AetherPresenceService.instance.activity?.getLastActive(userId);
    if (lastActive === undefined || getMergedPresence(client, userId)?.source !== "activity") return undefined;
    return msUntilLevelChange(Date.now() - lastActive);
}

/** The colour of someone's name in a room: their role's, or the one their ID gives. */
function colourOf(client: MatrixClient, roomId: string, userId: string): string {
    try {
        const role = roleAppearance(client, roomId, userId)?.colours?.primary;
        if (role) return role;
    } catch (error) {
        logger.warn("Could not read role colours", error);
    }
    // A plain hash despite its name, so it needs no component around it.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return `var(--cpd-color-text-decorative-${useIdColorHash(userId)})`;
}

/** Someone who has the files of a direct share, as its card shows them. */
export function directSharePerson(client: MatrixClient, roomId: string, userId: string): DirectSharePerson {
    const member = client.getRoom(roomId)?.getMember(userId);
    const user = client.getUser(userId);
    const mxc = member?.getMxcAvatarUrl() ?? user?.avatarUrl;
    return {
        id: userId,
        name: member?.name || user?.displayName || userId,
        avatarUrl: mxc ? (mediaFromMxc(mxc, client).getSquareThumbnailHttp(AVATAR_SIZE) ?? undefined) : undefined,
        colour: colourOf(client, roomId, userId),
        presence: presenceOf(client, userId),
    };
}
