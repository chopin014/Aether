import React, { type JSX, type ReactNode } from "react";
import classNames from "classnames";
import { Tooltip } from "@vector-im/compound-web";

import styles from "./FileCard.module.css";

interface FileCardProgressProps {
    /** What is going on, or what clicking does. */
    label: string;
    /** How far along it is, from 0 to 1, or null when that is not known. */
    progress: number | null;
    /** What clicking does, such as stopping it; nothing when not given. */
    onClick?: () => void;
    children: ReactNode;
}

/** A round icon at the end of a card with a ring around it that fills as a file goes to or comes from the server. */
export function FileCardProgress({ label, progress, onClick, children }: FileCardProgressProps): JSX.Element {
    const percent = progress === null ? 25 : Math.max(0, Math.min(1, progress)) * 100;
    const ring = (
        <svg
            className={classNames(styles.progressRing, progress === null && styles.spinning)}
            viewBox="0 0 36 36"
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress === null ? undefined : Math.floor(percent)}
        >
            <circle className={styles.progressTrack} cx="18" cy="18" r="16" />
            <circle
                className={styles.progressValue}
                cx="18"
                cy="18"
                r="16"
                pathLength={100}
                strokeDasharray={`${percent} 100`}
            />
        </svg>
    );
    return (
        <span className={styles.progress}>
            {ring}
            {onClick ? (
                <Tooltip label={label}>
                    <button
                        type="button"
                        className={classNames(styles.iconButton, styles.plain)}
                        onClick={onClick}
                        aria-label={label}
                    >
                        {children}
                    </button>
                </Tooltip>
            ) : (
                <span className={classNames(styles.iconButton, styles.mark)} aria-hidden>
                    {children}
                </span>
            )}
        </span>
    );
}
