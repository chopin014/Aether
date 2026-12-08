import React, { type JSX, type SVGProps } from "react";
import classNames from "classnames";

import liveStyles from "../LiveIcons/LiveIcons.module.css";
import { useMaskId } from "../LiveIcons/useMaskId";

/**
 * A screen with a play mark, for watching and listening together; drawn like Compound's solid icons. Hovering its
 * button presses the play mark in and lets it spring back.
 */
export function WatchTogetherIcon({ className, ...props }: SVGProps<SVGSVGElement>): JSX.Element {
    const mask = useMaskId("watch-play");
    return (
        <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="currentColor"
            className={classNames(liveStyles.live, className)}
            {...props}
        >
            <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
                <rect width="24" height="24" fill="white" />
                <path
                    className={liveStyles.watchPlay}
                    d="M9.8 6.6v6.8c0 .6.7 1 1.2.7l5.2-3.4c.5-.3.5-1 0-1.4L11 5.9c-.5-.3-1.2 0-1.2.7Z"
                />
            </mask>
            <rect x="2" y="3" width="20" height="14" rx="2.5" mask={`url(#${mask})`} />
            <rect x="7" y="19" width="10" height="2" rx="1" />
        </svg>
    );
}
