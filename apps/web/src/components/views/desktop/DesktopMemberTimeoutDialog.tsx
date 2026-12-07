/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { MemberTimeoutDialogView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import BaseDialog from "../dialogs/BaseDialog";
import Modal from "../../../Modal";
import { MemberTimeoutDialogViewModel } from "../../../viewmodels/roles/MemberTimeoutDialogViewModel";
import { _t } from "../../../languageHandler";

interface Props {
    client: MatrixClient;
    server: Room;
    userId: string;
    onFinished(this: void): void;
}

/** Time a member out of a server, hosted in Element's modal manager for its focus trap and Escape handling. */
export function DesktopMemberTimeoutDialog({ client, server, userId, onFinished }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () => new MemberTimeoutDialogViewModel({ client, server, userId, onFinished }),
    );
    return (
        <BaseDialog
            className="mx_DesktopMemberTimeoutDialog"
            fixedWidth={false}
            hasCancel
            onFinished={onFinished}
            aria-label={_t("roles|timeout_dialog_label")}
        >
            <MemberTimeoutDialogView vm={vm} />
        </BaseDialog>
    );
}

/** Opens the dialog that times `userId` out of `server`. */
export function showMemberTimeoutDialog(client: MatrixClient, server: Room, userId: string): void {
    Modal.createDialog(DesktopMemberTimeoutDialog, { client, server, userId });
}
