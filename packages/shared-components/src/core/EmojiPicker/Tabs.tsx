/*
 * Copyright 2026 Element Creations Ltd.
 * Copyright 2020 The Matrix.org Foundation C.I.C.
 * Copyright 2019 Tulir Asokan <tulir@maunium.net>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { useCallback, useRef } from "react";
import classNames from "classnames";

import { _t } from "../i18n/i18n";
import { RovingAction, type RovingTabIndexProviderProps } from "../roving";
import styles from "./EmojiPicker.module.css";

/** A tab of the rail: a category of the picker. */
export interface TabCategory {
    id: string;
    /** The category's name, already translated. */
    label: string;
    /** What the tab shows: an emoji, or a pack's image. */
    icon: React.ReactNode;
}

interface Props {
    /**
     * The categories to display in the tab bar.
     */
    categories: TabCategory[];
    /**
     * The categories that are enabled and can be selected. Disabled categories will be rendered but not selectable.
     */
    enabledCategories: string[];
    /**
     * The currently selected category.
     */
    selectedCategory: string;
    /**
     * Called when a category tab is clicked.
     *
     * @param id - The id of the category that was clicked.
     */
    onAnchorClick: (id: string) => void;
    /**
     * Id of the scrollable picker body that the tabs control (for aria-controls).
     */
    pickerBodyId: string;
    /**
     * Optional action resolver used to map keyboard events to
     * {@link RovingAction} values, e.g. to apply app-level custom keybindings.
     *
     * When omitted, a default mapping based on `KeyboardEvent.key` is used.
     */
    getAction?: RovingTabIndexProviderProps["getAction"];
}

const getDefaultAction = (ev: React.KeyboardEvent): RovingAction | undefined => {
    switch (ev.key) {
        case "ArrowLeft":
            return RovingAction.ArrowLeft;
        case "ArrowRight":
            return RovingAction.ArrowRight;
        case "ArrowUp":
            return RovingAction.ArrowUp;
        case "ArrowDown":
            return RovingAction.ArrowDown;
        case "Home":
            return RovingAction.Home;
        case "End":
            return RovingAction.End;
        default:
            return undefined;
    }
};

/**
 * The rail down the side of the emoji picker with a tab for each category, like Discord's.
 */
export const Tabs: React.FC<Props> = ({
    categories,
    enabledCategories,
    selectedCategory,
    onAnchorClick,
    pickerBodyId,
    getAction,
}) => {
    const findNearestEnabled = useCallback(
        (index: number, delta: number): number | undefined => {
            index += categories.length;
            const cats = [...categories, ...categories, ...categories];

            while (index < cats.length && index >= 0) {
                if (enabledCategories.includes(cats[index].id)) return index % categories.length;
                index += delta > 0 ? 1 : -1;
            }
        },
        [categories, enabledCategories],
    );

    const changeCategoryAbsolute = useCallback(
        (index: number, delta = 1): void => {
            const category = categories[findNearestEnabled(index, delta)!];
            if (category) {
                onAnchorClick(category.id);
                tabRefs.current.get(category.id)?.focus();
            }
        },
        [categories, findNearestEnabled, onAnchorClick],
    );

    const changeCategoryRelative = useCallback(
        (delta: number): void => {
            // Move to the next/previous category using the selected as the current.
            const current = categories.findIndex((c) => c.id === selectedCategory);
            changeCategoryAbsolute(current + delta, delta);
        },
        [categories, selectedCategory, changeCategoryAbsolute],
    );

    // Implements ARIA Tabs with Automatic Activation pattern
    // https://www.w3.org/TR/wai-aria-practices/examples/tabs/tabs-1/tabs.html
    const onKeyDown = useCallback(
        (ev: React.KeyboardEvent): void => {
            let handled = true;

            const action = getAction?.(ev) ?? getDefaultAction(ev);
            // The tabs run down the side of the picker, so up and down move between them as left and right do.
            switch (action) {
                case RovingAction.ArrowLeft:
                case RovingAction.ArrowUp:
                    changeCategoryRelative(-1);
                    break;
                case RovingAction.ArrowRight:
                case RovingAction.ArrowDown:
                    changeCategoryRelative(1);
                    break;

                case RovingAction.Home:
                    changeCategoryAbsolute(0);
                    break;
                case RovingAction.End:
                    changeCategoryAbsolute(categories.length - 1, -1);
                    break;
                default:
                    handled = false;
            }

            if (handled) {
                ev.preventDefault();
                ev.stopPropagation();
            }
        },
        [getAction, changeCategoryRelative, changeCategoryAbsolute, categories.length],
    );

    // The tab buttons by category, so keyboard moves can focus the tab they select.
    const tabRefs = useRef(new Map<string, HTMLButtonElement>());

    return (
        <nav
            className={styles.header}
            role="tablist"
            aria-label={_t("emoji|categories")}
            aria-orientation="vertical"
            onKeyDown={onKeyDown}
        >
            {categories.map((category) => {
                const classes = classNames(styles.anchor, {
                    [styles.anchorSelected]: category.id === selectedCategory,
                });
                return (
                    <button
                        type="button"
                        disabled={!enabledCategories.includes(category.id)}
                        key={category.id}
                        ref={(node) => {
                            if (node) tabRefs.current.set(category.id, node);
                            else tabRefs.current.delete(category.id);
                        }}
                        className={classes}
                        onClick={() => onAnchorClick(category.id)}
                        title={category.label}
                        role="tab"
                        tabIndex={category.id === selectedCategory ? 0 : -1} // roving
                        aria-selected={category.id === selectedCategory}
                        // Normally with tabs, this would be the ID of a tabpanel role but this isn't a real
                        // tab control, it controls a scroller and virtuoso doesn't render sections that are
                        // off screen so they may not be in the DOM anyway. We point it at the whole scrollable
                        // region instead.
                        aria-controls={pickerBodyId}
                    >
                        {category.icon}
                    </button>
                );
            })}
        </nav>
    );
};
