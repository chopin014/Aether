/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ActiveNowCardData,
    type ActiveNowViewActions,
    type ActiveNowViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixClient, User } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { type ActivitySource } from "../../activities/presence/ActivitySource";
import { type UserActivity } from "../../activities/presence/UserActivity";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type ViewUserPayload } from "../../dispatcher/payloads/ViewUserPayload";
import { mediaFromMxc } from "../../customisations/Media";
import DMRoomMap from "../../utils/DMRoomMap";
import { activityImageUrl, cardKind, groupKey, nextActivityExpiry, primaryActivity } from "./activityPresentation";
import { listFriendIds } from "./activityContext";

/** Where a friend's voice channel is, as Active Now needs it. */
export interface ActiveNowVoice {
    /** The voice channel a person is in, if any. */
    roomOf(userId: string): string | undefined;
    /** Be told when anyone joins or leaves a voice channel. */
    subscribe(listener: () => void): () => void;
}

interface Props {
    client: MatrixClient;
    source: ActivitySource;
    voice: ActiveNowVoice;
    /** The people counted as friends. Replaceable in tests. */
    listFriends?: () => Set<string>;
}

interface Pending {
    card: ActiveNowCardData;
    /** Latest start in the card, for the order. */
    latest: number;
}

/**
 * Home's Active Now: friends in voice or doing something, grouped by voice channel, then by game. Ordered by how many
 * friends are together, voice before games, then the most recent start, with no ranking beyond that.
 */
export class ActiveNowViewModel extends BaseViewModel<ActiveNowViewSnapshot, Props> implements ActiveNowViewActions {
    private expiryTimer?: number;

    public constructor(props: Props) {
        super(props, ActiveNowViewModel.compute(props));
        this.disposables.track(props.source.subscribe(this.refresh));
        this.disposables.track(props.voice.subscribe(this.refresh));
        const watcher = SettingsStore.watchSetting("Activities.activeNowHiddenUsers", null, this.refresh);
        this.disposables.track(() => SettingsStore.unwatchSetting(watcher));
        this.disposables.track(() => window.clearTimeout(this.expiryTimer));
        this.scheduleExpiry();
    }

    private static compute(props: Props): ActiveNowViewSnapshot {
        const { client, source, voice } = props;
        const hidden = new Set(SettingsStore.getValue("Activities.activeNowHiddenUsers"));
        const friends = [...(props.listFriends ?? (() => listFriendIds(client)))()].filter(
            (userId) => !hidden.has(userId) && !client.isUserIgnored(userId),
        );
        const cards = new Map<string, Pending>();
        for (const userId of friends) {
            const roomId = voice.roomOf(userId);
            const activity: UserActivity | undefined = primaryActivity(source.getActivities(userId));
            if (!roomId && !activity) continue;
            const user = client.getUser(userId);
            const mxc = user?.avatarUrl;
            const person = {
                userId,
                name: user?.displayName || userId,
                avatarUrl: mxc ? (mediaFromMxc(mxc).getSquareThumbnailHttp(32) ?? undefined) : undefined,
            };
            // Friends in the same voice channel share a card; otherwise friends in the same game do.
            const key = roomId ? `voice:${roomId}` : `activity:${groupKey(activity!)}`;
            const started = activity?.startedAt ?? 0;
            const existing = cards.get(key);
            if (existing) {
                existing.card.people.push(person);
                existing.latest = Math.max(existing.latest, started);
                if (!existing.card.activity && activity) existing.card.activity = ActiveNowViewModel.activity(activity);
                continue;
            }
            const room = roomId ? client.getRoom(roomId) : null;
            const space = room ? ActiveNowViewModel.spaceName(client, room.roomId) : undefined;
            cards.set(key, {
                latest: started,
                card: {
                    id: key,
                    people: [person],
                    activity: activity ? ActiveNowViewModel.activity(activity) : undefined,
                    voice:
                        roomId && room
                            ? {
                                  roomId,
                                  channelName: room.name,
                                  spaceName: space,
                                  count: room.getJoinedMemberCount(),
                              }
                            : undefined,
                },
            });
        }
        const sorted = [...cards.values()].sort(
            (a, b) =>
                b.card.people.length - a.card.people.length ||
                Number(!!b.card.voice) - Number(!!a.card.voice) ||
                b.latest - a.latest,
        );
        return { cards: sorted.map(({ card }) => card) };
    }

    private static activity(activity: UserActivity): ActiveNowCardData["activity"] {
        return {
            kind: cardKind(activity.kind),
            name: activity.name,
            details: activity.details,
            imageUrl: activityImageUrl(activity.assets?.largeImageUrl ?? activity.game?.iconUrl),
            startedAt: activity.startedAt,
        };
    }

    private static spaceName(client: MatrixClient, roomId: string): string | undefined {
        const parent = client
            .getRoom(roomId)
            ?.currentState.getStateEvents("m.space.parent")
            .map((event) => client.getRoom(event.getStateKey()))
            .find((room) => !!room);
        return parent?.name;
    }

    private readonly refresh = (): void => {
        if (this.isDisposed) return;
        this.snapshot.set(ActiveNowViewModel.compute(this.props));
        this.scheduleExpiry();
    };

    private scheduleExpiry(): void {
        window.clearTimeout(this.expiryTimer);
        const { source } = this.props;
        const next = nextActivityExpiry((id) => source.getActivities(id), source.getActiveUserIds());
        if (next !== undefined) {
            this.expiryTimer = window.setTimeout(this.refresh, Math.max(0, next - Date.now()) + 50);
        }
    }

    public openProfile = (userId: string): void => {
        const { client } = this.props;
        const member = client.getUser(userId) ?? User.createUser(userId, client);
        defaultDispatcher.dispatch<ViewUserPayload>({ action: Action.ViewUser, member });
    };

    public openConversation = (userId: string): void => {
        let roomId: string | undefined;
        try {
            roomId = DMRoomMap.shared()?.getDMRoomsForUserId(userId)[0];
        } catch {
            roomId = undefined;
        }
        if (!roomId) return;
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: roomId,
            metricsTrigger: undefined,
        });
    };

    public joinVoice = (roomId: string): void => {
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: roomId,
            metricsTrigger: undefined,
        });
    };

    public hidePerson = (userId: string): void => {
        const hidden = SettingsStore.getValue("Activities.activeNowHiddenUsers");
        if (hidden.includes(userId)) return;
        SettingsStore.setValue("Activities.activeNowHiddenUsers", null, SettingLevel.DEVICE, [...hidden, userId]).catch(
            (error) => logger.warn("Unable to hide a friend from Active Now", error),
        );
    };
}
