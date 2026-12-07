/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { GenericToast } from "@element-hq/web-shared-components";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { _t } from "../languageHandler";
import ToastStore from "../stores/ToastStore";
import { showSpaceInvite } from "../utils/space";

const toastKey = (spaceId: string): string => `server_not_listed_${spaceId}`;

/**
 * Tells the owner of a new community server that their homeserver would not list it, so nobody can find it in
 * Discover, and offers to invite people instead.
 */
export function showServerNotListedToast(client: MatrixClient, spaceId: string, serverName: string): void {
    const key = toastKey(spaceId);
    const dismiss = (): void => ToastStore.sharedInstance().dismissToast(key);
    ToastStore.sharedInstance().addOrReplaceToast({
        key,
        title: _t("desktop|create_server|not_listed_title", { serverName }),
        props: {
            description: _t("desktop|create_server|not_listed_description", {
                homeserver: client.getDomain() ?? "",
            }),
            primaryLabel: _t("desktop|create_server|not_listed_invite"),
            onPrimaryClick: () => {
                dismiss();
                const space = client.getRoom(spaceId);
                if (space) showSpaceInvite(space);
            },
            secondaryLabel: _t("action|dismiss"),
            onSecondaryClick: dismiss,
        },
        component: GenericToast,
        priority: 20,
    });
}
