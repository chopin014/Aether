/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ActivityGroupData,
    type MemberListActivityViewActions,
    type MemberListActivityViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { type ActivitySource } from "../../activities/presence/ActivitySource";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewUserPayload } from "../../dispatcher/payloads/ViewUserPayload";
import { mediaFromMxc } from "../../customisations/Media";
import { activityImageUrl, cardKind, groupKey, nextActivityExpiry, primaryActivity } from "./activityPresentation";
import { openActivityPrivacySettings } from "./activityContext";

interface Props {
    client: MatrixClient;
    /** The channel whose member list this is. */
    room: Room;
    /** The Space the channel belongs to, which "hide in this Space" applies to; the room itself when there is none. */
    spaceId?: string;
    source: ActivitySource;
    /** Open the activity privacy page. Replaceable in tests. */
    openPrivacySettings?: () => void;
}

const SETTINGS = [
    "Activities.memberListCollapsed",
    "Activities.memberListHiddenEverywhere",
    "Activities.memberListHiddenSpaces",
] as const;

/**
 * The member list's activity section: members of the channel who are doing something, grouped by what they are
 * doing. It reads only the people with an activity, so it costs the same in a channel of ten or of ten thousand.
 */
export class MemberListActivityViewModel
    extends BaseViewModel<MemberListActivityViewSnapshot, Props>
    implements MemberListActivityViewActions
{
    public constructor(props: Props) {
        super(props, MemberListActivityViewModel.compute(props));
        this.disposables.track(props.source.subscribe(this.refresh));
        const watchers = SETTINGS.map((name) => SettingsStore.watchSetting(name, null, this.refresh));
        this.disposables.track(() => watchers.forEach((ref) => SettingsStore.unwatchSetting(ref)));
        this.disposables.track(() => window.clearTimeout(this.expiryTimer));
        this.scheduleExpiry();
    }

    private expiryTimer?: number;

    /** Refresh when the next activity expires, so a game that stopped being confirmed leaves the list on time. */
    private scheduleExpiry(): void {
        window.clearTimeout(this.expiryTimer);
        const { source } = this.props;
        const next = nextActivityExpiry((id) => source.getActivities(id), source.getActiveUserIds());
        if (next !== undefined) {
            this.expiryTimer = window.setTimeout(this.refresh, Math.max(0, next - Date.now()) + 50);
        }
    }

    private get scope(): string {
        return this.props.spaceId ?? this.props.room.roomId;
    }

    private static compute(props: Props): MemberListActivityViewSnapshot {
        const { client, room, source } = props;
        const scope = props.spaceId ?? room.roomId;
        const groups = new Map<string, ActivityGroupData & { latest: number }>();
        let peopleCount = 0;
        for (const userId of source.getActiveUserIds()) {
            const member = room.getMember(userId);
            if (member?.membership !== KnownMembership.Join || client.isUserIgnored(userId)) continue;
            const activity = primaryActivity(source.getActivities(userId));
            if (!activity) continue;
            peopleCount++;
            const key = groupKey(activity);
            const mxc = member.getMxcAvatarUrl();
            const person = {
                userId,
                name: member.name,
                avatarUrl: mxc ? (mediaFromMxc(mxc).getSquareThumbnailHttp(24) ?? undefined) : undefined,
                startedAt: activity.startedAt,
            };
            const group = groups.get(key);
            if (group) {
                group.people.push(person);
                group.latest = Math.max(group.latest, activity.startedAt ?? 0);
                group.imageUrl ??= activityImageUrl(activity.assets?.largeImageUrl ?? activity.game?.iconUrl);
            } else {
                groups.set(key, {
                    id: key,
                    kind: cardKind(activity.kind),
                    name: activity.name,
                    imageUrl: activityImageUrl(activity.assets?.largeImageUrl ?? activity.game?.iconUrl),
                    people: [person],
                    latest: activity.startedAt ?? 0,
                });
            }
        }
        const sorted = [...groups.values()]
            .sort((a, b) => b.people.length - a.people.length || b.latest - a.latest || a.name.localeCompare(b.name))
            .map(({ latest, ...group }) => ({
                ...group,
                // Longest-running first, like a queue of who started.
                people: group.people.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity)),
            }));
        const hiddenSpaces = SettingsStore.getValue("Activities.memberListHiddenSpaces");
        return {
            groups: sorted,
            peopleCount,
            collapsed: SettingsStore.getValue("Activities.memberListCollapsed"),
            hidden: SettingsStore.getValue("Activities.memberListHiddenEverywhere")
                ? "everywhere"
                : hiddenSpaces.includes(scope)
                  ? "here"
                  : false,
        };
    }

    private readonly refresh = (): void => {
        if (this.isDisposed) return;
        this.snapshot.set(MemberListActivityViewModel.compute(this.props));
        this.scheduleExpiry();
    };

    private save(name: (typeof SETTINGS)[number], value: boolean | string[]): void {
        SettingsStore.setValue(name, null, SettingLevel.DEVICE, value).catch((error) =>
            logger.warn(`Unable to save ${name}`, error),
        );
    }

    public toggleCollapsed = (): void => {
        const collapsed = !this.snapshot.current.collapsed;
        this.snapshot.merge({ collapsed });
        this.save("Activities.memberListCollapsed", collapsed);
    };

    public openProfile = (userId: string): void => {
        const member = this.props.room.getMember(userId);
        if (!member) return;
        defaultDispatcher.dispatch<ViewUserPayload>({ action: Action.ViewUser, member });
    };

    public hideHere = (): void => {
        const hidden = SettingsStore.getValue("Activities.memberListHiddenSpaces");
        this.snapshot.merge({ hidden: "here" });
        if (!hidden.includes(this.scope)) this.save("Activities.memberListHiddenSpaces", [...hidden, this.scope]);
    };

    public hideEverywhere = (): void => {
        this.snapshot.merge({ hidden: "everywhere" });
        this.save("Activities.memberListHiddenEverywhere", true);
    };

    public show = (): void => {
        this.snapshot.merge({ hidden: false });
        if (SettingsStore.getValue("Activities.memberListHiddenEverywhere")) {
            this.save("Activities.memberListHiddenEverywhere", false);
        }
        const hidden = SettingsStore.getValue("Activities.memberListHiddenSpaces");
        if (hidden.includes(this.scope)) {
            this.save(
                "Activities.memberListHiddenSpaces",
                hidden.filter((id) => id !== this.scope),
            );
        }
    };

    public openPrivacySettings = (): void => {
        (this.props.openPrivacySettings ?? openActivityPrivacySettings)();
    };
}
