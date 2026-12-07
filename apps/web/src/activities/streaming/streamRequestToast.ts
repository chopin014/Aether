/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import GenericExpiringToast from "../../components/views/toasts/GenericExpiringToast";
import { _t } from "../../languageHandler";
import ToastStore from "../../stores/ToastStore";
import { type IncomingStreamRequest } from "./StreamRequests";

/** How long a request waits for an answer before it counts as "Not now". */
const ANSWER_SECONDS = 30;

/** Show someone's request to stream as a toast with "Stream" and "Not now". */
export function showStreamRequestToast(request: IncomingStreamRequest): void {
    ToastStore.sharedInstance().addOrReplaceToast({
        key: request.key,
        title: _t("activities|stream_request|title"),
        props: {
            description: _t("activities|stream_request|description", {
                name: request.displayName,
                game: request.game,
            }),
            primaryLabel: _t("activities|stream_request|accept"),
            onPrimaryClick: request.accept,
            dismissLabel: _t("activities|stream_request|decline"),
            onDismiss: request.decline,
            numSeconds: ANSWER_SECONDS,
        },
        component: GenericExpiringToast,
        priority: 60,
    });
}

/** Take a request's toast away, such as when it was answered or the call ended. */
export function hideStreamRequestToast(key: string): void {
    ToastStore.sharedInstance().dismissToast(key);
}
