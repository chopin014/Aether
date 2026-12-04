/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { DesktopActivitiesConfig, DesktopActivitiesState, DesktopGameSearchResult } from "shared-types";

/** Messages from the main process to the detection process. */
export type ActivitiesHostRequest =
    | { type: "configure"; config: DesktopActivitiesConfig }
    | { type: "search"; id: number; query: string; limit: number };

/** Messages from the detection process to the main process. */
export type ActivitiesHostResponse =
    | { type: "state"; state: DesktopActivitiesState }
    | { type: "search-result"; id: number; results: DesktopGameSearchResult[] };
