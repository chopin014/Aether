/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import { type ImagePack } from "./imagePackEvents";

/**
 * What to call a pack: its own name, "Your emoji" for the user's pack, or the name of the room holding it.
 * @param pack - The pack.
 * @param client - The client, to look up the room's name.
 */
export function packName(pack: ImagePack, client: MatrixClient): string {
    if (pack.displayName) return pack.displayName;
    if (!pack.roomId) return _t("composer|autocomplete|your_emoji");
    return client.getRoom(pack.roomId)?.name ?? pack.roomId;
}
