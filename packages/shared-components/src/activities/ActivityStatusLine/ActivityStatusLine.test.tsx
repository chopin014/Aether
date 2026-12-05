/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@test-utils";
import { composeStories } from "@storybook/react-vite";

import * as stories from "./ActivityStatusLine.stories";
import { ActivityStatusLine } from "./ActivityStatusLine";

const { Playing, SeveralThings } = composeStories(stories);

describe("ActivityStatusLine", () => {
    it("names one activity with a sentence for screen readers", () => {
        render(<Playing />);
        expect(screen.getByText("inZOI")).toBeVisible();
        expect(screen.getByText("Playing inZOI")).toBeInTheDocument();
    });

    it("counts the rest and lists everything in the tooltip", () => {
        const { container } = render(<SeveralThings />);
        expect(screen.getByText("+2")).toBeVisible();
        expect(container.firstElementChild).toHaveAttribute(
            "title",
            "Playing Subnautica 2 with Medal\nListening to Spotify\nIn voice: General",
        );
    });

    it("renders nothing without activity", () => {
        const { container } = render(<ActivityStatusLine items={[]} />);
        expect(container).toBeEmptyDOMElement();
    });
});
