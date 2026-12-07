/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { CreateServerView, useCreateAutoDisposedViewModel, useViewModel } from "@element-hq/web-shared-components";
import { type Room } from "matrix-js-sdk/src/matrix";

import BaseDialog from "./BaseDialog";
import { CreateServerViewModel } from "../../../viewmodels/desktop/CreateServerViewModel";
import { MatrixClientPeg } from "../../../MatrixClientPeg";
import { useSettingValue } from "../../../hooks/useSettings";
import { UIFeature } from "../../../settings/UIFeature";
import { _t } from "../../../languageHandler";

/** Props for {@link CreateServerDialog}. */
interface CreateServerDialogProps {
    onFinished: () => void;
    /** A server whose Discord import stopped part way, to finish instead of adding a server. */
    resumeImport?: Room;
}

/**
 * Hosts the Discord-style flow for creating or joining a server. It stays open while a server is created; an import
 * from Discord can be closed part way, which pauses it.
 */
export function CreateServerDialog({ onFinished, resumeImport }: CreateServerDialogProps): JSX.Element {
    // Dialogs are rendered by Modal outside the client context, so the signed-in client comes from the peg, as in
    // CreateRoomDialog.
    const client = MatrixClientPeg.safeGet();
    const allowPublic = useSettingValue(UIFeature.AllowCreatingPublicSpaces);
    const vm = useCreateAutoDisposedViewModel(
        () => new CreateServerViewModel({ client, onFinished, canChooseAudience: allowPublic !== false, resumeImport }),
    );
    const { busy, step } = useViewModel(vm);
    const closable = !busy || step === "importing";
    return (
        <BaseDialog
            className="mx_CreateServerDialog"
            aria-label={_t("create_space|label")}
            onFinished={closable ? onFinished : undefined}
            hasCancel={closable}
        >
            <CreateServerView vm={vm} />
        </BaseDialog>
    );
}
