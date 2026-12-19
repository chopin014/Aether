import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@test-utils";

import { LiveBadge } from "./LiveBadge";

describe("LiveBadge", () => {
    it("says LIVE, small by default", () => {
        render(<LiveBadge data-testid="badge" />);
        const badge = screen.getByTestId("badge");
        expect(badge).toHaveTextContent("LIVE");
        expect(badge).toHaveAttribute("data-size", "small");
    });

    it("takes a size and the attributes of the element", () => {
        render(<LiveBadge size="medium" aria-hidden="true" className="extra" data-testid="badge" />);
        const badge = screen.getByTestId("badge");
        expect(badge).toHaveAttribute("data-size", "medium");
        expect(badge).toHaveAttribute("aria-hidden", "true");
        expect(badge).toHaveClass("extra");
    });
});
