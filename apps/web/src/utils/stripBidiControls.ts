/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Removes invisible directional controls from user and room labels. */
export function stripBidiControls(value: string): string {
    return value.replace(/\p{Bidi_Control}/gu, "");
}
