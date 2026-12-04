/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useId, useRef } from "react";
import { SearchIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import { Heading } from "@vector-im/compound-web";

import styles from "./StickerPickerView.module.css";
import { type ViewModel, useViewModel } from "../../../core/viewmodel";
import { useI18n } from "../../../core/i18n/i18nContext";

/** A sticker the picker offers. */
export interface StickerPickerSticker {
    /** Unique within its category: what {@link StickerPickerViewActions.sendSticker} gets. */
    key: string;
    /** The sticker's shortcode, without colons. */
    shortcode: string;
    /** A description of the sticker for screen readers, when its pack has one. */
    description?: string;
    /** The web address of the image to show. */
    imageUrl: string;
}

/** A group of stickers with its own heading, such as one pack. */
export interface StickerPickerCategory {
    /** Unique among the categories. */
    id: string;
    name: string;
    /** The web address of the group's icon. The rail shows the first sticker when there is none. */
    iconUrl?: string;
    stickers: StickerPickerSticker[];
}

export interface StickerPickerViewSnapshot {
    /** The search text. */
    query: string;
    /** The groups with the stickers that match the search, empty groups left out. */
    categories: StickerPickerCategory[];
}

export interface StickerPickerViewActions {
    /** Change the search text. */
    setQuery: (query: string) => void;
    /** Send the sticker with this key from this category. */
    sendSticker: (categoryId: string, key: string) => void;
}

/** The view model for {@link StickerPickerView}. */
export type StickerPickerViewModel = ViewModel<StickerPickerViewSnapshot, StickerPickerViewActions>;

interface StickerPickerViewProps {
    /** The view model for the sticker picker. */
    vm: StickerPickerViewModel;
}

/**
 * A searchable grid of stickers, grouped by pack, with a rail of pack icons to jump between groups, like Discord's.
 *
 * @example
 * ```tsx
 * <StickerPickerView vm={stickerPickerViewModel} />
 * ```
 */
export function StickerPickerView({ vm }: Readonly<StickerPickerViewProps>): JSX.Element {
    const { translate: _t } = useI18n();
    const { query, categories } = useViewModel(vm);
    const idBase = useId();
    const sectionRefs = useRef(new Map<string, HTMLElement>());

    return (
        <section className={styles.picker} aria-label={_t("composer|sticker_picker|label")}>
            {categories.length > 1 && (
                <nav className={styles.rail} aria-label={_t("composer|sticker_picker|packs")}>
                    {categories.map((category) => {
                        const icon = category.iconUrl ?? category.stickers[0]?.imageUrl;
                        return (
                            <button
                                key={category.id}
                                type="button"
                                className={styles.railButton}
                                title={category.name}
                                aria-label={category.name}
                                onClick={() => sectionRefs.current.get(category.id)?.scrollIntoView({ block: "start" })}
                            >
                                {icon && <img src={icon} alt="" draggable={false} />}
                            </button>
                        );
                    })}
                </nav>
            )}
            <div className={styles.main}>
                <div className={styles.search}>
                    <input
                        // The picker opens from a button, so typing straight away searches.
                        autoFocus
                        type="search"
                        value={query}
                        placeholder={_t("composer|sticker_picker|search")}
                        aria-label={_t("composer|sticker_picker|search")}
                        onChange={(ev) => vm.setQuery(ev.target.value)}
                    />
                    <SearchIcon className={styles.searchIcon} aria-hidden />
                </div>
                <div className={styles.body}>
                    {categories.length === 0 && (
                        <p className={styles.empty}>{_t("composer|sticker_picker|no_results")}</p>
                    )}
                    {categories.map((category) => {
                        const headingId = `${idBase}-${category.id}`;
                        return (
                            <section
                                key={category.id}
                                aria-labelledby={headingId}
                                ref={(node) => {
                                    if (node) sectionRefs.current.set(category.id, node);
                                    else sectionRefs.current.delete(category.id);
                                }}
                            >
                                <Heading as="h3" id={headingId} className={styles.heading}>
                                    {category.name}
                                </Heading>
                                <div className={styles.grid}>
                                    {category.stickers.map((sticker) => (
                                        <button
                                            key={sticker.key}
                                            type="button"
                                            className={styles.sticker}
                                            title={`:${sticker.shortcode}:`}
                                            onClick={() => vm.sendSticker(category.id, sticker.key)}
                                        >
                                            <img
                                                src={sticker.imageUrl}
                                                alt={sticker.description ?? `:${sticker.shortcode}:`}
                                                loading="lazy"
                                                decoding="async"
                                                draggable={false}
                                            />
                                        </button>
                                    ))}
                                </div>
                            </section>
                        );
                    })}
                </div>
            </div>
        </section>
    );
}
