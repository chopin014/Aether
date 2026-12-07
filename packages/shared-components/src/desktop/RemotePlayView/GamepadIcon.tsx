/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, type SVGProps } from "react";

/** A game controller, drawn in the current text colour. */
export function GamepadIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
            <path d="M7.5 6h9a5.5 5.5 0 0 1 5.4 6.5l-.9 4.8a2.6 2.6 0 0 1-4.5 1.2L14.3 16H9.7l-2.2 2.5A2.6 2.6 0 0 1 3 17.3l-.9-4.8A5.5 5.5 0 0 1 7.5 6Zm0 3.25a.75.75 0 0 0-.75.75v1.25H5.5a.75.75 0 0 0 0 1.5h1.25V14a.75.75 0 0 0 1.5 0v-1.25H9.5a.75.75 0 0 0 0-1.5H8.25V10a.75.75 0 0 0-.75-.75Zm8.75.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm-1.75 2.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" />
        </svg>
    );
}
