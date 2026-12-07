/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import {
    type DirectShareDialogItem,
    DirectShareDialogView,
    type DirectShareDialogViewSnapshot,
    useCreateAutoDisposedViewModel,
} from "@element-hq/web-shared-components";

import BaseDialog from "../dialogs/BaseDialog";
import Modal from "../../../Modal";
import SettingsStore from "../../../settings/SettingsStore";
import { SettingLevel } from "../../../settings/SettingLevel";
import { DirectShareDialogViewModel } from "../../../viewmodels/direct-share/DirectShareDialogViewModel";

type Props = DirectShareDialogViewSnapshot & { onFinished: (confirmed?: boolean) => void };

/** Hosts the direct share dialog in the app's modal manager, for its focus trap and Escape handling. */
function DirectShareDialog({ onFinished, ...snapshot }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () => new DirectShareDialogViewModel({ ...snapshot, onFinished: (confirmed) => onFinished(confirmed) }),
    );
    return (
        <BaseDialog className="mx_DirectShareDialog" fixedWidth={false} hasCancel={false} onFinished={onFinished}>
            <DirectShareDialogView vm={vm} />
        </BaseDialog>
    );
}

async function show(snapshot: DirectShareDialogViewSnapshot): Promise<boolean> {
    const { finished } = Modal.createDialog(DirectShareDialog, snapshot);
    const [confirmed] = await finished;
    return confirmed === true;
}

/**
 * Before the first direct send or download, explains what it means, above all that the two computers see each
 * other's IP address. Asks only once per device.
 * @returns Whether to go ahead.
 */
export async function askDirectShareConsent(
    options: { mode: "download"; sharerName: string } | { mode: "send"; items: DirectShareDialogItem[] },
    serverLimit: number | null = null,
): Promise<boolean> {
    if (SettingsStore.getValue("directShare.consented")) return true;
    const confirmed = await show({
        mode: options.mode,
        items: options.mode === "send" ? options.items : [],
        sharerName: options.mode === "download" ? options.sharerName : undefined,
        serverLimit,
    });
    if (confirmed) await SettingsStore.setValue("directShare.consented", null, SettingLevel.DEVICE, true);
    return confirmed;
}

/**
 * Asks before sending files directly, as the upload dialog does for ordinary files. The first time, this is the
 * explanation of what sharing directly means.
 */
export function confirmDirectShareSend(items: DirectShareDialogItem[], serverLimit: number | null): Promise<boolean> {
    if (!SettingsStore.getValue("directShare.consented")) {
        return askDirectShareConsent({ mode: "send", items }, serverLimit);
    }
    return show({ mode: "send", items, serverLimit });
}

/** Explains how direct sharing works, from a card's "Why?". */
export function explainDirectShare(): void {
    void show({ mode: "explain", items: [], serverLimit: null });
}
