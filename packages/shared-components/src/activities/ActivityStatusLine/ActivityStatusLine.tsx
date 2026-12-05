/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import classNames from "classnames";

import { useI18n } from "../../core/i18n/i18nContext";
import { ActivityKindIcon, type ActivityCardKind } from "../ActivityCard";
import styles from "./ActivityStatusLine.module.css";

/** One thing a person is doing, as the member list names it. */
export interface ActivityStatusItem {
    kind: ActivityCardKind;
    name: string;
}

/** Properties of {@link ActivityStatusLine}. */
export interface ActivityStatusLineProps {
    /** Everything the person is doing, most important first. Only the first is written out. */
    items: ActivityStatusItem[];
    className?: string;
}

/** "Playing VALORANT", "Listening to Spotify": the full sentence for an item, for tooltips and screen readers. */
export function useActivitySentence(): (item: ActivityStatusItem) => string {
    const { translate: _t } = useI18n();
    return ({ kind, name }) => {
        switch (kind) {
            case "playing":
                return _t("activities|sentence|playing", { name });
            case "listening":
                return _t("activities|sentence|listening", { name });
            case "watching":
                return _t("activities|sentence|watching", { name });
            case "streaming":
                return _t("activities|sentence|streaming", { name });
            case "competing":
                return _t("activities|sentence|competing", { name });
            case "voice":
                return _t("activities|sentence|voice", { name });
        }
    };
}

/**
 * The line under a member's name: an icon and the most important thing they are doing, with "+N" when there is
 * more, like Discord's member list. Renders nothing when there is nothing to say.
 */
export function ActivityStatusLine({ items, className }: ActivityStatusLineProps): JSX.Element | null {
    const sentence = useActivitySentence();
    const first = items[0];
    if (!first) return null;
    const more = items.length - 1;
    const all = items.map(sentence).join("\n");
    return (
        <span className={classNames(styles.line, className)} title={all} data-kind={first.kind}>
            <ActivityKindIcon kind={first.kind} className={styles.icon} />
            <span className={styles.visuallyHidden}>{items.map(sentence).join(", ")}</span>
            <span className={styles.name} aria-hidden="true">
                {first.name}
            </span>
            {more > 0 && (
                <span className={styles.more} aria-hidden="true">
                    +{more}
                </span>
            )}
        </span>
    );
}
