/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import FocusLock from "react-focus-lock";
import { RecoveryKitView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import Modal from "../../../Modal";
import { RecoveryKitViewModel } from "../../../viewmodels/encryption/RecoveryKitViewModel";

interface Props {
    client: MatrixClient;
    onFinished(this: void): void;
}

/**
 * The recovery kit, hosted in Element's modal manager. The kit draws its own card and backdrop styling, so it uses a
 * plain focus trap instead of Element's dialog frame; it handles Escape itself.
 */
export function RecoveryKitDialog({ client, onFinished }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new RecoveryKitViewModel({ client, onFinished }));
    return (
        <FocusLock returnFocus={true} className="mx_RecoveryKitDialog">
            <RecoveryKitView vm={vm} />
        </FocusLock>
    );
}

/** Opens the recovery kit over the app. Clicking outside it does nothing: the kit asks for a choice. */
export function showRecoveryKit(client: MatrixClient): void {
    Modal.createDialog(RecoveryKitDialog, { client }, "mx_RecoveryKitDialog_wrapper", false, false, {
        onBeforeClose: async (reason) => reason !== "backgroundClick",
    });
}
