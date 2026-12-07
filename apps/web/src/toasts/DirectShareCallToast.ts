/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { formatShareSize, GenericToast } from "@element-hq/web-shared-components";

import { _t } from "../languageHandler";
import ToastStore from "../stores/ToastStore";
import { type DirectShareInfo } from "../direct-share/content";
import { DirectShareEvent, type DirectShareManager } from "../direct-share/DirectShareManager";
import { askDirectShareConsent } from "../components/views/direct-share/DirectShareDialog";

const keyOf = (info: DirectShareInfo): string => `direct_share_${info.id}`;

/** Tells people in a call when someone in it shares files directly, so they can get them in one click. */
export function showDirectShareCallToast(
    client: MatrixClient,
    manager: DirectShareManager,
    event: MatrixEvent,
    info: DirectShareInfo,
): void {
    const sender = event.getSender() ?? "";
    const name = client.getRoom(event.getRoomId())?.getMember(sender)?.name || sender;
    const key = keyOf(info);
    const dismiss = (): void => ToastStore.sharedInstance().dismissToast(key);
    const onDownload = async (): Promise<void> => {
        dismiss();
        if (!(await askDirectShareConsent({ mode: "download", sharerName: name }))) return;
        await manager.download(event);
    };
    ToastStore.sharedInstance().addOrReplaceToast({
        key,
        title: _t("direct_share|call_toast_title", { name }),
        props: {
            description: info.name,
            detail:
                info.kind === "folder"
                    ? _t("direct_share|call_toast_folder", { size: formatShareSize(info.size) })
                    : formatShareSize(info.size),
            primaryLabel: _t("action|download"),
            onPrimaryClick: () =>
                void onDownload().catch((error) => logger.warn("Could not start the download", error)),
            secondaryLabel: _t("action|dismiss"),
            onSecondaryClick: dismiss,
        },
        component: GenericToast,
        priority: 40,
    });
}

/**
 * Shows a toast for each share made in a call this device is in.
 * @returns A function that stops showing them.
 */
export function watchDirectShareCalls(client: MatrixClient, manager: DirectShareManager): () => void {
    const onCallShare = (event: MatrixEvent, info: DirectShareInfo): void =>
        showDirectShareCallToast(client, manager, event, info);
    manager.on(DirectShareEvent.CallShare, onCallShare);
    return () => manager.off(DirectShareEvent.CallShare, onCallShare);
}
