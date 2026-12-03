/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, type SVGProps } from "react";
import HeadphonesSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/headphones-solid";
import PlaySolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/play-solid";
import ShareScreenSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/share-screen-solid";
import FavouriteSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/favourite-solid";
import VolumeOnSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/volume-on-solid";

/** What someone is doing, as the activity screens tell kinds apart. */
export type ActivityCardKind = "playing" | "streaming" | "listening" | "watching" | "competing" | "voice";

/** A game controller. Compound has no game icon, so it is drawn here on the same 24px grid. */
export function GameControllerIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="1em" height="1em" {...props}>
            <path d="M7.5 6h9a5.5 5.5 0 0 1 5.37 6.7l-1.06 4.77a2.6 2.6 0 0 1-4.53 1.1L14.4 16.2h-4.8l-1.88 2.37a2.6 2.6 0 0 1-4.53-1.1L2.13 12.7A5.5 5.5 0 0 1 7.5 6Zm0 3.25a.75.75 0 0 0-.75.75v1.25H5.5a.75.75 0 0 0 0 1.5h1.25V14a.75.75 0 0 0 1.5 0v-1.25H9.5a.75.75 0 0 0 0-1.5H8.25V10a.75.75 0 0 0-.75-.75Zm8.75 1a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm2 2.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" />
        </svg>
    );
}

/** The small icon for a kind of activity. */
export function ActivityKindIcon({
    kind,
    ...props
}: { kind: ActivityCardKind } & SVGProps<SVGSVGElement>): JSX.Element {
    const shared = { "width": "1em", "height": "1em", "aria-hidden": true, ...props };
    switch (kind) {
        case "playing":
            return <GameControllerIcon {...shared} />;
        case "listening":
            return <HeadphonesSolidIcon {...shared} />;
        case "watching":
            return <PlaySolidIcon {...shared} />;
        case "streaming":
            return <ShareScreenSolidIcon {...shared} />;
        case "competing":
            return <FavouriteSolidIcon {...shared} />;
        case "voice":
            return <VolumeOnSolidIcon {...shared} />;
    }
}
