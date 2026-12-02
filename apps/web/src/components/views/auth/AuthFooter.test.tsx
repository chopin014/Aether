/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { afterEach, describe, it, expect } from "vitest";
import { render, screen } from "test-utils-rtl";

import AuthFooter from "./AuthFooter";
import SdkConfig from "../../../SdkConfig";

describe("<AuthFooter />", () => {
    afterEach(() => {
        SdkConfig.reset();
    });

    it("renders nothing by default", () => {
        const { container } = render(<AuthFooter />);
        expect(container).toBeEmptyDOMElement();
        expect(screen.queryByRole("link")).toBeNull();
    });

    it("renders the links named in the config", () => {
        SdkConfig.put({
            branding: { auth_footer_links: [{ text: "Status", url: "https://status.example.org" }] },
        });
        render(<AuthFooter />);
        expect(screen.getAllByRole("link")).toHaveLength(1);
        expect(screen.getByRole("link", { name: "Status" })).toHaveAttribute("href", "https://status.example.org");
    });
});
