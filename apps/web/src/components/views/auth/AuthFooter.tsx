/*
Copyright 2019-2024 New Vector Ltd.
Copyright 2019 The Matrix.org Foundation C.I.C.
Copyright 2015, 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type ReactElement } from "react";

import SdkConfig from "../../../SdkConfig";

/**
 * Footer of the sign-in screens. Aether ships no footer links, so it renders nothing unless the config's
 * `branding.auth_footer_links` names some.
 */
const AuthFooter = (): ReactElement | null => {
    const links = SdkConfig.getObject("branding")?.get("auth_footer_links") ?? [];
    if (links.length === 0) return null;

    return (
        <footer className="mx_AuthFooter" role="contentinfo">
            {links.map((linkEntry) => (
                <a href={linkEntry.url} key={linkEntry.text} target="_blank" rel="noreferrer noopener">
                    {linkEntry.text}
                </a>
            ))}
        </footer>
    );
};

export default AuthFooter;
