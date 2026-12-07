/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useState } from "react";
import { UserActivityView, useCreateAutoDisposedViewModel, useViewModel } from "@element-hq/web-shared-components";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { OWN_SETTINGS_CHANGED } from "../../../activities/presence/ActivitySource";
import { getActivitySource, getStreamRequests } from "../../../activities/presence/currentActivitySource";
import { UserActivityViewModel } from "../../../viewmodels/activities/UserActivityViewModel";
import { RichProfileStore } from "../../../profile/RichProfileStore";
import type { RichGame, RichProfile } from "../../../profile/richProfile";
import { _t } from "../../../languageHandler";

interface Props {
    client: MatrixClient;
    userId: string;
    displayName: string;
    variant: "popout" | "profile";
    /** Open the direct conversation with this person, with a message ready to send. */
    message: (draft: string) => void;
    onClose?: () => void;
    /** Told whether anything is shown, so the profile can show its own empty state otherwise. */
    onHasContent?: (has: boolean) => void;
}

/** The games for the popout strip: the favourite first, then the games they like, each once. */
export function profileGames(profile: RichProfile | undefined): RichGame[] | undefined {
    const games = [profile?.favouriteGame, ...(profile?.games ?? [])].filter((g): g is RichGame => !!g);
    const seen = new Set<string>();
    const unique = games.filter((game) => {
        const key = game.id ?? game.name.trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    return unique.length ? unique : undefined;
}

/** A person's activity cards inside their profile, owning the view model for as long as the profile is open. */
export function UserActivitySlot({
    client,
    userId,
    displayName,
    variant,
    message,
    onClose,
    onHasContent,
}: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () =>
            new UserActivityViewModel({
                userId,
                isMe: client.getUserId() === userId,
                displayName,
                source: getActivitySource(),
                message,
                onClose,
                streamRequests: getStreamRequests(),
                // The popout's game strip; the full profile shows these games on its board instead.
                ...(variant === "popout"
                    ? {
                          favourites: () => profileGames(RichProfileStore.forClient(client).get(userId)),
                          subscribeFavourites: (listener: () => void) =>
                              RichProfileStore.forClient(client).subscribe(userId, listener),
                      }
                    : {}),
            }),
    );
    const { activities, recent, isMe, collection } = useViewModel(vm);
    const has =
        activities.length > 0 ||
        !!collection?.length ||
        (variant === "profile" && recent !== undefined && (recent.length > 0 || isMe));
    useEffect(() => onHasContent?.(has), [has, onHasContent]);
    return <UserActivityView vm={vm} variant={variant} />;
}

/**
 * The profile menu entry that hides the signed-in person's activity from someone, or shows it to them again.
 * Returns undefined on the person's own profile.
 */
export function useHideActivityMenuItem(
    client: MatrixClient,
    userId: string,
    displayName: string,
    enabled: boolean,
): { id: string; label: string; onSelect: () => void } | undefined {
    const [hidden, setHidden] = useState(() => enabled && getActivitySource().getPrivacy().hiddenFrom.includes(userId));
    useEffect(() => {
        if (!enabled) return;
        const source = getActivitySource();
        setHidden(source.getPrivacy().hiddenFrom.includes(userId));
        return source.subscribe((changed) => {
            if (changed.includes(OWN_SETTINGS_CHANGED)) setHidden(source.getPrivacy().hiddenFrom.includes(userId));
        });
    }, [enabled, userId]);
    if (!enabled || client.getUserId() === userId) return undefined;
    return {
        id: "hide-activity",
        label: hidden
            ? _t("activities|show_my_activity", { name: displayName })
            : _t("activities|hide_my_activity", { name: displayName }),
        onSelect: () => {
            const source = getActivitySource();
            const list = source.getPrivacy().hiddenFrom;
            source.setPrivacy({
                hiddenFrom: list.includes(userId) ? list.filter((id) => id !== userId) : [...list, userId],
            });
        },
    };
}
