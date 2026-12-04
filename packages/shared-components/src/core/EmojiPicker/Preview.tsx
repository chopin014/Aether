/*
 * Copyright 2026 Element Creations Ltd.
 * Copyright 2020 The Matrix.org Foundation C.I.C.
 * Copyright 2019 Tulir Asokan <tulir@maunium.net>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React from "react";
import classNames from "classnames";

import styles from "./EmojiPicker.module.css";
import { isCustomEmoji, type PickerEmoji } from "./CustomEmoji";

interface IProps {
    /**
     * The emoji to preview.
     */
    emoji: PickerEmoji;
    /** For a custom emoji, the name of the category it is in, shown under its shortcode. */
    categoryName?: string;
}

/**
 * A preview of the selected emoji, showing the emoji itself, its name, and its shortcode.
 */
export const Preview: React.FC<IProps> = ({ emoji, categoryName }) => {
    if (isCustomEmoji(emoji)) {
        return (
            <div className={styles.footer}>
                <div className={styles.previewEmoji}>
                    <img className={styles.customImage} src={emoji.imageUrl} alt="" draggable={false} />
                </div>
                <div className={styles.previewText}>
                    <div className={classNames(styles.name, styles.previewName)}>:{emoji.shortcode}:</div>
                    {categoryName && <div className={styles.previewCategory}>{categoryName}</div>}
                </div>
            </div>
        );
    }

    const {
        unicode,
        label,
        shortcodes: [shortcode],
    } = emoji;

    return (
        <div className={styles.footer}>
            <div className={styles.previewEmoji}>{unicode}</div>
            <div className={styles.previewText}>
                <div className={classNames(styles.name, styles.previewName)}>{label}</div>
                <div className={styles.shortcode}>{shortcode}</div>
            </div>
        </div>
    );
};
