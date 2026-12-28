import React from "react";
import { composeStories } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import * as stories from "./ComposerLinkPreviewsView.stories";

const { Default, Loading, SeveralLinks } = composeStories(stories);

describe("ComposerLinkPreviewsView", () => {
    it.each([
        ["a preview", Default],
        ["one that is being made", Loading],
    ])("shows %s", (_name, Story) => {
        const { container } = render(<Story />);
        expect(container).toMatchSnapshot();
    });

    it("takes no room when there are no links", () => {
        const { container } = render(<Default items={[]} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("can send each link without its preview", () => {
        const remove = fn();
        render(<SeveralLinks remove={remove} />);
        fireEvent.click(screen.getAllByRole("button", { name: "Send without the preview" })[1]);
        expect(remove).toHaveBeenCalledExactlyOnceWith("https://news.example.org/in-kernel-parsing");
    });
});
