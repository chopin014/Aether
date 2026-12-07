/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    type ActivityCardData,
    BaseViewModel,
    type UserActivityViewActions,
    type UserActivityViewSnapshot,
    type GameCollectionItem,
} from "@element-hq/web-shared-components";

import { type ActivitySource, OWN_SETTINGS_CHANGED } from "../../activities/presence/ActivitySource";
import { isSharedInSpace, isSharingPaused } from "../../activities/presence/ActivityPrivacy";
import { ActivityKind } from "../../activities/presence/UserActivity";
import { type StreamRequests } from "../../activities/streaming/StreamRequests";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { _t } from "../../languageHandler";
import { coverImageUrl } from "./ProfileGamesViewModel";
import { activityImageUrl, isSafeLink, sortByImportance, toCardData, toRecentItem } from "./activityPresentation";
import { type RichGame } from "../../profile/richProfile";
import { type ActivitySpace, listActivitySpaces, openActivityPrivacySettings } from "./activityContext";

interface Props {
    /** Whose activity this is. */
    userId: string;
    /** The profile is the signed-in person's own. */
    isMe: boolean;
    source: ActivitySource;
    /** Their display name, for the "ask to join" message. */
    displayName: string;
    /** Open the direct conversation with this person, with a message ready to send. */
    message: (draft: string) => void;
    /** Close the profile, such as after opening a room. */
    onClose?: () => void;
    /** The person's Spaces, for the "who can see it" line. Replaceable in tests. */
    listSpaces?: () => ActivitySpace[];
    /** Open the activity privacy page. Replaceable in tests. */
    openPrivacySettings?: () => void;
    /** Open a web link or launcher link. Replaceable in tests. */
    openUrl?: (url: string) => void;
    now?: () => number;
    /** The person's favourite games from their profile ("Game collection"). */
    favourites?: () => RichGame[] | undefined;
    /** Called when the favourites may have changed; returns the unsubscribe function. */
    subscribeFavourites?: (listener: () => void) => () => void;
    /** "Ask to stream" while both people are in the same call. */
    streamRequests?: Pick<StreamRequests, "askState" | "ask" | "subscribe">;
}

/** What a person is doing now and did recently, for their profile card and full profile. */
export class UserActivityViewModel
    extends BaseViewModel<UserActivityViewSnapshot, Props>
    implements UserActivityViewActions
{
    public constructor(props: Props) {
        super(props, UserActivityViewModel.compute(props));
        this.disposables.track(
            props.source.subscribe((changed) => {
                if (changed.includes(props.userId) || (props.isMe && changed.includes(OWN_SETTINGS_CHANGED))) {
                    this.snapshot.set(UserActivityViewModel.compute(this.props));
                }
            }),
        );
        if (props.streamRequests && !props.isMe) {
            this.disposables.track(
                props.streamRequests.subscribe(() => this.snapshot.set(UserActivityViewModel.compute(this.props))),
            );
        }
        if (props.subscribeFavourites) {
            this.disposables.track(
                props.subscribeFavourites(() => this.snapshot.set(UserActivityViewModel.compute(this.props))),
            );
        }
    }

    /** Favourite games, marked when one of them is being played. */
    private static collection(props: Props, playing: string[]): GameCollectionItem[] | undefined {
        const games = props.favourites?.();
        if (!games?.length) return undefined;
        const now = new Set(playing.map((name) => name.toLowerCase()));
        return games.map((game, index) => {
            const imageUrl = activityImageUrl(game.mxc);
            const coverUrl = coverImageUrl(game.cover);
            return {
                id: game.id ?? `${index}:${game.name}`,
                name: game.name,
                ...(imageUrl ? { imageUrl } : {}),
                ...(coverUrl ? { coverUrl } : {}),
                ...(now.has(game.name.toLowerCase()) ? { playing: true } : {}),
            };
        });
    }

    private static compute(props: Props): UserActivityViewSnapshot {
        const { source, userId, isMe } = props;
        const activities = sortByImportance(source.getActivities(userId)).map(toCardData);
        const recent = source.getRecent(userId)?.map(toRecentItem);
        const collection = UserActivityViewModel.collection(
            props,
            activities.filter((a) => a.kind === "playing").map((a) => a.name),
        );
        if (!isMe) {
            return {
                isMe,
                activities: UserActivityViewModel.withStream(props, activities),
                recent,
                ...(collection ? { collection } : {}),
            };
        }
        const privacy = source.getPrivacy();
        const now = props.now?.() ?? Date.now();
        return {
            isMe,
            // Your own card never offers to join yourself.
            activities: activities.map((activity) => ({ ...activity, join: undefined })),
            recent: recent ?? [],
            paused: privacy.sharing && isSharingPaused(privacy, now),
            sharingSummary: UserActivityViewModel.summary(props),
            ...(collection ? { collection } : {}),
        };
    }

    /** Someone in the same call can be asked to stream the game they play; the first game card carries the button. */
    private static withStream(props: Props, activities: ActivityCardData[]): ActivityCardData[] {
        const stream = props.streamRequests?.askState(props.userId);
        const index = activities.findIndex((activity) => activity.kind === "playing");
        if (!stream || index < 0) return activities;
        return activities.map((activity, i) => (i === index ? { ...activity, stream } : activity));
    }

    /** "Visible to friends and 3 Spaces", in words, for the person's own profile. */
    private static summary(props: Props): string {
        const privacy = props.source.getPrivacy();
        if (!privacy.sharing || privacy.audience === "nobody") return _t("activities|summary_only_you");
        if (privacy.audience === "friends") return _t("activities|summary_friends");
        const spaces = (props.listSpaces ?? listActivitySpaces)().filter((space) =>
            isSharedInSpace(privacy, space.id, space.memberCount),
        );
        return spaces.length
            ? _t("activities|summary_friends_spaces", { count: spaces.length })
            : _t("activities|summary_friends");
    }

    private find(activityId: string): ReturnType<ActivitySource["getActivities"]>[number] | undefined {
        return this.props.source.getActivities(this.props.userId).find((activity) => activity.id === activityId);
    }

    public join = (activityId: string): void => {
        const join = this.find(activityId)?.join;
        if (!join) return;
        if (join.kind === "voice") {
            defaultDispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: join.roomId,
                metricsTrigger: undefined,
            });
            this.props.onClose?.();
        } else if (join.kind === "url") {
            this.open(join.url);
        } else {
            this.askToJoin(activityId);
        }
    };

    public askToJoin = (activityId: string): void => {
        const activity = this.find(activityId);
        if (!activity) return;
        this.props.message(_t("activities|ask_to_join_message", { name: activity.name }));
    };

    public askToStream = (activityId: string): void => {
        if (this.props.isMe || this.find(activityId)?.kind !== ActivityKind.Playing) return;
        void this.props.streamRequests?.ask(this.props.userId);
    };

    public openLink = (url: string): void => {
        // Buttons come from a program on the other person's computer, so only web links are followed.
        if (isSafeLink(url)) this.open(url);
    };

    public removeRecent = (entryId: string): void => {
        if (this.props.isMe) this.props.source.removeRecent(entryId);
    };

    public clearRecent = (): void => {
        if (this.props.isMe) this.props.source.removeRecent();
    };

    public reportDetection = (activityId: string): void => {
        const activity = this.find(activityId);
        if (this.props.isMe && activity) this.props.source.reportDetection(activity.game?.id ?? activity.id);
    };

    public openPrivacySettings = (): void => {
        this.props.onClose?.();
        (this.props.openPrivacySettings ?? openActivityPrivacySettings)();
    };

    private open(url: string): void {
        if (this.props.openUrl) this.props.openUrl(url);
        else window.open(url, "_blank", "noopener,noreferrer");
    }
}
