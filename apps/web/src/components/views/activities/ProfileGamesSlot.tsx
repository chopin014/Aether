/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect } from "react";
import {
    hasProfileGames,
    ProfileGamesView,
    useCreateAutoDisposedViewModel,
    useViewModel,
} from "@element-hq/web-shared-components";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { getActivitySource } from "../../../activities/presence/currentActivitySource";
import { RichProfileStore } from "../../../profile/RichProfileStore";
import { ProfileGamesViewModel } from "../../../viewmodels/activities/ProfileGamesViewModel";

interface Props {
    client: MatrixClient;
    userId: string;
    /** Told whether any game is shown, so the profile can offer its Board tab for games alone. */
    onHasContent?: (has: boolean) => void;
}

/** The games a person shows on their profile board, owning the view model while the profile is open. */
export function ProfileGamesSlot({ client, userId, onHasContent }: Props): JSX.Element {
    const viewerId = client.getSafeUserId();
    const vm = useCreateAutoDisposedViewModel(
        () =>
            new ProfileGamesViewModel({
                userId,
                viewerId,
                profiles: RichProfileStore.forClient(client),
                source: getActivitySource(),
            }),
    );
    useEffect(() => {
        // The viewer's own lists decide which games are marked as shared.
        if (viewerId !== userId) {
            RichProfileStore.forClient(client)
                .request(viewerId)
                .catch((error) => logger.warn("Could not read your profile to compare games", error));
        }
    }, [client, viewerId, userId]);
    const has = hasProfileGames(useViewModel(vm));
    useEffect(() => onHasContent?.(has), [has, onHasContent]);
    return <ProfileGamesView vm={vm} />;
}
