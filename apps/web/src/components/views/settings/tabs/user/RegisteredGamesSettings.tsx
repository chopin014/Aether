/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { RegisteredGamesView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { getActivitySource } from "../../../../../activities/presence/currentActivitySource";
import { RegisteredGamesViewModel } from "../../../../../viewmodels/activities/RegisteredGamesViewModel";

/** Owns the registered games page model for the lifetime of the settings tab. */
export function RegisteredGamesSettings(): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new RegisteredGamesViewModel({ source: getActivitySource() }));
    return <RegisteredGamesView vm={vm} />;
}
