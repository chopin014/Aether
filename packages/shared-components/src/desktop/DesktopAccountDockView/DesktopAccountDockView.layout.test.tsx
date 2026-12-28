import "@vector-im/compound-design-tokens/assets/web/css/compound-design-tokens.css";
import "@vector-im/compound-web/dist/style.css";

import React from "react";
import { composeStories } from "@storybook/react-vite";
import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@test-utils";
import userEvent from "@testing-library/user-event";

import * as stories from "./DesktopAccountDockView.stories";

const { Speaking, WithStatus } = composeStories(stories);

/** The avatar's box, which the round voice ring fills. */
const ringSize = (container: HTMLElement): number[] => {
    const { width, height } = container.querySelector("[data-voice-activity]")!.getBoundingClientRect();
    return [width, height];
};

describe("DesktopAccountDockView layout", () => {
    it("keeps the avatar and its voice ring round while a custom status is set", () => {
        const plain = render(<Speaking />);
        expect(ringSize(plain.container)).toEqual([38, 38]);
        const dockHeight = plain.container.getBoundingClientRect().height;
        plain.unmount();

        const { container } = render(<WithStatus />);
        expect(ringSize(container)).toEqual([38, 38]);
        expect(container.getBoundingClientRect().height).toBe(dockHeight);
    });

    it("shows the custom status in place of the presence label", () => {
        render(<WithStatus />);
        expect(screen.getByText("📞 On a call")).toBeVisible();
        expect(screen.queryByText("Online")).not.toBeInTheDocument();
    });

    it("shows a custom status without presence, and the account ID on focus", async () => {
        render(<WithStatus presence={undefined} voice={undefined} />);
        expect(screen.getByText("📞 On a call")).toBeVisible();
        expect(screen.getByText("@alice:example.org")).not.toBeVisible();
        for (let i = 0; i < 12 && document.activeElement?.getAttribute("aria-label") !== "User menu"; i++)
            await userEvent.tab();
        await waitFor(() => expect(screen.getByText("@alice:example.org")).toBeVisible());
        await waitFor(() => expect(screen.getByText("📞 On a call")).not.toBeVisible());
    });
});
