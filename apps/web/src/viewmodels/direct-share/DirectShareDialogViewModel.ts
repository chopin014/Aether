/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type DirectShareDialogViewModel as DirectShareDialogViewModelInterface,
    type DirectShareDialogViewSnapshot,
} from "@element-hq/web-shared-components";

export interface DirectShareDialogViewModelProps extends DirectShareDialogViewSnapshot {
    /** Closes the dialog, saying whether the user went ahead. */
    onFinished: (confirmed: boolean) => void;
}

/** The dialog that explains direct sharing before it first happens, or when asked. */
export class DirectShareDialogViewModel
    extends BaseViewModel<DirectShareDialogViewSnapshot, DirectShareDialogViewModelProps>
    implements DirectShareDialogViewModelInterface
{
    public constructor(props: DirectShareDialogViewModelProps) {
        const { onFinished: _, ...snapshot } = props;
        super(props, snapshot);
    }

    public confirm = (): void => {
        this.props.onFinished(true);
    };

    public cancel = (): void => {
        this.props.onFinished(false);
    };
}
