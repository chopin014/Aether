/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Discord's answer when asked for a server template: its HTTP status and its JSON body, or null if it had none. */
export interface DiscordTemplateFetchResult {
    status: number;
    body: unknown;
}
