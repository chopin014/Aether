/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type CSSProperties, type JSX, useEffect, useState } from "react";

import styles from "./ArrivalView.module.css";

/** A small planet with a light going round it: the arrival's "working on it". */
export function OrbitSpinner(): JSX.Element {
    return (
        <span className={styles.orbitSpinner} aria-hidden="true">
            <span className={styles.orbitSpinnerPlanet} />
            <span className={styles.orbitSpinnerPath}>
                <span className={styles.orbitSpinnerMoon} />
            </span>
        </span>
    );
}

export function ArrowIcon(): JSX.Element {
    return (
        <svg className={styles.arrow} width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
                d="M5 12h13m0 0-5.5-5.5M18 12l-5.5 5.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

/** Style for something that rises into place `ms` after its stage's words start to arrive. */
export function at(ms: number): CSSProperties {
    return { "--at": `${ms}ms` } as CSSProperties;
}

/** How long a panel's words take to leave before the next step's words arrive, in ms. */
export const STEP_EXIT_MS = 340;

/**
 * The value whose content is on screen. When the value changes, the old content first plays its exit (while
 * `exiting` is true), then the new content takes its place.
 */
export function useShown<T>(value: T, exitMs = STEP_EXIT_MS): { shown: T; exiting: boolean } {
    const [shown, setShown] = useState(value);
    const [exiting, setExiting] = useState(false);
    useEffect(() => {
        if (value === shown) return;
        setExiting(true);
        const timer = window.setTimeout(() => {
            setShown(value);
            setExiting(false);
        }, exitMs);
        return () => window.clearTimeout(timer);
    }, [value, shown, exitMs]);
    return { shown, exiting };
}
