import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { useSettingValue } from "../hooks/useSettings";
import { type MissingPreviewPolicy } from "../viewmodels/room/timeline/event-tile/body/LinkPreviewsViewModel";
import { devicePreviews } from "./devicePreview";

/**
 * What to do about a link that came without a preview in an encrypted conversation, where the homeserver does not know
 * the link and the site does not know who got it:
 * - `ask`: nothing until the person asks for the preview
 * - `device`: ask the site from here, on platforms that can
 * - `server`: ask the homeserver
 * - `never`: nothing
 */
export type EncryptedLinkPreviews = "ask" | "device" | "server" | "never";

/** Whether the homeserver makes previews. One that does not say is taken to. */
export function homeserverHasPreviews(client: MatrixClient): boolean {
    const capabilities = client.getCachedCapabilities() ?? {};
    // The second is the name from before MSC4452 was accepted, for older servers.
    const preview = capabilities["m.preview_url"] ?? capabilities["io.element.msc4452.preview_url"];
    return preview?.enabled !== false;
}

/**
 * What to do about links that came without a preview in a conversation.
 * @param visible - Whether previews are shown there at all.
 */
export function useMissingPreviewPolicy(
    client: MatrixClient,
    roomId: string | undefined,
    encrypted: boolean,
    visible: boolean,
): MissingPreviewPolicy {
    const setting = useSettingValue("encryptedLinkPreviews", roomId);
    if (!visible) return "never";
    const homeserver = homeserverHasPreviews(client);
    // The homeserver can read the other conversations anyway.
    if (!encrypted) return homeserver ? "homeserver" : "never";
    const device = !!devicePreviews();
    switch (setting) {
        case "server":
            return homeserver ? "homeserver" : "never";
        case "device":
            return device ? "device" : "ask";
        case "ask":
            // There has to be someone to ask.
            return device || homeserver ? "ask" : "never";
        default:
            return "never";
    }
}
