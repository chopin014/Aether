/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ProfileGameCard,
    type ProfileGamesViewModel as ProfileGamesViewModelInterface,
    type ProfileGamesViewSnapshot,
} from "@element-hq/web-shared-components";

import { type ActivitySource } from "../../activities/presence/ActivitySource";
import { ActivityKind } from "../../activities/presence/UserActivity";
import { mediaFromMxc } from "../../customisations/Media";
import type { RichGame, RichGameEntry, RichProfile } from "../../profile/richProfile";
import { activityImageUrl } from "./activityPresentation";

interface Props {
    /** Whose profile this is. */
    userId: string;
    /** Who is looking, to mark games they share. Same as {@link userId} on your own profile. */
    viewerId: string;
    profiles: {
        get(userId: string): RichProfile | undefined;
        subscribe(userId: string, listener: () => void): () => void;
    };
    source: Pick<ActivitySource, "getActivities" | "subscribe">;
}

/** Cover thumbnails are asked for at twice the largest size shown (104 px wide), for sharp art on dense screens. */
const COVER_WIDTH = 208;
const COVER_HEIGHT = 312;

/** A portrait cover from Matrix media. Covers are only ever mxc (the profile parser drops anything else). */
export function coverImageUrl(mxc: string | undefined): string | undefined {
    if (!mxc?.startsWith("mxc://")) return undefined;
    return mediaFromMxc(mxc).getThumbnailHttp(COVER_WIDTH, COVER_HEIGHT, "scale") ?? undefined;
}

/** How a game is matched across profiles and activities: its game-list id, else its name. */
function gameKey(game: { id?: string; name: string }): string {
    return game.id ?? `name:${game.name.trim().toLowerCase()}`;
}

/**
 * The games someone shows on their profile board, with covers, the one they are playing now, and the ones the viewer
 * has in the same list on their own profile.
 */
export class ProfileGamesViewModel
    extends BaseViewModel<ProfileGamesViewSnapshot, Props>
    implements ProfileGamesViewModelInterface
{
    public constructor(props: Props) {
        super(props, ProfileGamesViewModel.compute(props));
        const refresh = (): void => this.snapshot.set(ProfileGamesViewModel.compute(this.props));
        this.disposables.track(props.profiles.subscribe(props.userId, refresh));
        if (props.viewerId !== props.userId) {
            this.disposables.track(props.profiles.subscribe(props.viewerId, refresh));
        }
        this.disposables.track(
            props.source.subscribe((changed) => {
                if (changed.includes(props.userId)) refresh();
            }),
        );
    }

    private static compute({ userId, viewerId, profiles, source }: Props): ProfileGamesViewSnapshot {
        const profile = profiles.get(userId);
        const playing = new Set(
            source
                .getActivities(userId)
                .flatMap((activity) =>
                    activity.kind === ActivityKind.Playing
                        ? [activity.game?.id, `name:${activity.name.trim().toLowerCase()}`]
                        : [],
                )
                .filter((key): key is string => !!key),
        );
        const viewer = viewerId === userId ? undefined : profiles.get(viewerId);
        const keysOf = (games: (RichGame | undefined)[] | undefined): Set<string> =>
            new Set(
                (games ?? [])
                    .filter((g): g is RichGame => !!g)
                    .flatMap((g) => [gameKey(g), `name:${g.name.trim().toLowerCase()}`]),
            );
        // Games the viewer shows anywhere count for the favourite; the lists compare like with like.
        const viewerAll = keysOf([viewer?.favouriteGame, ...(viewer?.rotation ?? []), ...(viewer?.games ?? [])]);
        const card = (game: RichGame | RichGameEntry, index: number, shared: Set<string>): ProfileGameCard => {
            const key = gameKey(game);
            const nameKey = `name:${game.name.trim().toLowerCase()}`;
            const coverUrl = coverImageUrl(game.cover);
            const iconUrl = activityImageUrl(game.mxc);
            const entry = game as RichGameEntry;
            return {
                key: `${index}:${key}`,
                name: game.name,
                ...(coverUrl ? { coverUrl } : {}),
                ...(iconUrl ? { iconUrl } : {}),
                ...(playing.has(key) || playing.has(nameKey) ? { playing: true } : {}),
                ...(shared.has(key) || shared.has(nameKey) ? { inCommon: true } : {}),
                ...(entry.comment ? { comment: entry.comment } : {}),
                ...(entry.tags?.length ? { tags: entry.tags } : {}),
            };
        };
        return {
            ...(profile?.favouriteGame ? { favourite: card(profile.favouriteGame, 0, viewerAll) } : {}),
            rotation: (profile?.rotation ?? []).map((g, i) => card(g, i, keysOf(viewer?.rotation))),
            liked: (profile?.games ?? []).map((g, i) => card(g, i, keysOf(viewer?.games))),
            wantToPlay: (profile?.wantToPlay ?? []).map((g, i) => card(g, i, keysOf(viewer?.wantToPlay))),
        };
    }
}
