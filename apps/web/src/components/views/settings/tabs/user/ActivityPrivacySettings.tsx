/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { ActivityPrivacyView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../../../../contexts/MatrixClientContext";
import { getActivitySource } from "../../../../../activities/presence/currentActivitySource";
import { ActivityPrivacyViewModel } from "../../../../../viewmodels/activities/ActivityPrivacyViewModel";

/** Owns the activity privacy page model for the lifetime of the settings tab. */
export function ActivityPrivacySettings(): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(
        () => new ActivityPrivacyViewModel({ client, source: getActivitySource() }),
    );
    return <ActivityPrivacyView vm={vm} />;
}
