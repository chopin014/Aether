/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { DiscoverPreviewView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import BaseDialog from "../dialogs/BaseDialog";
import {
    type DiscoverPreviewTarget,
    DiscoverPreviewViewModel,
} from "../../../viewmodels/discover/DiscoverPreviewViewModel";

interface Props {
    client: MatrixClient;
    target: DiscoverPreviewTarget;
    onFinished(this: void): void;
}

/** The preview of a public community from Discover, hosted in Element's modal manager for its focus trap. */
export function DesktopDiscoverPreviewDialog({ client, target, onFinished }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new DiscoverPreviewViewModel({ client, target, onFinished }));
    return (
        <BaseDialog
            className="mx_DesktopDiscoverPreviewDialog"
            fixedWidth={false}
            hasCancel
            onFinished={onFinished}
            aria-label={target.entry.name}
        >
            <DiscoverPreviewView vm={vm} />
        </BaseDialog>
    );
}
