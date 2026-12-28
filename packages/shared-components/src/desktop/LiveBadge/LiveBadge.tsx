import React, { type HTMLAttributes, type JSX } from "react";
import classNames from "classnames";

import { useI18n } from "../../core/i18n/i18nContext";
import styles from "./LiveBadge.module.css";

/** Props for {@link LiveBadge}. */
export interface LiveBadgeProps extends HTMLAttributes<HTMLSpanElement> {
    /** `small` fits beside a name in a list, `medium` sits on a call tile. */
    size?: "small" | "medium";
}

/**
 * The red "LIVE" pill marking someone who is sharing their screen, as Discord shows it beside a streamer's name.
 * It only shows the word: say what it means in the label of whatever holds it.
 */
export function LiveBadge({ size = "small", className, ...props }: Readonly<LiveBadgeProps>): JSX.Element {
    const { translate: _t } = useI18n();
    return (
        <span className={classNames(styles.liveBadge, className)} data-size={size} {...props}>
            {_t("desktop|live_badge")}
        </span>
    );
}
