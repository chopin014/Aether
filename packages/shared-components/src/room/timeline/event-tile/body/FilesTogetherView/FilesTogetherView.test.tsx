import React from "react";
import { composeStories } from "@storybook/react-vite";
import { describe, expect, it } from "vitest";
import { fn } from "storybook/test";
import { fireEvent, render, screen } from "@test-utils";

import * as stories from "./FilesTogetherView.stories";

const { Default, Downloading, Failed, SizeUnknown } = composeStories(stories);

describe("FilesTogetherView", () => {
    it("says what the files add up to and downloads them all", () => {
        const downloadAll = fn();
        render(<Default downloadAll={downloadAll} />);
        expect(screen.getByText("3 files · 48.4 MB")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Download all" }));
        expect(downloadAll).toHaveBeenCalled();
    });

    it("leaves out a size it does not know", () => {
        render(<SizeUnknown />);
        expect(screen.getByText("3 files")).toBeInTheDocument();
    });

    it("says how far the download is, without a second one on offer", () => {
        render(<Downloading />);
        expect(screen.getByText("Downloading 2 of 3")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Download all" })).toBeNull();
    });

    it("offers the ones that did not come again", () => {
        const downloadAll = fn();
        render(<Failed downloadAll={downloadAll} />);
        expect(screen.getByText("Couldn't download 2 files")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(downloadAll).toHaveBeenCalled();
    });
});
