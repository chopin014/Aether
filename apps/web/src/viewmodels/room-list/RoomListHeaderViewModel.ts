/*
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    JoinRule,
    KnownMembership,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomEvent,
    RoomType,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import {
    BaseViewModel,
    type RoomListHeaderViewSnapshot,
    type RoomListHeaderViewModel as RoomListHeaderViewModelInterface,
    type SortOption,
} from "@element-hq/web-shared-components";

import defaultDispatcher from "../../dispatcher/dispatcher";
import PosthogTrackers from "../../PosthogTrackers";
import { Action } from "../../dispatcher/actions";
import { getMetaSpaceName, type MetaSpace, UPDATE_HOME_BEHAVIOUR, UPDATE_SELECTED_SPACE } from "../../stores/spaces";
import type SpaceStore from "../../stores/spaces/SpaceStore";
import { shouldShowSpaceSettings, showCreateNewRoom, showSpaceInvite, showSpaceSettings } from "../../utils/space";
import type { ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import type { RoomListSectionsCollapseStateChangedPayload } from "../../dispatcher/payloads/RoomListSectionsCollapseStateChangedPayload";
import SettingsStore from "../../settings/SettingsStore";
import RoomListStoreV3 from "../../stores/room-list-v3/RoomListStoreV3";
import { SortingAlgorithm } from "../../stores/room-list-v3/skip-list/sorters";
import { SettingLevel } from "../../settings/SettingLevel";
import { createRoom, hasCreateRoomRights } from "./utils";
import { ReleaseAnnouncementStore } from "../../stores/ReleaseAnnouncementStore";
import { keepIfSame } from "../../utils/keepIfSame";
import { SpaceLayoutStore, SpaceLayoutStoreEvent } from "../../stores/space-layout/SpaceLayoutStore";
import { reportLayoutError, showCreateCategory } from "./serverCategories";
import { TimedMutes, TimedMutesEvent } from "../../stores/notifications/TimedMutes";
import {
    getServerMute,
    getServerNotificationLevel,
    markServerAsRead,
    muteServer,
    SERVER_NOTIFICATIONS_ACCOUNT_DATA_TYPE,
    setServerNotificationLevel,
    unmuteServer,
} from "../../stores/notifications/ServerNotifications";
import { isDesktopChannelList } from "./DesktopChannelSections";
import { viewedAsPermissions, ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";

export interface Props {
    /**
     * The Matrix client instance.
     */
    matrixClient: MatrixClient;
    /**
     * The space store instance.
     */
    spaceStore: SpaceStore;
}

/**
 * ViewModel for the RoomListHeader.
 * Manages the state and actions for the room list header.
 */
export class RoomListHeaderViewModel
    extends BaseViewModel<RoomListHeaderViewSnapshot, Props>
    implements RoomListHeaderViewModelInterface
{
    /**
     * Reference to the currently active space.
     * Used to manage event listeners.
     */
    private activeSpace: Room | null;

    public constructor(props: Props) {
        super(props, getInitialSnapshot(props.spaceStore, props.matrixClient));

        // Listen for video rooms feature flag changes
        const settingsFeatureVideoRef = SettingsStore.watchSetting(
            "feature_video_rooms",
            null,
            this.onVideoRoomsFeatureFlagChange,
        );
        this.disposables.track(() => SettingsStore.unwatchSetting(settingsFeatureVideoRef));

        const settingsShowSectionsRef = SettingsStore.watchSetting(
            "RoomList.showSections",
            null,
            this.onShowSectionsChange,
        );
        this.disposables.track(() => SettingsStore.unwatchSetting(settingsShowSectionsRef));

        // Listen for space changes
        this.disposables.trackListener(props.spaceStore, UPDATE_SELECTED_SPACE, this.onSpaceChange);
        this.disposables.trackListener(props.spaceStore, UPDATE_HOME_BEHAVIOUR, this.onHomeBehaviourChange);

        // Listen for space name changes
        this.activeSpace = props.spaceStore.activeSpaceRoom;
        if (this.activeSpace) {
            this.disposables.trackListener(this.activeSpace, RoomEvent.Name, this.onSpaceNameChange);
        }

        // Listen for section collapse state changes from RoomListViewModel
        const dispatcherRef = defaultDispatcher.register(this.onDispatch);
        this.disposables.track(() => defaultDispatcher.unregister(dispatcherRef));

        this.disposables.trackListener(
            ReleaseAnnouncementStore.instance,
            "releaseAnnouncementChanged",
            this.onReleaseAnnouncementChanged,
        );

        // Who may change the server's layout, and whether its muted channels are hidden, show in its menu.
        this.disposables.trackListener(
            SpaceLayoutStore.instance,
            SpaceLayoutStoreEvent.Changed,
            this.refreshServerMenu,
        );
        // The server's mute and notification level are the person's own settings for it, and its mute lasts while
        // its channels are muted by it.
        this.disposables.trackListener(props.matrixClient, RoomEvent.AccountData, this.onAccountData);
        this.disposables.trackListener(TimedMutes.instance, TimedMutesEvent.Changed, this.refreshServerMenu);
        // Viewing the server as some roles, the header offers only what they may do.
        this.disposables.trackListener(ViewAsRoleStore.instance, ViewAsRoleStoreEvent.Changed, this.onSpaceChange);
        this.disposables.track(() => clearTimeout(this.muteEndTimer));
        this.refreshServerMenu();
    }

    private readonly onAccountData = (...args: unknown[]): void => {
        if ((args[0] as MatrixEvent).getType() === SERVER_NOTIFICATIONS_ACCOUNT_DATA_TYPE) this.refreshServerMenu();
    };

    /** The server whose menu this is, when a desktop server is open. */
    private get server(): Room | null {
        const space = this.props.spaceStore.activeSpaceRoom;
        return space && isDesktopChannelList(space.roomId) ? space : null;
    }

    /** Wakes the menu up when the server's mute ends, to offer muting again. */
    private muteEndTimer?: ReturnType<typeof setTimeout>;

    private readonly refreshServerMenu = (): void => {
        const space = this.server;
        const store = SpaceLayoutStore.instance;
        const mute = space ? getServerMute(space) : undefined;
        const serverMenu = space
            ? {
                  canCreateCategory:
                      store.canEditLayout(space) &&
                      (viewedAsPermissions(this.props.matrixClient, space)?.has("manage_channels") ?? true),
                  hideMutedChannels: store.isHidingMutedChannels(space),
                  isMuted: !!mute,
                  ...(mute?.until !== undefined ? { mutedUntil: mute.until } : {}),
                  notificationLevel: getServerNotificationLevel(space),
              }
            : undefined;
        this.snapshot.merge({ serverMenu: keepIfSame(this.snapshot.current.serverMenu, serverMenu) });
        clearTimeout(this.muteEndTimer);
        if (mute?.until !== undefined) {
            this.muteEndTimer = setTimeout(this.refreshServerMenu, Math.min(mute.until - Date.now() + 1, 2 ** 31 - 1));
        }
    };

    public markServerAsRead = (): void => {
        const space = this.server;
        if (space) markServerAsRead(space).catch((error) => logger.warn("Failed to mark a server as read", error));
    };

    public muteServer = (duration: number | null): void => {
        const space = this.server;
        if (space) muteServer(space, duration).catch((error) => logger.warn("Failed to mute a server", error));
    };

    public unmuteServer = (): void => {
        const space = this.server;
        if (space) unmuteServer(space).catch((error) => logger.warn("Failed to unmute a server", error));
    };

    public setServerNotificationLevel = (level: "all" | "mentions"): void => {
        const space = this.server;
        if (!space) return;
        setServerNotificationLevel(space, level).catch((error) =>
            logger.warn("Failed to change a server's notifications", error),
        );
    };

    public createCategory = (): void => {
        const space = this.server;
        if (space) showCreateCategory(space);
    };

    public toggleHideMutedChannels = (): void => {
        const space = this.server;
        if (!space) return;
        const store = SpaceLayoutStore.instance;
        store.setHidingMutedChannels(space, !store.isHidingMutedChannels(space)).catch(reportLayoutError);
    };

    /** Go back to the server the open one is nested in. */
    public openParentServer = (): void => {
        const parent = parentServerOf(this.props.spaceStore, this.props.matrixClient);
        if (parent) this.props.spaceStore.setActiveSpace(parent.roomId);
    };

    /**
     * Handles space change events.
     */
    private readonly onSpaceChange = (): void => {
        const activeSpace = this.props.spaceStore.activeSpaceRoom;

        this.activeSpace?.off(RoomEvent.Name, this.onSpaceNameChange);
        this.activeSpace = activeSpace;

        // Add new room listener if needed
        if (this.activeSpace) {
            this.disposables.trackListener(this.activeSpace, RoomEvent.Name, this.onSpaceNameChange);
        }

        this.snapshot.merge({
            ...computeHeaderSpaceState(this.props.spaceStore, this.props.matrixClient),
        });
        this.refreshServerMenu();
    };

    /**
     * Handles home behaviour change events.
     */
    private readonly onHomeBehaviourChange = (): void => {
        this.snapshot.merge({ title: getHeaderTitle(this.props.spaceStore) });
    };

    /**
     * Handles space name change events.
     */
    private onSpaceNameChange = (): void => {
        this.snapshot.merge({ title: getHeaderTitle(this.props.spaceStore) });
    };

    /**
     * Handles video rooms feature flag change events.
     */
    private readonly onVideoRoomsFeatureFlagChange = (): void => {
        this.snapshot.merge({
            canCreateVideoRoom: getCanCreateVideoRoom(this.snapshot.current.canCreateRoom),
        });
    };

    /**
     * Handles show sections setting change events.
     */
    private readonly onShowSectionsChange = (): void => {
        this.snapshot.merge({
            areSectionsEnabled: SettingsStore.getValue("RoomList.showSections"),
        });
    };

    public createChatRoom = (e: Event): void => {
        defaultDispatcher.fire(Action.CreateChat);
        PosthogTrackers.trackInteraction("WebRoomListHeaderPlusMenuCreateChatItem", e);
    };

    public createRoom = (e: Event): void => {
        void createRoom(this.activeSpace);
        PosthogTrackers.trackInteraction("WebRoomListHeaderPlusMenuCreateRoomItem", e);
    };

    public createVideoRoom = (): void => {
        const type =
            SettingsStore.getValue("feature_desktop_shell") ||
            SettingsStore.getValue("feature_element_call_video_rooms")
                ? RoomType.UnstableCall
                : RoomType.ElementVideo;
        if (this.activeSpace) {
            void showCreateNewRoom(this.activeSpace, type);
        } else {
            defaultDispatcher.dispatch({
                action: Action.CreateRoom,
                type,
            });
        }
    };

    public openSpaceHome = (): void => {
        if (!this.activeSpace) return;
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: this.activeSpace.roomId,
            metricsTrigger: undefined,
        });
    };

    public inviteInSpace = (): void => {
        if (!this.activeSpace) return;
        showSpaceInvite(this.activeSpace);
    };

    public openSpaceSettings = (): void => {
        if (!this.activeSpace) return;
        showSpaceSettings(this.activeSpace);
    };

    public sort = (option: SortOption): void => {
        const oldSortingAlgorithm = RoomListStoreV3.instance.activeSortAlgorithm;
        let newSortingAlgorithm: SortingAlgorithm;
        switch (option) {
            case "alphabetical":
                newSortingAlgorithm = SortingAlgorithm.Alphabetic;
                break;
            case "recent":
                newSortingAlgorithm = SortingAlgorithm.Recency;
                break;
            case "unread-first":
                newSortingAlgorithm = SortingAlgorithm.Unread;
                break;
        }
        RoomListStoreV3.instance.resort(newSortingAlgorithm);
        this.snapshot.merge({ activeSortOption: option });

        // Record analytics for this action
        if (oldSortingAlgorithm) {
            PosthogTrackers.trackRoomListSortingAlgorithmChange(oldSortingAlgorithm, newSortingAlgorithm);
        }
    };

    public toggleMessagePreview = (): void => {
        PosthogTrackers.trackInteraction("WebRoomListMessagePreviewToggle");

        const isMessagePreviewEnabled = !SettingsStore.getValue("RoomList.showMessagePreview");
        void SettingsStore.setValue("RoomList.showMessagePreview", null, SettingLevel.DEVICE, isMessagePreviewEnabled);
        this.snapshot.merge({ isMessagePreviewEnabled });
    };

    public createSection = (): void => {
        void RoomListStoreV3.instance.createSection();
        PosthogTrackers.trackSectionCreation("RoomListHeader");
    };

    public collapseOrExpandSections = (): void => {
        const action =
            this.snapshot.current.collapseSections === "expand"
                ? Action.RoomListExpandAllSections
                : Action.RoomListCollapseAllSections;
        defaultDispatcher.fire(action);

        const kind = action === Action.RoomListExpandAllSections ? "Expand" : "Collapse";
        PosthogTrackers.trackCollapseOrExpandSection(kind, "RoomListHeader");
    };

    private readonly onDispatch = (payload: { action: string }): void => {
        if (payload.action === Action.RoomListSectionsCollapseStateChanged) {
            const { collapseSections } = payload as RoomListSectionsCollapseStateChangedPayload;
            this.snapshot.merge({
                collapseSections: collapseSections && (collapseSections === "collapse" ? "expand" : "collapse"),
            });
        }
    };

    public closeSectionReleaseAnnouncement = (): void => {
        void ReleaseAnnouncementStore.instance.nextReleaseAnnouncement();
        this.snapshot.merge({ displaySectionReleaseAnnouncement: false });
    };

    public onReleaseAnnouncementChanged = (): void => {
        const displaySectionReleaseAnnouncement =
            ReleaseAnnouncementStore.instance.getReleaseAnnouncement() === "room_list_section";
        this.snapshot.merge({ displaySectionReleaseAnnouncement });
    };
}

/**
 * Get the initial snapshot for the RoomListHeaderViewModel.
 * @param spaceStore - The space store instance.
 * @param matrixClient - The Matrix client instance.
 * @returns
 */
function getInitialSnapshot(spaceStore: SpaceStore, matrixClient: MatrixClient): RoomListHeaderViewSnapshot {
    const sortingAlgorithm = SettingsStore.getValue("RoomList.preferredSorting");

    let activeSortOption: SortOption;
    switch (sortingAlgorithm) {
        case SortingAlgorithm.Alphabetic:
            activeSortOption = "alphabetical";
            break;
        case SortingAlgorithm.Recency:
            activeSortOption = "recent";
            break;
        case SortingAlgorithm.Unread:
            activeSortOption = "unread-first";
            break;
    }

    const isMessagePreviewEnabled = SettingsStore.getValue("RoomList.showMessagePreview");

    return {
        activeSortOption,
        isMessagePreviewEnabled,
        callRoomsAreVoice: SettingsStore.getValue("feature_desktop_shell"),
        ...computeHeaderSpaceState(spaceStore, matrixClient),
    };
}

/**
 * Get the header title based on the active space.
 * @param spaceStore - The space store instance.
 */
function getHeaderTitle(spaceStore: SpaceStore): string {
    const activeSpace = spaceStore.activeSpaceRoom;
    const spaceName = activeSpace?.name;
    return spaceName ?? getMetaSpaceName(spaceStore.activeSpace as MetaSpace, spaceStore.allRoomsInHome);
}

/**
 * Determine if the user can create a video room.
 * @param canCreateRoom - Whether the user can create a room.
 */
function getCanCreateVideoRoom(canCreateRoom: boolean): boolean {
    return SettingsStore.getValue("feature_video_rooms") && canCreateRoom;
}

/**
 * The server the open desktop server is nested in, which the header leads back to: the first one the user is in that
 * lists it. A top-level server has none.
 */
function parentServerOf(spaceStore: SpaceStore, matrixClient: MatrixClient): Room | null {
    const space = spaceStore.activeSpaceRoom;
    if (!space || !isDesktopChannelList(space.roomId)) return null;
    for (const parentId of spaceStore.getKnownParents(space.roomId)) {
        const parent = matrixClient.getRoom(parentId);
        if (parent?.isSpaceRoom() && parent.getMyMembership() === KnownMembership.Join) return parent;
    }
    return null;
}

/**
 * Computes the header space state based on the active space and user permissions.
 * @param spaceStore - The space store instance.
 * @param matrixClient - The Matrix client instance.
 * @returns The header space state containing title, permissions, and display flags.
 */
function computeHeaderSpaceState(
    spaceStore: SpaceStore,
    matrixClient: MatrixClient,
): Omit<RoomListHeaderViewSnapshot, "activeSortOption" | "isMessagePreviewEnabled"> {
    const displaySectionReleaseAnnouncement =
        ReleaseAnnouncementStore.instance.getReleaseAnnouncement() === "room_list_section";
    const areSectionsEnabled = SettingsStore.getValue("RoomList.showSections");

    const activeSpace = spaceStore.activeSpaceRoom;
    const title = getHeaderTitle(spaceStore);

    const canCreateRoom = hasCreateRoomRights(matrixClient, activeSpace);
    const canCreateVideoRoom = getCanCreateVideoRoom(canCreateRoom);
    const displaySpaceMenu = Boolean(activeSpace);
    // Viewing the server as some roles, only what those roles may do is offered, as on Discord.
    const viewedAs = activeSpace ? viewedAsPermissions(matrixClient, activeSpace) : undefined;
    const canInviteInSpace =
        Boolean(
            activeSpace?.getJoinRule() === JoinRule.Public || activeSpace?.canInvite(matrixClient.getSafeUserId()),
        ) &&
        (viewedAs?.has("create_invite") ?? true);
    const canAccessSpaceSettings =
        Boolean(activeSpace && shouldShowSpaceSettings(activeSpace)) &&
        (viewedAs ? viewedAs.has("manage_server") || viewedAs.has("manage_roles") : true);
    const parent = parentServerOf(spaceStore, matrixClient);

    return {
        title,
        parentServer: parent ? { name: parent.name } : undefined,
        canCreateRoom,
        canCreateVideoRoom,
        displaySpaceMenu,
        canInviteInSpace,
        canAccessSpaceSettings,
        displaySectionReleaseAnnouncement,
        areSectionsEnabled,
    };
}
