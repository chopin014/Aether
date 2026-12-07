/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** The game someone may be asked to stream: its name as they may see it, and its process. */
export interface StreamableGame {
    /** The running game's detection key, stable while it runs. */
    key: string;
    name: string;
    pid: number;
}
