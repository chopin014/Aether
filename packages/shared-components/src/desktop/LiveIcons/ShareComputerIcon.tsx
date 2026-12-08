import React, { type JSX, type SVGProps } from "react";
import classNames from "classnames";

import styles from "./LiveIcons.module.css";
import { useMaskId } from "./useMaskId";

/**
 * A solid computer screen with a pointer cut out of it, for sharing the computer so others can use it. Hovering its
 * button makes the pointer glide in and click.
 */
export function ShareComputerIcon({ className, ...props }: SVGProps<SVGSVGElement>): JSX.Element {
    const mask = useMaskId("computer-pointer");
    return (
        <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            className={classNames(styles.live, className)}
            {...props}
        >
            <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
                <rect width="24" height="24" fill="white" />
                <circle className={styles.pointerClick} cx="10" cy="6.5" r="2.5" />
                <path className={styles.pointer} d="M10 6.5v7.6l2-1.9 1.3 2.9 1.5-.7-1.3-2.8h2.8L10 6.5Z" />
            </mask>
            <rect x="2" y="3" width="20" height="14" rx="2.5" mask={`url(#${mask})`} />
            <rect x="7" y="19" width="10" height="2" rx="1" />
        </svg>
    );
}
