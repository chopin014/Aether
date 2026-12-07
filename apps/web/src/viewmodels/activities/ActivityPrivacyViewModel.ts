/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ActivityAudienceChoice,
    type ActivityPrivacyViewActions,
    type ActivityPrivacyViewSnapshot,
    type HistoryAudienceChoice,
    type PauseChoice,
    type PreviewViewer,
    type SharedKind,
    type SpaceDefaultChoice,
} from "@element-hq/web-shared-components";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { type ActivitySource, OWN_SETTINGS_CHANGED } from "../../activities/presence/ActivitySource";
import {
    type ActivityPrivacy,
    type ActivityViewer,
    activitiesForViewer,
    isSharedInSpace,
    isSharingPaused,
    PAUSE_INDEFINITELY,
} from "../../activities/presence/ActivityPrivacy";
import { ActivityKind, type UserActivity } from "../../activities/presence/UserActivity";
import { formatTime } from "../../DateUtils";
import { mediaFromMxc } from "../../customisations/Media";
import { _t } from "../../languageHandler";
import { sortByImportance, toCardData } from "./activityPresentation";
import { type ActivitySpace, listActivitySpaces } from "./activityContext";

const HOUR = 60 * 60 * 1000;

interface Props {
    client: MatrixClient;
    source: ActivitySource;
    /** The person's Spaces. Replaceable in tests. */
    listSpaces?: () => ActivitySpace[];
    now?: () => number;
}

/** What the preview pretends to be when the person is not doing anything. */
function exampleActivity(now: number): UserActivity {
    return {
        id: "example",
        kind: ActivityKind.Playing,
        name: "Deep Rock Galactic",
        details: "Hazard 4 · Mining Expedition",
        state: "In a group",
        party: { size: 2, max: 4 },
        startedAt: now - 23 * 60 * 1000,
        origin: "detected",
        game: { platform: "proton" },
        join: { kind: "ask" },
        updatedAt: now,
        expiresAt: now + HOUR,
    };
}

/** The activity privacy page: reads and saves the person's sharing choices and shows what others receive. */
export class ActivityPrivacyViewModel
    extends BaseViewModel<ActivityPrivacyViewSnapshot, Props>
    implements ActivityPrivacyViewActions
{
    private previewViewer: PreviewViewer = "friend";
    private previewSpaceId?: string;
    private pending?: { value: SpaceDefaultChoice; frozen: string[] };
    private resumeTimer?: number;

    public constructor(props: Props) {
        super(props, ActivityPrivacyViewModel.initial());
        this.snapshot.set(this.compute());
        this.disposables.track(
            props.source.subscribe((changed) => {
                if (changed.includes(OWN_SETTINGS_CHANGED) || changed.includes(props.client.getSafeUserId())) {
                    this.refresh();
                }
            }),
        );
        this.disposables.track(() => window.clearTimeout(this.resumeTimer));
        this.scheduleResume();
    }

    private static initial(): ActivityPrivacyViewSnapshot {
        return {
            sharing: true,
            audience: "friends-and-spaces",
            spaceDefault: "small",
            smallSpaceLimit: 0,
            spaces: [],
            hiddenPeople: [],
            kinds: { playing: true, listening: true, watching: true, streaming: true },
            showDetails: true,
            allowAskToJoin: true,
            friendsJoinWithoutAsking: false,
            keepHistory: true,
            historyAudience: "friends",
            preview: { viewer: "friend", activities: [], example: false },
        };
    }

    private get now(): number {
        return this.props.now?.() ?? Date.now();
    }

    private get privacy(): ActivityPrivacy {
        return this.props.source.getPrivacy();
    }

    private spaces(): ActivitySpace[] {
        return (this.props.listSpaces ?? listActivitySpaces)();
    }

    private compute(): ActivityPrivacyViewSnapshot {
        const privacy = this.privacy;
        const now = this.now;
        const spaces = this.spaces();
        const { client, source } = this.props;
        const paused = isSharingPaused(privacy, now);
        let pausedUntilLabel: string | undefined;
        if (paused && privacy.sharing) {
            pausedUntilLabel =
                privacy.pausedUntil! >= PAUSE_INDEFINITELY
                    ? _t("activities|paused_until_resume")
                    : _t("activities|paused_until", { time: formatTime(new Date(privacy.pausedUntil!)) });
        }

        const own = sortByImportance(source.getActivities(client.getSafeUserId()));
        const example = own.length === 0;
        const previewSpace = spaces.find((space) => space.id === this.previewSpaceId) ?? spaces[0];
        let viewer: ActivityViewer;
        if (this.previewViewer === "friend") viewer = { relation: "friend" };
        else if (this.previewViewer === "space" && previewSpace) {
            viewer = { relation: "space-member", spaceId: previewSpace.id, memberCount: previewSpace.memberCount };
        } else viewer = { relation: "other" };
        const seen = activitiesForViewer(privacy, viewer, example ? [exampleActivity(now)] : own, now);

        return {
            sharing: privacy.sharing,
            saveFailed: source.settingsSaveFailed(),
            pausedUntilLabel,
            audience: privacy.audience,
            spaceDefault: this.pending?.value ?? privacy.spaceDefault,
            smallSpaceLimit: privacy.smallSpaceLimit,
            spaces: spaces.map((space) => ({
                ...space,
                shared: isSharedInSpace(privacy, space.id, space.memberCount),
            })),
            hiddenPeople: privacy.hiddenFrom.map((userId) => {
                const user = client.getUser(userId);
                const mxc = user?.avatarUrl;
                return {
                    userId,
                    name: user?.displayName || userId,
                    avatarUrl: mxc ? (mediaFromMxc(mxc).getSquareThumbnailHttp(32) ?? undefined) : undefined,
                };
            }),
            kinds: { ...privacy.kinds },
            showDetails: privacy.showDetails,
            allowAskToJoin: privacy.allowAskToJoin,
            friendsJoinWithoutAsking: privacy.friendsJoinWithoutAsking,
            keepHistory: privacy.keepHistory,
            historyAudience: privacy.historyAudience,
            pendingSpaceDefault: this.pending
                ? { value: this.pending.value, affected: this.pending.frozen.length }
                : undefined,
            preview: {
                viewer: this.previewViewer === "space" && !previewSpace ? "friend" : this.previewViewer,
                spaceId: previewSpace?.id,
                activities: seen.map((activity) => ({ ...toCardData(activity), join: undefined })),
                example,
            },
        };
    }

    private refresh(): void {
        if (this.isDisposed) return;
        this.snapshot.set(this.compute());
    }

    /** Show sharing as resumed when a timed pause ends. */
    private scheduleResume(): void {
        window.clearTimeout(this.resumeTimer);
        const until = this.privacy.pausedUntil;
        const wait = until === undefined ? undefined : until - this.now;
        // Long pauses are checked again when the page is next opened instead of keeping a timer for days.
        if (wait !== undefined && wait > 0 && wait < 24 * HOUR) {
            this.resumeTimer = window.setTimeout(() => this.refresh(), wait + 50);
        }
    }

    private update(change: Partial<ActivityPrivacy>): void {
        this.props.source.setPrivacy(change);
    }

    public setSharing = (on: boolean): void => {
        // Turning sharing back on also ends any pause.
        this.update(on ? { sharing: true, pausedUntil: undefined } : { sharing: false });
    };

    public pause = (choice: PauseChoice): void => {
        const now = this.now;
        let until: number;
        switch (choice) {
            case "1h":
                until = now + HOUR;
                break;
            case "8h":
                until = now + 8 * HOUR;
                break;
            case "tomorrow": {
                const morning = new Date(now);
                morning.setDate(morning.getDate() + 1);
                morning.setHours(0, 0, 0, 0);
                until = morning.getTime();
                break;
            }
            case "forever":
                until = PAUSE_INDEFINITELY;
                break;
        }
        this.update({ pausedUntil: until });
        this.scheduleResume();
    };

    public resume = (): void => {
        this.update({ pausedUntil: undefined });
        window.clearTimeout(this.resumeTimer);
    };

    public setAudience = (audience: ActivityAudienceChoice): void => {
        this.update({ audience });
    };

    /**
     * Change the default for Spaces. Like Discord, the change first applies only to Spaces joined later: the Spaces
     * that would change keep their current state until the person answers "apply to the ones you're already in?".
     */
    public setSpaceDefault = (value: SpaceDefaultChoice): void => {
        const privacy = this.privacy;
        if (value === privacy.spaceDefault) return;
        const next = { ...privacy, spaceDefault: value };
        const overrides = { ...privacy.spaceOverrides };
        const frozen: string[] = [];
        for (const space of this.spaces()) {
            if (space.id in overrides) continue;
            const before = isSharedInSpace(privacy, space.id, space.memberCount);
            if (before !== isSharedInSpace(next, space.id, space.memberCount)) {
                overrides[space.id] = before;
                frozen.push(space.id);
            }
        }
        this.pending = frozen.length ? { value, frozen } : undefined;
        this.update({ spaceDefault: value, spaceOverrides: overrides });
    };

    public applySpaceDefault = (apply: boolean): void => {
        const pending = this.pending;
        this.pending = undefined;
        if (!pending || !apply) {
            this.refresh();
            return;
        }
        const overrides = { ...this.privacy.spaceOverrides };
        for (const id of pending.frozen) delete overrides[id];
        this.update({ spaceOverrides: overrides });
    };

    public setSpaceShared = (spaceId: string, shared: boolean): void => {
        this.update({ spaceOverrides: { ...this.privacy.spaceOverrides, [spaceId]: shared } });
    };

    public unhidePerson = (userId: string): void => {
        this.update({ hiddenFrom: this.privacy.hiddenFrom.filter((id) => id !== userId) });
    };

    public setKind = (kind: SharedKind, on: boolean): void => {
        this.update({ kinds: { ...this.privacy.kinds, [kind]: on } });
    };

    public setShowDetails = (showDetails: boolean): void => {
        this.update({ showDetails });
    };

    public setAllowAskToJoin = (allowAskToJoin: boolean): void => {
        this.update({ allowAskToJoin });
    };

    public setFriendsJoinWithoutAsking = (friendsJoinWithoutAsking: boolean): void => {
        this.update({ friendsJoinWithoutAsking });
    };

    public setKeepHistory = (keepHistory: boolean): void => {
        this.update({ keepHistory });
    };

    public setHistoryAudience = (historyAudience: HistoryAudienceChoice): void => {
        this.update({ historyAudience });
    };

    public clearHistory = (): void => {
        this.props.source.removeRecent();
    };

    public setPreviewViewer = (viewer: PreviewViewer, spaceId?: string): void => {
        this.previewViewer = viewer;
        if (spaceId) this.previewSpaceId = spaceId;
        this.refresh();
    };
}
