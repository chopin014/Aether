// @vitest-environment jsdom

import React, { Component, type JSX, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "test-utils-rtl";
import userEvent from "@testing-library/user-event";
import { Tooltip, TooltipProvider } from "@vector-im/compound-web";

/** The tooltip on screen, if any. */
const shown = (text: string): HTMLElement | null => screen.queryByText(text);

function renderTooltip(tooltip: JSX.Element): ReturnType<typeof render> {
    return render(tooltip, { wrapper: TooltipProvider });
}

// Tested here because our patch to compound-web is what keeps a tooltip nobody has used down to its trigger.
describe("a tooltip that has not been used yet", () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    const user = (): ReturnType<typeof userEvent.setup> => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const settle = (ms: number): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

    it("is only its trigger, named by the label", () => {
        const windowListener = vi.spyOn(window, "addEventListener");
        const { container } = renderTooltip(
            <Tooltip label="Mute">
                <button>Icon</button>
            </Tooltip>,
        );
        expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
        expect(container.innerHTML).toBe('<button aria-label="Mute">Icon</button>');
        expect(document.body.children).toHaveLength(1);
        expect(windowListener).not.toHaveBeenCalledWith("blur", expect.anything());
    });

    it("accepts a class component as its trigger, whose ref is not an element", () => {
        class Tile extends Component {
            public render(): ReactNode {
                return <div>Recording</div>;
            }
        }
        renderTooltip(
            <Tooltip label="Record">
                <Tile />
            </Tooltip>,
        );
        expect(screen.getByText("Recording")).toBeInTheDocument();
    });

    it("shows on the first hover after the usual delay, keeping the trigger's element, and hides after", async () => {
        const pointer = user();
        renderTooltip(
            <Tooltip label="Mute">
                <button>Icon</button>
            </Tooltip>,
        );
        const button = screen.getByRole("button");
        await pointer.hover(button);
        expect(shown("Mute")).toBeNull();
        await settle(500);
        expect(shown("Mute")).toBeVisible();
        expect(screen.getByRole("button", { name: "Mute" })).toBe(button);

        await pointer.unhover(button);
        await settle(500);
        expect(shown("Mute")).toBeNull();

        await pointer.hover(button);
        await settle(500);
        expect(shown("Mute")).toBeVisible();
    });

    it("does not show when the pointer has already left as it starts", async () => {
        renderTooltip(
            <Tooltip label="Mute">
                <button>Icon</button>
            </Tooltip>,
        );
        const button = screen.getByRole("button");
        act(() => {
            button.dispatchEvent(new MouseEvent("pointerenter"));
            button.dispatchEvent(new MouseEvent("pointerleave"));
        });
        await settle(1000);
        expect(shown("Mute")).toBeNull();
    });

    // Some Linux machines report an ordinary mouse as a pen.
    it.each(["mouse", "pen"])("shows on the first hover with a %s", async (pointerType) => {
        renderTooltip(
            <Tooltip label="Mute">
                <button>Icon</button>
            </Tooltip>,
        );
        const enter = Object.assign(new MouseEvent("pointerenter"), { pointerType });
        act(() => void screen.getByRole("button").dispatchEvent(enter));
        await settle(500);
        expect(shown("Mute")).toBeVisible();
    });

    it("shows for a new trigger element that replaces one it was used on", async () => {
        const pointer = user();
        const button = (key: string): JSX.Element => (
            <Tooltip label="Mute">
                <button key={key}>Icon</button>
            </Tooltip>
        );
        const { rerender } = renderTooltip(button("first"));
        const first = screen.getByRole("button");
        await pointer.hover(first);
        await settle(500);
        await pointer.unhover(first);
        await settle(500);
        expect(shown("Mute")).toBeNull();

        rerender(button("second"));
        expect(screen.getByRole("button")).not.toBe(first);
        await pointer.hover(screen.getByRole("button"));
        await settle(500);
        expect(shown("Mute")).toBeVisible();
    });

    it("shows at once on the first hover of a trigger that is not interactive", async () => {
        renderTooltip(
            <Tooltip description="Verified" isTriggerInteractive={false}>
                <span>Alice</span>
            </Tooltip>,
        );
        expect(shown("Verified")).toBeNull();
        await user().hover(screen.getByText("Alice"));
        expect(shown("Verified")).toBeVisible();
    });

    it("shows on the first keyboard focus, and closes with Escape", async () => {
        const keyboard = user();
        const onFocus = vi.fn();
        renderTooltip(
            <Tooltip description="Opens the menu">
                <button onFocus={onFocus}>Menu</button>
            </Tooltip>,
        );
        await keyboard.tab();
        expect(shown("Opens the menu")).toBeVisible();
        expect(screen.getByRole("button", { name: "Menu" })).toHaveAccessibleDescription("Opens the menu");
        expect(onFocus).toHaveBeenCalledOnce();
        await keyboard.keyboard("{Escape}");
        expect(shown("Opens the menu")).toBeNull();
    });

    it("shows on the first long press, not on a tap", async () => {
        renderTooltip(
            <Tooltip label="Mute">
                <button>Icon</button>
            </Tooltip>,
        );
        const button = screen.getByRole("button");
        fireEvent.touchStart(button);
        await settle(100);
        fireEvent.touchEnd(button);
        await settle(1000);
        expect(shown("Mute")).toBeNull();

        fireEvent.touchStart(button);
        await settle(600);
        expect(shown("Mute")).toBeVisible();
    });

    it("follows a changed label, trigger and open state", async () => {
        const button = (label: string, open?: boolean): JSX.Element => (
            <Tooltip label={label} open={open}>
                <button>Icon</button>
            </Tooltip>
        );
        const { rerender } = renderTooltip(button("Mute"));
        const element = screen.getByRole("button", { name: "Mute" });
        rerender(button("Unmute"));
        expect(screen.getByRole("button", { name: "Unmute" })).toBe(element);
        rerender(button("Unmute", true));
        expect(screen.getByText("Unmute")).toBeVisible();
        expect(screen.getByRole("button", { name: "Unmute" })).toBe(element);
        rerender(button("Unmute", false));
        expect(shown("Unmute")).toBeNull();
    });

    it("describes its trigger with the caption from the start", () => {
        renderTooltip(
            <Tooltip label="Search" caption="Ctrl + K">
                <button>Icon</button>
            </Tooltip>,
        );
        expect(screen.getByRole("button", { name: "Search" })).toHaveAccessibleDescription("Ctrl + K");
    });

    it("leaves a trigger the name and description it refers to itself, before and after its first use", async () => {
        const pointer = user();
        renderTooltip(
            <>
                <span id="name">Device name</span>
                <span id="description">Shown to others</span>
                <Tooltip label="Rename">
                    <input aria-labelledby="name" aria-describedby="description" />
                </Tooltip>
            </>,
        );
        const input = screen.getByRole("textbox", { name: "Device name" });
        expect(input).toHaveAccessibleDescription("Shown to others");
        await pointer.hover(input);
        await settle(500);
        expect(shown("Rename")).toBeVisible();
        expect(input).toHaveAccessibleName("Device name");
        expect(input).toHaveAccessibleDescription("Shown to others");
    });

    it("hands the trigger's element to its own ref", () => {
        const ref = React.createRef<HTMLButtonElement>();
        renderTooltip(
            <Tooltip label="Mute">
                <button ref={ref}>Icon</button>
            </Tooltip>,
        );
        expect(ref.current).toBe(screen.getByRole("button"));
    });
});
