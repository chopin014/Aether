/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
    BaseViewModel,
    type RoomListViewSnapshot,
    type FilterId,
    type RoomListViewActions,
    type RoomListViewState,
    type RoomListSection,
    _t,
    type ToastType,
} from "@element-hq/web-shared-components";
import { KnownMembership, Room, type MatrixClient, PendingEventOrdering, RoomType } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import {
    categoryIdOfTag,
    categoryTitle,
    DESKTOP_UNCATEGORIZED,
    getDesktopCategories,
    getDesktopCategoryMembers,
    getDesktopChannelSections,
    isConnectedTo,
    isDesktopChannelList,
    isDesktopChannelSection,
    isRoomMuted,
} from "./DesktopChannelSections";
import { reportLayoutError, showCreateCategory } from "./serverCategories";
import { SpaceLayoutStore, SpaceLayoutStoreEvent } from "../../stores/space-layout/SpaceLayoutStore";
import { viewedAsPermissions, ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";
import { RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { TimedMutes } from "../../stores/notifications/TimedMutes";
import { ServerNotificationDefaults } from "../../stores/notifications/ServerNotifications";
import { getCategories } from "../../stores/space-layout/SpaceLayout";
import { moveCategory, moveChannel } from "../../stores/space-layout/spaceLayoutActions";
import { showCreateNewRoom, showSpaceInvite, shouldShowSpaceInvite } from "../../utils/space";

import { Action } from "../../dispatcher/actions";
import dispatcher from "../../dispatcher/dispatcher";
import { type ViewRoomDeltaPayload } from "../../dispatcher/payloads/ViewRoomDeltaPayload";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type RoomListSectionsCollapseStateChangedPayload } from "../../dispatcher/payloads/RoomListSectionsCollapseStateChangedPayload";
import type SpaceStore from "../../stores/spaces/SpaceStore";
import { UPDATE_SELECTED_SPACE } from "../../stores/spaces";
import RoomListStoreV3, {
    RoomListStoreV3Event,
    type RoomsResult,
    type Section,
} from "../../stores/room-list-v3/RoomListStoreV3";
import { FilterEnum } from "../../stores/room-list-v3/skip-list/filters";
import {
    RoomNotificationStateStore,
    UPDATE_STATUS_INDICATOR,
} from "../../stores/notifications/RoomNotificationStateStore";
import { RoomListItemViewModel } from "./RoomListItemViewModel";
import { PreviewRoomListItemViewModel, type PreviewRoomListItemProps } from "./PreviewRoomListItemViewModel";
import { UnjoinedChannelItemViewModel } from "./UnjoinedChannelItemViewModel";
import { ServerFolderItemViewModel } from "./ServerFolderItemViewModel";
import {
    type FolderLayout,
    type FolderPlan,
    isFolderExpanded,
    planFolders,
    setFolderExpanded,
    standInRoom,
} from "./serverFolders";
import { waitForRoom } from "../../utils/room/waitForRoom";
import { UnjoinedChannelsStore, UnjoinedChannelsStoreEvent } from "../../stores/spaces/UnjoinedChannelsStore";
import { type ServerChannel } from "../../utils/servers/serverChannels";
import { hasCreateRoomRights } from "./utils";
import { keepIfSame } from "../../utils/keepIfSame";
import { DefaultTagID } from "../../stores/room-list-v3/skip-list/tag";
import { RoomListSectionHeaderViewModel } from "./RoomListSectionHeaderViewModel";
import {
    getCustomSectionData,
    isCustomSectionTag,
    isSectionExpanded,
    CHATS_TAG,
} from "../../stores/room-list-v3/section";
import { tagRoom } from "../../utils/room/tagRoom";
import { getSectionTagForRoom } from "../../utils/room/getSectionTagForRoom";
import SettingsStore from "../../settings/SettingsStore";
import { type RoomViewStore } from "../../stores/RoomViewStore.tsx";
import { UPDATE_EVENT } from "../../stores/AsyncStore";
import { EffectiveMembership, getEffectiveMembership } from "../../utils/membership";
import { moveVoiceMember } from "../../utils/call/moveVoiceMember";

/**
 * Tracks the position of the active room within a specific section.
 * Used to implement sticky room behaviour so the selected room doesn't
 * jump around when the room list is re-sorted.
 */
interface StickyRoomPosition {
    /** The tag of the section the room belongs to. */
    sectionTag: string;
    /** The index of the room within that section. */
    indexInSection: number;
}

interface RoomListViewModelProps {
    client: MatrixClient;
    roomViewStore: RoomViewStore;
    spaceStore: SpaceStore;
}

const filterKeyToIdMap: Map<FilterEnum, FilterId> = new Map([
    [FilterEnum.UnreadFilter, "unread"],
    [FilterEnum.PeopleFilter, "people"],
    [FilterEnum.RoomsFilter, "rooms"],
    [FilterEnum.FavouriteFilter, "favourite"],
    [FilterEnum.MentionsFilter, "mentions"],
    [FilterEnum.InvitesFilter, "invites"],
    [FilterEnum.LowPriorityFilter, "low_priority"],
]);

/**
 * Filters that are redundant when sections are enabled: Invites, Favourites and Low Priority rooms
 * already have their own sections, so these filters are only shown as chips when sectioning
 * is disabled (see {@link getVisibleFilterIds}).
 */
const SECTION_ONLY_FILTER_IDS: ReadonlySet<FilterId> = new Set<FilterId>(["favourite", "low_priority", "invites"]);

/**
 * Compute the filter ids to display as primary filter chips.
 * When sections are enabled, the Invites, Favourites and Low Priority filters are hidden because
 * those rooms are surfaced as dedicated sections instead.
 */
function getVisibleFilterIds(): FilterId[] {
    const areSectionsEnabled = SettingsStore.getValue("RoomList.showSections");
    const filterIds = [...filterKeyToIdMap.values()];
    return areSectionsEnabled ? filterIds.filter((id) => !SECTION_ONLY_FILTER_IDS.has(id)) : filterIds;
}

/**
 * Get the title to display in the header of a section.
 * @param tag - The tag of the section.
 */
function getSectionTitle(tag: string): string {
    switch (tag) {
        case DefaultTagID.Invite:
            return _t("room_list|section|invites");
        case DefaultTagID.Favourite:
            return _t("room_list|section|favourites");
        case DefaultTagID.LowPriority:
            return _t("room_list|section|low_priority");
        case DefaultTagID.DM:
            return _t("common|people");
        case CHATS_TAG:
            // Without a People section, this section holds the direct messages too, so it keeps its
            // broader name.
            return SettingsStore.getValue("RoomList.showPeopleSection")
                ? _t("common|rooms")
                : _t("room_list|section|chats");
        default:
            return (isCustomSectionTag(tag) && getCustomSectionData()[tag]?.name) || tag;
    }
}

export class RoomListViewModel
    extends BaseViewModel<RoomListViewSnapshot, RoomListViewModelProps>
    implements RoomListViewActions
{
    // State tracking
    private activeFilter: FilterEnum | undefined = undefined;
    private roomsResult: RoomsResult;
    /**
     * List of sections to display in the room list, derived from roomsResult and section header view model expansion state.
     */
    private sections: Section[] = [];
    private lastActiveRoomPosition: StickyRoomPosition | undefined = undefined;

    // Child view model management
    private readonly roomItemViewModels = new Map<string, RoomListItemViewModel>();
    // This map is intentionally additive (never cleared except on space changes) to avoid a race condition:
    // a list update can refresh roomsResult and roomsMap before the view re-renders, so the view may still
    // request a view model for a room that was removed from the latest list. Keeping old entries prevents a crash.
    private roomsMap = new Map<string, Room>();
    // Don't clear section vm because we want to keep the expand/collapse state even during space changes.
    private readonly roomSectionHeaderViewModels = new Map<string, RoomListSectionHeaderViewModel>();
    /**
     * When dragging sections, we want to temporarily expand all sections to make it easier to move rooms between sections.
     * This map stores the original expansion state of each section before the drag starts, so we can restore it after the drag ends.
     */
    private readonly savedExpansionStates = new Map<string, boolean>();

    /**
     * Reference to the currently displayed event toast's auto-close timer, used to dismiss it
     * after a timeout (see {@link showToast}).
     */
    private toastRef?: number;

    /**
     * The currently active transient event toast ("section_created" / "chat_moved"), if any.
     * Distinct from the derived "unread_activity" toast: this is set imperatively by an event
     * and auto-dismisses, whereas unread activity is recomputed from list/notification state.
     * {@link recomputeToast} reconciles the two into the single {@link RoomListViewSnapshot.toast}.
     */
    private eventToast?: ToastType;

    /**
     * Whether there is currently unread activity (a notification count) in a room scrolled below
     * the visible area of the list. Recomputed by {@link updateUnreadActivityBelow}; surfaced as
     * the "unread_activity" toast by {@link recomputeToast} when no event toast takes precedence.
     */
    private hasUnreadActivityBelow = false;

    /**
     * The last genuinely-visible index reported by the virtualized list (excluding the
     * rendered overscan buffer), in the list's own entry space (room indices for a flat
     * list; including a slot per section header for a grouped list). Initialised to -1 so
     * that nothing is considered "below the fold" until the view reports the fold.
     */
    private foldIndex = -1;

    /**
     * Imperative scroll handle registered by the view (see {@link setScrollToIndex}). The view
     * owns the virtualized list's scroll handle, so it provides this; we call it to scroll a
     * given item index into view in response to user actions.
     */
    private scrollToIndex?: (index: number) => void;

    /**
     * A room waiting to be scrolled into view. Selecting a room in another space switches the
     * active space asynchronously, so the room is not in {@link roomsResult} yet when the request
     * arrives; it is retried each time the list settles, for as long as it stays the active room.
     */
    private roomIdToScroll?: string;

    /** Guards {@link scrollToRequestedRoom} against the list update it can trigger itself. */
    private isResolvingRoomIdToScroll = false;

    /**
     * The item for the open room when it isn't in {@link roomsResult} because the user isn't a member of it.
     * See {@link updatePreviewItem}.
     */
    private previewItem?: PreviewRoomListItemViewModel;

    /**
     * The room of {@link previewItem}, added at the top of the Chats section by {@link withPreviewRoom}.
     * When the client doesn't know the room, this is an empty `Room` used only to place the item in the sections.
     */
    private previewRoom?: Room;

    /**
     * The channels of the open server that the user is not in, in the server's order, each with an empty `Room` used
     * only to place it by the server's layout. See {@link updateUnjoinedChannels}.
     */
    private unjoinedChannels = new Map<string, UnjoinedChannel>();
    private readonly unjoinedItems = new Map<string, UnjoinedChannelItemViewModel>();

    /** The servers nested in the open one, shown as folders. See {@link updateUnjoinedChannels}. */
    private folderLayout?: FolderLayout;
    private readonly folderItems = new Map<string, ServerFolderItemViewModel>();
    /** Folders opened or closed on this device whose new state is still being saved. */
    private readonly folderOverrides = new Map<string, boolean>();
    /** The rooms each section lists inside its open folders. */
    private nestedRoomIds = new Map<string, string[]>();

    public constructor(props: RoomListViewModelProps) {
        const activeSpace = props.spaceStore.activeSpaceRoom;

        // Get initial rooms
        const roomsResult = RoomListStoreV3.instance.getSortedRoomsInActiveSpace(undefined);
        const canCreateRoom = hasCreateRoomRights(props.client, activeSpace);

        const filterIds = getVisibleFilterIds();

        // No section header view models exist yet, so read the persisted expansion state directly
        SpaceLayoutStore.instance.watch(props.client);
        TimedMutes.instance.watch(props.client);
        ServerNotificationDefaults.instance.watch(props.client);
        UnjoinedChannelsStore.instance.watch(props.client);
        const selectedRoomId = props.roomViewStore.getRoomId();
        const { sections, isFlatList } = computeSections(
            roomsResult,
            getDesktopChannelSections(roomsResult, { selectedRoomId }),
            (tag) => isSectionExpanded(roomsResult.spaceId, tag),
            (room) => keepInCollapsedCategory(room, selectedRoomId),
            emptyCategoryFilter(roomsResult, canEditLayout(props.client, roomsResult.spaceId)),
        );
        const isRoomListEmpty = isEmptyList(roomsResult, sections);

        super(props, {
            // Initial view state - start with empty, will populate in async init
            isLoadingRooms:
                RoomListStoreV3.instance.isLoadingRooms ||
                isLookingUpChannels(props.client, roomsResult.spaceId, isRoomListEmpty),
            isRoomListEmpty,
            isSpaceInvite: isSpaceInvite(props.client, roomsResult.spaceId),
            filterIds,
            hidePrimaryFilters: SettingsStore.getValue("feature_desktop_shell"),
            isSpaceChannelList: isDesktopChannelList(roomsResult.spaceId),
            activeFilterId: undefined,
            roomListState: {
                activeRoomIndex: undefined,
                spaceId: roomsResult.spaceId,
                filterKeys: undefined,
            },
            isFlatList,
            sections: toRoomListSection(sections, canEditLayout(props.client, roomsResult.spaceId)),
            canCreateRoom,
        });

        this.roomsResult = roomsResult;
        this.sections = sections;

        // Build initial roomsMap from roomsResult
        this.updateRoomsMap(roomsResult);

        // Subscribe to room list updates
        this.disposables.trackListener(RoomListStoreV3.instance, RoomListStoreV3Event.ListsUpdate, this.onListsUpdate);

        // Subscribe to room list loaded
        this.disposables.trackListener(RoomListStoreV3.instance, RoomListStoreV3Event.ListsLoaded, this.onListsLoaded);

        // A server's categories, its channels' places in them and the person's sidebar preferences
        this.disposables.trackListener(
            SpaceLayoutStore.instance,
            SpaceLayoutStoreEvent.Changed,
            this.onSpaceLayoutChanged as (...args: unknown[]) => void,
        );

        // The channels of a server the user is not in, listed with the rest
        this.disposables.trackListener(
            UnjoinedChannelsStore.instance,
            UnjoinedChannelsStoreEvent.Changed,
            this.onSpaceLayoutChanged as (...args: unknown[]) => void,
        );

        // Viewing the server as some roles hides the channels they can't see, and so do changes to those roles
        this.disposables.trackListener(
            ViewAsRoleStore.instance,
            ViewAsRoleStoreEvent.Changed,
            this.onViewAsRoleChanged,
        );
        this.disposables.trackListener(
            RoleStore.instance,
            RoleStoreEvent.Changed,
            this.onServerRolesChanged as (...args: unknown[]) => void,
        );

        // Folder states waiting to be saved belong to the server that was open
        this.disposables.trackListener(props.spaceStore, UPDATE_SELECTED_SPACE, this.onSelectedSpaceChanged);

        // Subscribe to section creation
        this.disposables.trackListener(
            RoomListStoreV3.instance,
            RoomListStoreV3Event.SectionCreated,
            this.onSectionCreated as (...args: unknown[]) => void,
        );

        // Subscribe to room tagging
        this.disposables.trackListener(RoomListStoreV3.instance, RoomListStoreV3Event.RoomTagged, this.onRoomTagged);

        // Recompute the "unread activity below" toast when room notification state
        // changes (e.g. a room below the fold becomes unread, or is marked read).
        this.disposables.trackListener(
            RoomNotificationStateStore.instance,
            UPDATE_STATUS_INDICATOR,
            this.updateUnreadActivityBelow,
        );

        // Subscribe to active room changes to update selected room
        const dispatcherRef = dispatcher.register(this.onDispatch);
        this.disposables.track(() => {
            dispatcher.unregister(dispatcherRef);
        });

        // Recompute the lis when setting changes
        const showSectionsRef = SettingsStore.watchSetting("RoomList.showSections", null, this.onShowSectionsChange);
        const showPeopleSectionRef = SettingsStore.watchSetting(
            "RoomList.showPeopleSection",
            null,
            this.onShowPeopleSectionChange,
        );
        this.disposables.track(() => {
            SettingsStore.unwatchSetting(showSectionsRef);
            SettingsStore.unwatchSetting(showPeopleSectionRef);
        });

        // The summary of the open room arrives after the room has been opened
        this.disposables.trackListener(props.roomViewStore, UPDATE_EVENT, this.onRoomViewStoreUpdate);

        // Track cleanup of all child view models
        this.disposables.track(() => {
            for (const viewModel of this.roomItemViewModels.values()) {
                viewModel.dispose();
            }
            this.roomItemViewModels.clear();
            this.previewItem?.dispose();
            for (const viewModel of this.unjoinedItems.values()) viewModel.dispose();
            this.unjoinedItems.clear();
            for (const viewModel of this.folderItems.values()) viewModel.dispose();
            this.folderItems.clear();
            for (const viewModel of this.roomSectionHeaderViewModels.values()) {
                viewModel.dispose();
            }
            this.roomSectionHeaderViewModels.clear();
        });

        this.disposables.track(() => clearTimeout(this.toastRef));

        // A room may already be open when the list is created
        this.onRoomViewStoreUpdate();
    }

    private readonly onSpaceLayoutChanged = (spaceId: string): void => {
        // A folder's server changing changes what the folder holds.
        if (spaceId === this.roomsResult.spaceId || this.folderLayout?.byId.has(spaceId))
            void this.updateRoomListData();
    };

    private readonly onViewAsRoleChanged = (): void => {
        void this.updateRoomListData();
    };

    private readonly onServerRolesChanged = (spaceId: string): void => {
        if (ViewAsRoleStore.instance.rolesFor(spaceId)) void this.updateRoomListData();
    };

    private readonly onSelectedSpaceChanged = (): void => {
        this.folderOverrides.clear();
    };

    /** The sections of a room list result, arranged by the server's layout when it lists a server's channels. */
    private channelSections(roomsResult: RoomsResult): Section[] {
        return getDesktopChannelSections(roomsResult, { selectedRoomId: this.props.roomViewStore.getRoomId() });
    }

    /** The server whose channels are listed, if the list shows a server's channels. */
    private get channelListSpace(): Room | null {
        if (!isDesktopChannelList(this.roomsResult.spaceId)) return null;
        return this.props.client.getRoom(this.roomsResult.spaceId);
    }

    private readonly onRoomViewStoreUpdate = (): void => {
        if (this.updatePreviewItem()) void this.updateRoomListData();
    };

    /**
     * Build the item for the open room when it isn't in the list and the user isn't a member of it,
     * e.g. a room they can knock on. The item goes away when another room is opened or when the room
     * enters the list, after the user has joined or knocked. It also sets {@link previewRoom}.
     * @returns whether the item has changed.
     */
    private updatePreviewItem(): boolean {
        const preview = this.getPreviewItemProps();
        if (preview?.roomId === this.previewItem?.roomId) return false;

        this.previewItem?.dispose();
        this.previewItem = preview && new PreviewRoomListItemViewModel(preview);
        const { client } = this.props;
        this.previewRoom =
            preview &&
            (client.getRoom(preview.roomId) ??
                new Room(preview.roomId, client, client.getSafeUserId(), {
                    pendingEventOrdering: PendingEventOrdering.Detached,
                }));
        return true;
    }

    /**
     * Add the room of the preview item at the top of the Chats section, so it is listed like any other room.
     */
    private withPreviewRoom(roomsResult: RoomsResult): RoomsResult {
        const previewRoom = this.previewRoom;
        if (!previewRoom) return roomsResult;

        return {
            ...roomsResult,
            sections: roomsResult.sections.map((section) =>
                section.tag === CHATS_TAG ? { ...section, rooms: [previewRoom, ...section.rooms] } : section,
            ),
        };
    }

    /**
     * Pick up the channels of the open server that the user is not in, for a server's channel list without a filter.
     * A channel in the list already, such as one just joined, is left out; its row is kept until then, so a channel
     * being joined never drops out of the list.
     */
    private updateUnjoinedChannels(): void {
        const { spaceId } = this.roomsResult;
        const showsServer = isDesktopChannelList(spaceId) && this.activeFilter === undefined;
        const channels = showsServer ? UnjoinedChannelsStore.instance.getChannels(spaceId) : [];
        const listed = new Set(
            this.roomsResult.sections.flatMap((section) => section.rooms.map((room) => room.roomId)),
        );

        // Pinned rooms and invitations keep their own sections, so only the server's channels go in folders.
        const channelRooms = this.roomsResult.sections
            .filter((section) => section.tag !== DefaultTagID.Invite && section.tag !== DefaultTagID.Favourite)
            .flatMap((section) => section.rooms);
        const space = showsServer ? this.props.client.getRoom(spaceId) : null;
        this.folderLayout = space
            ? planFolders(this.folderSource(spaceId), space, channelRooms, listed, this.folderLayout)
            : undefined;

        const next = new Map<string, UnjoinedChannel>();
        const keep = (roomId: string, entry: UnjoinedChannel): void => {
            const previous = this.unjoinedChannels.get(roomId);
            const same =
                previous?.channel === entry.channel &&
                previous.inFolder === entry.inFolder &&
                previous.serverToJoin?.roomId === entry.serverToJoin?.roomId;
            next.set(roomId, same ? previous : entry);
        };
        for (const channel of channels) {
            if (listed.has(channel.roomId)) continue;
            const room = this.unjoinedChannels.get(channel.roomId)?.room;
            keep(channel.roomId, {
                channel,
                room: room && room.name === channel.name ? room : standInRoom(this.props.client, channel),
                inFolder: false,
            });
        }
        for (const [roomId, entry] of this.folderLayout?.unjoined ?? []) {
            if (listed.has(roomId) || next.has(roomId)) continue;
            keep(roomId, { ...entry, inFolder: true });
        }
        // Rows whose channel changed or went get a fresh view model when next shown.
        for (const [roomId, item] of this.unjoinedItems) {
            if (next.get(roomId) === this.unjoinedChannels.get(roomId)) continue;
            item.dispose();
            this.unjoinedItems.delete(roomId);
        }
        this.unjoinedChannels = next;
        this.updateFolderItems();
    }

    /** What the folders of the open server are worked out from. */
    private folderSource(spaceId: string): Parameters<typeof planFolders>[0] {
        return {
            client: this.props.client,
            isRoomInSpace: (folderId, roomId) => this.props.spaceStore.isRoomInSpace(folderId, roomId, true),
            getChannels: (folderId) => UnjoinedChannelsStore.instance.getChannels(folderId),
            getSubservers: (folderId) => UnjoinedChannelsStore.instance.getSubservers(folderId),
            isExpanded: (folderId) => this.folderOverrides.get(folderId) ?? isFolderExpanded(spaceId, folderId),
        };
    }

    /** Keep a view model for each folder drawn, following what its server holds. */
    private updateFolderItems(): void {
        const plans = this.folderLayout?.byId ?? new Map<string, FolderPlan>();
        const canMove = canEditLayout(this.props.client, this.roomsResult.spaceId);
        for (const [roomId, item] of this.folderItems) {
            if (plans.has(roomId)) continue;
            item.dispose();
            this.folderItems.delete(roomId);
        }
        for (const [roomId, plan] of plans) {
            const state = {
                folder: plan.folder,
                expanded: plan.canExpand && this.isFolderOpen(roomId),
                canExpand: plan.canExpand,
                // Only the open server's own folders sit in its layout.
                canMove: canMove && plan.canExpand,
            };
            let item = this.folderItems.get(roomId);
            if (item) {
                item.update(state);
            } else {
                item = new ServerFolderItemViewModel({
                    ...state,
                    onToggle: () => this.toggleFolder(roomId),
                    onOpen: () => void this.openFolder(roomId),
                });
                this.folderItems.set(roomId, item);
            }
            item.setRooms(plan.joinedRooms);
        }
    }

    private isFolderOpen(folderId: string): boolean {
        return this.folderOverrides.get(folderId) ?? isFolderExpanded(this.roomsResult.spaceId, folderId);
    }

    /** Show or hide a folder's channels, and remember it on this device. */
    private toggleFolder(folderId: string): void {
        const spaceId = this.roomsResult.spaceId;
        const expanded = !this.isFolderOpen(folderId);
        this.folderOverrides.set(folderId, expanded);
        void setFolderExpanded(spaceId, folderId, expanded).finally(() => {
            if (this.folderOverrides.get(folderId) === expanded) this.folderOverrides.delete(folderId);
        });
        void this.updateRoomListData();
    }

    /** Open the server a folder stands for, joining it first if the user isn't in it yet. */
    private async openFolder(folderId: string): Promise<void> {
        const plan = this.folderLayout?.byId.get(folderId);
        if (!plan) return;
        const { client, spaceStore } = this.props;
        if (!plan.joined) {
            try {
                await client.joinRoom(folderId, { viaServers: plan.via });
            } catch (error) {
                logger.warn(`Could not join the server ${folderId}`, error);
                return;
            }
            const joined = await waitForRoom(
                client,
                folderId,
                (room) => room.isSpaceRoom() && room.getMyMembership() === KnownMembership.Join,
                10_000,
            );
            if (!joined || this.isDisposed) return;
        }
        spaceStore.setActiveSpace(folderId);
    }

    /**
     * Whether a row stays in a collapsed category: a channel the user is not in has nothing new to show, and a folder
     * stays while a channel inside it would.
     */
    private keepInCollapsedCategory(room: Room, selectedRoomId: string | null | undefined): boolean {
        if (this.unjoinedChannels.has(room.roomId)) return false;
        const plan = this.folderLayout?.byId.get(room.roomId);
        if (plan) return plan.joinedRooms.some((joined) => keepInCollapsedCategory(joined, selectedRoomId));
        return keepInCollapsedCategory(room, selectedRoomId);
    }

    /**
     * Add each open folder's contents beneath it, and the open channel inside a closed one. A collapsed category only
     * shows what needs attention, so a folder there only shows the open channel too.
     */
    private withFolderContents(sections: Section[], selectedRoomId: string | null | undefined): Section[] {
        this.nestedRoomIds = new Map();
        const layout = this.folderLayout;
        if (!layout?.folders.length) return sections;
        return sections.map((section) => {
            const sectionOpen =
                section.tag === DESKTOP_UNCATEGORIZED ||
                (this.roomSectionHeaderViewModels.get(section.tag)?.isExpanded ?? true);
            const nested: string[] = [];
            const rooms: Room[] = [];
            for (const room of section.rooms) {
                rooms.push(room);
                const plan = layout.byId.get(room.roomId);
                if (!plan?.canExpand) continue;
                const inside =
                    sectionOpen && this.isFolderOpen(room.roomId)
                        ? plan.contents
                        : plan.joinedRooms.filter((joined) => joined.roomId === selectedRoomId);
                for (const child of inside) {
                    rooms.push(child);
                    nested.push(child.roomId);
                }
            }
            if (nested.length) this.nestedRoomIds.set(section.tag, nested);
            return nested.length ? { ...section, rooms } : section;
        });
    }

    /**
     * Add the channels and nested servers of the open server that the user is not in, and its folders, to be placed by
     * the server's layout, and leave out the rooms that only show inside folders.
     */
    private withUnjoinedChannels(roomsResult: RoomsResult): RoomsResult {
        if (roomsResult.spaceId !== this.roomsResult.spaceId) return roomsResult;
        const hidden = this.folderLayout?.insideFolders;
        const added = [
            ...[...this.unjoinedChannels.values()].filter((entry) => !entry.inFolder).map((entry) => entry.room),
            ...(this.folderLayout?.folders.map((plan) => plan.room) ?? []),
        ];
        if (!hidden?.size && added.length === 0) return roomsResult;
        const sections = roomsResult.sections.map((section) =>
            hidden?.size && section.tag !== DefaultTagID.Invite && section.tag !== DefaultTagID.Favourite
                ? { ...section, rooms: section.rooms.filter((room) => !hidden.has(room.roomId)) }
                : section,
        );
        return { ...roomsResult, sections: [...sections, { tag: UNJOINED_CHANNELS_TAG, rooms: added }] };
    }

    private getUnjoinedItem(roomId: string): UnjoinedChannelItemViewModel | undefined {
        const unjoined = this.unjoinedChannels.get(roomId);
        if (!unjoined) return undefined;
        let item = this.unjoinedItems.get(roomId);
        if (!item) {
            item = new UnjoinedChannelItemViewModel({
                client: this.props.client,
                channel: unjoined.channel,
                serverToJoin: unjoined.serverToJoin,
            });
            this.unjoinedItems.set(roomId, item);
        }
        return item;
    }

    /**
     * Work out what to show for the open room if it isn't in the list and the user isn't a member of it.
     * The client has the room if the user has left it; otherwise all we have is its summary, which RoomView
     * only gets for rooms the client doesn't know.
     */
    private getPreviewItemProps(): PreviewRoomListItemProps | undefined {
        const roomId = this.props.roomViewStore.getRoomId();
        if (!roomId || this.roomsResult.sections.some((s) => s.rooms.some((room) => room.roomId === roomId))) {
            return undefined;
        }
        // A channel of the open server the user is not in already has its row.
        if (this.unjoinedChannels.has(roomId)) return undefined;

        let props: PreviewRoomListItemProps | undefined;
        const room = this.props.client.getRoom(roomId);
        if (room) {
            // A room the user is a member of is only missing because of the filters or the space
            if (getEffectiveMembership(room.getMyMembership()) !== EffectiveMembership.Leave) return undefined;
            props = {
                roomId,
                name: room.name,
                avatarUrl: room.getMxcAvatarUrl() ?? undefined,
                roomType: room.getType(),
            };
        } else {
            const summary = this.props.roomViewStore.getRoomSummary();
            if (!summary) return undefined;
            props = {
                roomId,
                name: summary.name ?? summary.canonical_alias ?? roomId,
                avatarUrl: summary.avatar_url,
                roomType: summary.room_type,
            };
        }

        // Spaces are shown in the space panel, not in the room list
        return props.roomType === RoomType.Space ? undefined : props;
    }

    public onToggleFilter = (filterId: FilterId): void => {
        // Find the FilterKey by matching the filter ID
        let filterKey: FilterEnum | undefined = undefined;
        for (const [key, id] of filterKeyToIdMap.entries()) {
            if (id === filterId) {
                filterKey = key;
                break;
            }
        }

        if (filterKey === undefined) return;

        // Toggle the filter - if it's already active, deactivate it
        const newFilter = this.activeFilter === filterKey ? undefined : filterKey;
        this.activeFilter = newFilter;

        // Update rooms result with new filter
        const filterKeys = this.activeFilter !== undefined ? [this.activeFilter] : undefined;
        this.roomsResult = RoomListStoreV3.instance.getSortedRoomsInActiveSpace(filterKeys);

        // Update roomsMap immediately before clearing VMs
        this.updateRoomsMap(this.roomsResult);

        void this.updateRoomListData();
    };

    /**
     * Handle changes to the {@link RoomList.showSections} setting.
     * Toggling sections is a rare action, so we simply reset the filters and rebuild
     * the list from scratch rather than trying to reconcile the previous state.
     */
    private readonly onShowSectionsChange = (): void => {
        this.activeFilter = undefined;
        this.clearViewModels();
        this.roomsResult = RoomListStoreV3.instance.getSortedRoomsInActiveSpace();
        this.updateRoomsMap(this.roomsResult);
        this.snapshot.merge({ filterIds: getVisibleFilterIds() });
        void this.updateRoomListData();
    };

    /**
     * Handle changes to the {@link RoomList.showPeopleSection} setting.
     * The Chats section is titled differently depending on whether the direct messages have their
     * own section, so its header view model is dropped to be rebuilt with the new title.
     */
    private readonly onShowPeopleSectionChange = (): void => {
        const chatsHeaderViewModel = this.roomSectionHeaderViewModels.get(CHATS_TAG);
        if (chatsHeaderViewModel) {
            chatsHeaderViewModel.dispose();
            this.roomSectionHeaderViewModels.delete(CHATS_TAG);
        }
        this.onShowSectionsChange();
    };

    /**
     * Add rooms from the RoomsResult to the roomsMap for quick lookup.
     * This does not clear the roomsMap.
     * This maintains a quick lookup for room objects.
     */
    private updateRoomsMap(roomsResult: RoomsResult): void {
        for (const room of roomsResult.sections.flatMap((section) => section.rooms)) {
            this.roomsMap.set(room.roomId, room);
        }
    }

    /**
     * Clear all child view models.
     * Called when the room list structure changes (space change, filter change, etc.)
     */
    private clearViewModels(): void {
        for (const viewModel of this.roomItemViewModels.values()) {
            viewModel.dispose();
        }
        this.roomItemViewModels.clear();
    }

    /**
     * Get the ordered list of room IDs.
     */
    public get roomIds(): string[] {
        const selected = this.props.roomViewStore.getRoomId();
        return this.withFolderContents(
            this.channelSections(this.withPreviewRoom(this.withUnjoinedChannels(this.roomsResult))),
            selected,
        )
            .flatMap((section) => section.rooms)
            .map((room) => room.roomId);
    }

    /**
     * Get a RoomListItemViewModel for a specific room, or the {@link PreviewRoomListItemViewModel} of the open room
     * when it isn't in the list.
     * Creates a RoomListItemViewModel if needed, which manages per-room subscriptions.
     * The view should call this only for visible rooms from the roomIds list.
     * @throws Error if room is not found in roomsMap (indicates a programming error)
     */
    public getRoomItemViewModel(
        roomId: string,
    ):
        | RoomListItemViewModel
        | PreviewRoomListItemViewModel
        | UnjoinedChannelItemViewModel
        | ServerFolderItemViewModel
        | undefined {
        if (this.previewItem?.roomId === roomId) return this.previewItem;
        const folder = this.folderItems.get(roomId);
        if (folder) return folder;
        const unjoined = this.getUnjoinedItem(roomId);
        if (unjoined) return unjoined;

        // Check if we have a view model for this room
        let viewModel = this.roomItemViewModels.get(roomId);

        if (!viewModel) {
            let room = this.roomsMap.get(roomId);
            if (!room) {
                // Maybe the roomsMap is out of date due to a recent roomsResult change that hasn't been applied yet (race condition)
                this.updateRoomsMap(this.roomsResult);
                room = this.roomsMap.get(roomId);
            }

            if (!room) {
                // Race condition: the room list has changed but the view hasn't re-rendered yet.
                // Return undefined so the view can skip rendering this item.
                return undefined;
            }

            // Create new view model
            viewModel = new RoomListItemViewModel({
                room,
                client: this.props.client,
                isServerChannel: isDesktopChannelList(this.roomsResult.spaceId),
            });

            this.roomItemViewModels.set(roomId, viewModel);
        }

        // Return the view model - the view will call useViewModel() on it
        return viewModel;
    }

    public getSectionHeaderViewModel(tag: string): RoomListSectionHeaderViewModel {
        if (this.roomSectionHeaderViewModels.has(tag)) return this.roomSectionHeaderViewModels.get(tag)!;

        const viewModel = new RoomListSectionHeaderViewModel({
            tag,
            title: getSectionTitle(tag),
            spaceId: this.roomsResult.spaceId,
            onToggleExpanded: () => this.updateRoomListData(),
        });
        this.roomSectionHeaderViewModels.set(tag, viewModel);
        return viewModel;
    }

    /**
     * Update which rooms are currently visible.
     * Called by the view when scroll position changes.
     * Disposes of view models for rooms no longer visible.
     *
     * Indices are in room-index space (section header entries excluded):
     * startIndex is inclusive, endIndex is exclusive.
     */
    public updateVisibleRooms(startIndex: number, endIndex: number): void {
        const allRoomIds = this.roomIds;
        const newVisibleIds = allRoomIds.slice(startIndex, endIndex);

        const newVisibleSet = new Set(newVisibleIds);

        // Dispose view models for rooms no longer visible
        for (const [roomId, viewModel] of this.roomItemViewModels.entries()) {
            if (!newVisibleSet.has(roomId)) {
                viewModel.dispose();
                this.roomItemViewModels.delete(roomId);
            }
        }

        // The rendered range changed, so re-evaluate whether unread activity is below the fold.
        this.updateUnreadActivityBelow();
    }

    /**
     * Update the last genuinely-visible item index (excluding the rendered overscan
     * buffer), reported by the view from the scroller geometry. This is what the
     * "unread activity" toast uses to decide what is below the fold, so that the toast
     * appears as soon as an unread room scrolls just out of view rather than only once
     * it leaves the overscan buffer.
     */
    public updateVisibleFold = (visibleEndIndex: number): void => {
        if (this.foldIndex === visibleEndIndex) return;
        this.foldIndex = visibleEndIndex;
        this.updateUnreadActivityBelow();
    };

    /**
     * Find the first room with an unread-message notification (a count badge — the green or
     * red decoration, not just the unread-activity dot) positioned below the visible area.
     *
     * "Below the fold" is determined from the last visible index reported by the
     * virtualized list (see {@link updateVisibleRooms}). For a grouped list the
     * virtualized list interleaves a section-header entry before each section's
     * rooms, so we walk the rooms in the same entry order the view renders and
     * compare against that index space.
     *
     * Collapsed sections render only their header (their rooms are removed from the
     * displayed sections), so their notifying rooms are not directly reachable. When a
     * collapsed section's header is itself below the fold and the section contains a
     * notifying room, we surface the header as the target so clicking the toast scrolls
     * it into view (revealing the header's aggregated notification badge).
     *
     * @returns The next notifying room below the fold, or undefined if there is none
     *          (or the view has not yet reported a visible range).
     */
    private firstUnreadRoomBelowFold(): { room: Room; index: number } | undefined {
        if (this.foldIndex < 0) return undefined;

        // Only surface rooms showing a notification badge (a count/symbol — the green or red
        // decoration), not rooms with just the unread-activity dot.
        const hasNotification = (room: Room): boolean =>
            RoomNotificationStateStore.instance.getRoomState(room).hasUnreadCount;

        if (this.snapshot.current.isFlatList) {
            // Flat list: virtualized indices map 1:1 to rooms.
            const rooms = this.sections.flatMap((section) => section.rooms);
            for (let i = this.foldIndex + 1; i < rooms.length; i++) {
                if (hasNotification(rooms[i])) return { room: rooms[i], index: i };
            }
            return undefined;
        }

        // Full (pre-collapse) rooms per section tag, so we can detect unreads hidden inside
        // collapsed sections whose displayed rooms have been emptied.
        const fullRoomsByTag = new Map(this.roomsResult.sections.map((section) => [section.tag, section.rooms]));

        // Grouped list: each section contributes a header entry followed by its rooms, so the
        // index we return is in the virtualized list's entry space (matching scrollIntoView).
        let entryIndex = -1;
        for (const section of this.sections) {
            entryIndex++; // section header entry

            const isExpanded = this.roomSectionHeaderViewModels.get(section.tag)?.isExpanded ?? true;
            if (!isExpanded) {
                // Collapsed: rooms aren't rendered, so the header is the only entry. If it is
                // below the fold and hides an unread room, target the header itself.
                if (entryIndex > this.foldIndex) {
                    const notifyingRoom = (fullRoomsByTag.get(section.tag) ?? []).find(hasNotification);
                    if (notifyingRoom) return { room: notifyingRoom, index: entryIndex };
                }
                continue;
            }

            for (const room of section.rooms) {
                entryIndex++; // this room's entry
                if (entryIndex > this.foldIndex && hasNotification(room)) return { room, index: entryIndex };
            }
        }
        return undefined;
    }

    /**
     * Recompute whether there is unread activity below the visible area, reconciling the
     * displayed toast if it changed.
     */
    private updateUnreadActivityBelow = (): void => {
        const hasUnreadActivityBelow = this.firstUnreadRoomBelowFold() !== undefined;
        if (this.hasUnreadActivityBelow === hasUnreadActivityBelow) return;
        this.hasUnreadActivityBelow = hasUnreadActivityBelow;
        this.recomputeToast();
    };

    /**
     * Register (or clear) the view's imperative scroll handler. Called by the view on mount
     * since it owns the virtualized list's scroll handle.
     */
    public setScrollToIndex = (scrollToIndex: ((index: number) => void) | undefined): void => {
        this.scrollToIndex = scrollToIndex;
        // A room asked for before the view was ready could not be scrolled to at the time.
        if (scrollToIndex) void this.retryScrollRoomIntoView();
    };

    /**
     * Scroll the next unread room below the visible area of the list into view (without opening
     * it). Invoked when the user clicks the "unread activity" toast.
     */
    public scrollToUnreadActivity = (): void => {
        const target = this.firstUnreadRoomBelowFold();
        if (target) this.scrollToIndex?.(target.index);
    };

    /**
     * Scroll a room into view, expanding its section first if it is collapsed so the tile can
     * actually be shown.
     *
     * @returns whether the room was found and scrolled to.
     */
    private async scrollRoomIntoView(roomId: string): Promise<boolean> {
        // Look in the full (pre-collapse) sections so we can find rooms hidden in collapsed sections.
        const section = this.channelSections(this.roomsResult).find((s) =>
            s.rooms.some((room) => room.roomId === roomId),
        );
        // Room not found
        if (!section) return false;

        if (!this.snapshot.current.isFlatList) {
            // Expand and rebuild the section
            const headerViewModel = this.getSectionHeaderViewModel(section.tag);
            if (!headerViewModel.isExpanded) {
                headerViewModel.isExpanded = true;
                await this.updateRoomListData();
            }
        }

        // Scroll to the room
        const index = this.getRoomEntryIndex(roomId);
        if (index === undefined || !this.scrollToIndex) return false;
        this.scrollToIndex(index);
        return true;
    }

    /** Ask for a room to be scrolled into view. A newer request replaces any earlier one. */
    private async requestScrollRoomIntoView(roomId: string): Promise<void> {
        this.roomIdToScroll = roomId;
        await this.scrollToRequestedRoom();
    }

    /**
     * Try {@link roomIdToScroll} again now that the list has settled or the view has become ready,
     * so a room that only appears once its space has finished switching is still scrolled to.
     */
    private async retryScrollRoomIntoView(): Promise<void> {
        if (this.roomIdToScroll === this.props.roomViewStore.getRoomId()) {
            await this.scrollToRequestedRoom();
        } else {
            this.roomIdToScroll = undefined;
        }
    }

    /** Carry out {@link roomIdToScroll}, clearing it once the room has been scrolled to. */
    private async scrollToRequestedRoom(): Promise<void> {
        const roomId = this.roomIdToScroll;
        if (roomId === undefined || this.isResolvingRoomIdToScroll) return;

        this.isResolvingRoomIdToScroll = true;
        try {
            const scrolled = await this.scrollRoomIntoView(roomId);
            // A newer request may have replaced ours while we were waiting; leave that one alone.
            if (scrolled && this.roomIdToScroll === roomId) this.roomIdToScroll = undefined;
        } finally {
            this.isResolvingRoomIdToScroll = false;
        }
    }

    /**
     * Compute a room's index in the list's entry space, or undefined if it is not in the displayed
     * sections (e.g. collapsed or filtered out). Flat list: the room index; grouped list: includes
     * one slot per section header (matching {@link firstUnreadRoomBelowFold}).
     */
    private getRoomEntryIndex(roomId: string): number | undefined {
        // A grouped list renders a header entry before each section's rooms; a flat list does not.
        const hasSectionHeaders = !this.snapshot.current.isFlatList;

        let entryIndex = 0;
        for (const section of this.sections) {
            if (hasSectionHeaders) entryIndex++; // section header entry
            const indexInSection = section.rooms.findIndex((room) => room.roomId === roomId);
            if (indexInSection !== -1) return entryIndex + indexInSection;
            entryIndex += section.rooms.length;
        }
        return undefined;
    }

    private onDispatch = async (payload: any): Promise<void> => {
        if (payload.action === Action.ActiveRoomChanged) {
            // When the active room changes, update the room list data to reflect the new selected room
            // Pass isRoomChange=true so sticky logic doesn't prevent the index from updating
            await this.updateRoomListData(true);
            // Show the room wherever it was opened from: the global search, a permalink, a
            // notification. A tile that is already fully visible is left alone by the list.
            if (payload.newRoomId) await this.requestScrollRoomIntoView(payload.newRoomId);
        } else if (payload.action === Action.ViewRoomDelta) {
            // Handle keyboard navigation shortcuts (Alt+ArrowUp/Down)
            // This was previously handled by useRoomListNavigation hook
            this.handleViewRoomDelta(payload as ViewRoomDeltaPayload);
        } else if (payload.action === Action.ViewRoom && payload.show_room_tile && payload.room_id) {
            await this.requestScrollRoomIntoView(payload.room_id);
        } else if (payload.action === Action.RoomListCollapseAllSections) {
            this.onCollapseAllSections(false);
        } else if (payload.action === Action.RoomListExpandAllSections) {
            this.onCollapseAllSections(true);
        }
    };

    /**
     * Handles the collapse or expansion of all sections in the room list.
     * @param expand - Whether to expand or collapse all sections
     */
    private onCollapseAllSections(expand: boolean): void {
        for (const sectionHeaderVM of this.roomSectionHeaderViewModels.values()) {
            sectionHeaderVM.isExpanded = expand;
        }
        void this.updateRoomListData();
    }

    /**
     * Handle keyboard navigation shortcuts (Alt+ArrowUp/Down) to move between rooms.
     * Supports both regular navigation and unread-only navigation.
     * Migrated from useRoomListNavigation hook.
     */
    private handleViewRoomDelta(payload: ViewRoomDeltaPayload): void {
        const currentRoomId = this.props.roomViewStore.getRoomId();

        const { delta, unread } = payload;
        const rooms = this.sections.flatMap((section) => section.rooms);

        const filteredRooms = unread
            ? // Filter the rooms to only include unread ones and the active room
              rooms.filter((room) => {
                  const state = RoomNotificationStateStore.instance.getRoomState(room);
                  return room.roomId === currentRoomId || state.isUnread;
              })
            : rooms;

        // Get the next/previous new room according to the delta
        // Use slice to loop on the list
        // If delta is -1 at the start of the list, it will go to the end
        // If delta is 1 at the end of the list, it will go to the start
        let start: number;
        if (currentRoomId) {
            const currentIndex = filteredRooms.findIndex((room) => room.roomId === currentRoomId);
            if (currentIndex === -1) return;
            start = (currentIndex + delta) % filteredRooms.length;
        } else {
            // No room is open, which is the case right after the app loads. There is nothing to
            // move relative to, so start from whichever end of the list the delta points at.
            start = delta > 0 ? 0 : -1;
        }

        const [newRoom] = filteredRooms.slice(start);
        if (!newRoom) return;

        dispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: newRoom.roomId,
            show_room_tile: true, // to make sure the room gets scrolled into view
            metricsTrigger: "WebKeyboardShortcut",
            metricsViaKeyboard: true,
        });
    }

    /**
     * Handle room list updates from RoomListStoreV3.
     *
     * This event fires when:
     * - Room order changes (new messages, manual reordering)
     * - Active space changes
     * - Filters are applied
     * - Rooms are added/removed
     *
     * Space changes are detected by comparing old vs new spaceId.
     * This matches the old hook pattern where space changes were handled
     * indirectly through room list updates.
     */
    private onListsUpdate = (): void => {
        const filterKeys = this.activeFilter !== undefined ? [this.activeFilter] : undefined;
        const oldSpaceId = this.roomsResult.spaceId;

        // Refresh room data from store
        this.roomsResult = RoomListStoreV3.instance.getSortedRoomsInActiveSpace(filterKeys);
        const newSpaceId = this.roomsResult.spaceId;

        // Detect space change
        if (oldSpaceId !== newSpaceId) {
            // Clear view models when the space changes
            // We only want to do this on space changes, not on regular list updates, to preserve view models when possible
            // The view models are disposed when scrolling out of view (handled by updateVisibleRooms)
            this.clearViewModels();
            // Clear roomsMap to prevent stale room data - it will be repopulated with the new roomsResult
            this.roomsMap.clear();

            this.updateRoomsMap(this.roomsResult);

            // Restore the expanded/collapsed state for the new space
            for (const viewModel of this.roomSectionHeaderViewModels.values()) {
                viewModel.setSpace(newSpaceId);
            }

            // Space changed - get the last selected room for the new space to prevent flicker
            const lastSelectedRoom = this.props.spaceStore.getLastSelectedRoomIdForSpace(newSpaceId);

            void this.updateRoomListData(true, lastSelectedRoom);
            return;
        }

        this.updateRoomsMap(this.roomsResult);

        // Normal room list update (not a space change)
        void this.updateRoomListData();
    };

    private onListsLoaded = (): void => {
        // Room lists have finished loading
        this.snapshot.merge({
            isLoadingRooms: false,
        });
    };

    /**
     * Calculate the active room index based on the currently viewed room.
     * Returns undefined if no room is selected or if the selected room is not in the current list.
     *
     * @param roomId - The room ID to find the index for (can be null/undefined)
     */
    private getActiveRoomIndex(roomId: string | null | undefined): number | undefined {
        if (!roomId) {
            return undefined;
        }

        const index = this.sections.flatMap((section) => section.rooms).findIndex((room) => room.roomId === roomId);
        return index >= 0 ? index : undefined;
    }

    /**
     * Find the position of a room within the sections list.
     * Returns undefined if the room is not found.
     */
    private findRoomPosition(sections: Section[], roomId: string): StickyRoomPosition | undefined {
        for (const section of sections) {
            const idx = section.rooms.findIndex((room) => room.roomId === roomId);
            if (idx !== -1) return { sectionTag: section.tag, indexInSection: idx };
        }
        return undefined;
    }

    /**
     * Apply sticky room logic to keep the active room at the same position within its section.
     * When the room list updates, this prevents the selected room from jumping around in the UI.
     *
     * @param isRoomChange - Whether this update is due to a room change (not a list update)
     * @param roomId - The room ID to apply sticky logic for (can be null/undefined)
     * @returns The modified sections array with sticky positioning applied
     */
    private applyStickyRoom(isRoomChange: boolean, roomId: string | null | undefined): Section[] {
        const sections = this.roomsResult.sections;

        // When opening another room, the index should obviously change
        if (!roomId || isRoomChange) return sections;

        // If there was no previously tracked position, nothing to stick to
        const oldPosition = this.lastActiveRoomPosition;
        if (!oldPosition) return sections;

        const newPosition = this.findRoomPosition(sections, roomId);

        // If the room is no longer in the list, nothing to do
        if (!newPosition) return sections;

        // If the room moved to a different section, this is an intentional structural
        // change (e.g. favourited/unfavourited), so don't apply sticky logic
        if (newPosition.sectionTag !== oldPosition.sectionTag) return sections;

        // If the index within the section hasn't changed, nothing to do
        if (newPosition.indexInSection === oldPosition.indexInSection) return sections;

        // Find the target section and apply the sticky swap within it
        return sections.map((section) => {
            // Different section - no change
            if (section.tag !== oldPosition.sectionTag) return section;

            const sectionRooms = section.rooms;

            // If the old index falls out of the bounds of the section
            // (usually because rooms were removed), we can no longer place
            // the active room in the same old position
            if (oldPosition.indexInSection > sectionRooms.length - 1) {
                return section;
            }

            // Making the active room sticky is as simple as removing it from
            // its new index and placing it in the old index within the section
            const newRooms = [...sectionRooms];
            const [stickyRoom] = newRooms.splice(newPosition.indexInSection, 1);
            newRooms.splice(oldPosition.indexInSection, 0, stickyRoom);

            return { ...section, rooms: newRooms };
        });
    }

    private async updateRoomListData(
        isRoomChange: boolean = false,
        roomIdOverride: string | null = null,
        scrollToSectionTag: string | undefined = undefined,
    ): Promise<void> {
        // Store is still loading rooms - don't update the list yet, we'll get another update when loading finishes
        if (RoomListStoreV3.instance.isLoadingRooms) return;

        // Determine the room ID to use for calculations
        // Use override if provided (e.g., during space changes), otherwise fall back to RoomViewStore
        const roomId = roomIdOverride ?? this.props.roomViewStore.getRoomId();

        // Apply sticky room logic to keep selected room at same position within its section
        const stickySections = this.applyStickyRoom(isRoomChange, roomId);

        // Update roomsResult with the sticky-adjusted sections
        this.roomsResult = {
            ...this.roomsResult,
            sections: stickySections,
        };

        // Rebuild roomsMap with the reordered rooms
        this.updateRoomsMap(this.roomsResult);

        this.updateUnjoinedChannels();
        this.updatePreviewItem();

        // Track the current active room position for future sticky calculations
        this.lastActiveRoomPosition = roomId ? this.findRoomPosition(this.roomsResult.sections, roomId) : undefined;

        // Update section header view models with current rooms for unread state tracking
        const space = this.channelListSpace;
        // Viewing the server as some roles, only what those roles may do is offered, as on Discord.
        const viewedAs = space && viewedAsPermissions(this.props.client, space);
        const canEdit =
            !!space && SpaceLayoutStore.instance.canEditLayout(space) && (viewedAs?.has("manage_channels") ?? true);
        const categories = getDesktopCategories(this.roomsResult);
        const members = getDesktopCategoryMembers(this.roomsResult);
        for (const section of this.channelSections(this.roomsResult)) {
            const header = this.getSectionHeaderViewModel(section.tag);
            header.setRooms(section.rooms);
            const category = categories.get(section.tag);
            if (category) {
                header.setCategory({
                    title: categoryTitle(category),
                    canEdit,
                    members: members.get(section.tag) ?? [],
                });
            }
        }

        // Build the complete state atomically to ensure consistency
        const roomsResult = this.withPreviewRoom(this.withUnjoinedChannels(this.roomsResult));
        const { sections, isFlatList } = computeSections(
            roomsResult,
            this.channelSections(roomsResult),
            (tag) => this.roomSectionHeaderViewModels.get(tag)?.isExpanded ?? true,
            (room) => this.keepInCollapsedCategory(room, roomId),
            emptyCategoryFilter(this.roomsResult, canEdit),
        );
        this.sections = this.withFolderContents(sections, roomId);

        // Calculate the active room index from the computed sections (which exclude collapsed sections' rooms)
        const activeRoomIndex = this.getActiveRoomIndex(roomId);

        // Update filter keys - only update if they have actually changed to prevent unnecessary re-renders of the room list
        const previousFilterKeys = this.snapshot.current.roomListState.filterKeys;
        const newFilterKeys = this.roomsResult.filterKeys?.map((k) => String(k));
        const viewSections = toRoomListSection(this.sections, canEdit, this.nestedRoomIds);

        const resolvedScrollToSectionTag =
            scrollToSectionTag && viewSections.some((s) => s.id === scrollToSectionTag)
                ? scrollToSectionTag
                : undefined;

        const roomListState: RoomListViewState = {
            activeRoomIndex,
            spaceId: this.roomsResult.spaceId,
            filterKeys: keepIfSame(previousFilterKeys, newFilterKeys),
            scrollToSectionTag: resolvedScrollToSectionTag,
        };

        const activeFilterId = this.activeFilter !== undefined ? filterKeyToIdMap.get(this.activeFilter) : undefined;
        const isRoomListEmpty = isEmptyList(roomsResult, this.sections);
        const isLoadingRooms =
            RoomListStoreV3.instance.isLoadingRooms ||
            isLookingUpChannels(this.props.client, roomsResult.spaceId, isRoomListEmpty);
        const previousSections = this.snapshot.current.sections;

        // Single atomic snapshot update
        this.snapshot.merge({
            isLoadingRooms,
            isRoomListEmpty,
            isSpaceInvite: isSpaceInvite(this.props.client, roomsResult.spaceId),
            activeFilterId,
            roomListState: keepIfSame(this.snapshot.current.roomListState, roomListState),
            sections: keepIfSame(previousSections, viewSections),
            isFlatList,
            hidePrimaryFilters: SettingsStore.getValue("feature_desktop_shell"),
            isSpaceChannelList: isDesktopChannelList(roomsResult.spaceId),
            canCreateRoom: hasCreateRoomRights(this.props.client, this.props.spaceStore.activeSpaceRoom),
            channelListMenu: keepIfSame(
                this.snapshot.current.channelListMenu,
                space
                    ? {
                          hideMutedChannels: SpaceLayoutStore.instance.isHidingMutedChannels(space),
                          canCreateChannel: hasCreateRoomRights(this.props.client, space),
                          canCreateCategory: canEdit,
                          canInvite: shouldShowSpaceInvite(space) && (viewedAs?.has("create_invite") ?? true),
                      }
                    : undefined,
            ),
        });

        this.notifyCollapseState(isFlatList);

        // Room list / sections changed: re-evaluate the unread-activity toast.
        this.updateUnreadActivityBelow();

        // Ensure the room list updates its filters based on the new rooms data
        RoomListStoreV3.instance.updateRoomSkipList();

        // The list has settled, so a scroll waiting on a space switch can now happen.
        void this.retryScrollRoomIntoView();
    }

    /**
     * Notify the dispatcher about the current collapse state of the room list sections.
     * @param isFlatList - Whether the room list is currently displayed as a flat list
     */
    private notifyCollapseState(isFlatList: boolean): void {
        // Hide collapse/expand all button if it's a flat list
        if (isFlatList) {
            dispatcher.dispatch<RoomListSectionsCollapseStateChangedPayload>({
                action: Action.RoomListSectionsCollapseStateChanged,
                collapseSections: undefined,
            });
            return;
        }

        // Determine if all sections are currently collapsed
        const allCollapsed = this.snapshot.current.sections.every(
            ({ id }) => !(this.roomSectionHeaderViewModels.get(id)?.isExpanded ?? true),
        );
        dispatcher.dispatch<RoomListSectionsCollapseStateChangedPayload>({
            action: Action.RoomListSectionsCollapseStateChanged,
            collapseSections: allCollapsed ? "collapse" : "expand",
        });
    }

    public createChatRoom = (): void => {
        dispatcher.fire(Action.CreateChat);
    };

    public createRoom = (): void => {
        const activeSpace = this.props.spaceStore.activeSpaceRoom;
        if (activeSpace) {
            dispatcher.dispatch({
                action: Action.CreateRoom,
                parent_space: activeSpace,
            });
        } else {
            dispatcher.dispatch({
                action: Action.CreateRoom,
            });
        }
    };

    public onSectionCreated = (tag: string): void => {
        // Refresh roomsResult so the new section lands in the same snapshot as the scroll-to.
        const filterKeys = this.activeFilter !== undefined ? [this.activeFilter] : undefined;
        this.roomsResult = RoomListStoreV3.instance.getSortedRoomsInActiveSpace(filterKeys);
        this.updateRoomsMap(this.roomsResult);
        void this.updateRoomListData(false, null, tag);
        this.showToast("section_created");
    };

    public onRoomTagged = (): void => {
        const areSectionsEnabled = SettingsStore.getValue("RoomList.showSections");
        // Only show the "chat moved" toast if sections are enabled
        if (!areSectionsEnabled) return;

        this.showToast("chat_moved");
    };

    public closeToast: () => void = () => {
        clearTimeout(this.toastRef);
        this.eventToast = undefined;
        this.recomputeToast();
    };

    private showToast(toast: ToastType): void {
        clearTimeout(this.toastRef);
        this.eventToast = toast;
        this.recomputeToast();
        // Automatically close the toast after 15 seconds
        this.toastRef = setTimeout(() => {
            this.closeToast();
        }, 15 * 1000);
    }

    /**
     * Reconcile the single toast shown by the view from the two independent sources: the
     * transient event toast (which takes precedence and auto-dismisses) and the derived
     * unread-activity state. The snapshot is only updated when the effective toast changes,
     * to avoid unnecessary re-renders.
     */
    private recomputeToast(): void {
        const toast = this.eventToast ?? (this.hasUnreadActivityBelow ? "unread_activity" : undefined);
        if (this.snapshot.current.toast !== toast) {
            this.snapshot.merge({ toast });
        }
    }

    public toggleHideMutedChannels = (): void => {
        const space = this.channelListSpace;
        if (!space) return;
        const store = SpaceLayoutStore.instance;
        store.setHidingMutedChannels(space, !store.isHidingMutedChannels(space)).catch(reportLayoutError);
    };

    public createChannel = (): void => {
        const space = this.channelListSpace;
        if (space) void showCreateNewRoom(space);
    };

    public createCategory = (): void => {
        const space = this.channelListSpace;
        if (space) showCreateCategory(space);
    };

    public inviteToServer = (): void => {
        const space = this.channelListSpace;
        if (space) showSpaceInvite(space);
    };

    public changeSectionOrder = async (sourceTag: string, targetTag: string): Promise<void> => {
        const source = categoryIdOfTag(sourceTag);
        const target = categoryIdOfTag(targetTag);
        const space = this.channelListSpace;
        if (source !== undefined || target !== undefined) {
            if (!space || source === undefined || target === undefined) return;
            // As with sections: a category dragged up goes before the one it is dropped on, one dragged down after.
            const order = getCategories(SpaceLayoutStore.instance.reader(space)).map((category) => category.id);
            const side = order.indexOf(source) > order.indexOf(target) ? "before" : "after";
            await moveCategory(space, source, { anchor: target, side }).catch(reportLayoutError);
            return;
        }
        await RoomListStoreV3.instance.reorderSection(sourceTag, targetTag);
        // Scroll to the section after it moved
        const filterKeys = this.activeFilter !== undefined ? [this.activeFilter] : undefined;
        this.roomsResult = RoomListStoreV3.instance.getSortedRoomsInActiveSpace(filterKeys);
        this.updateRoomsMap(this.roomsResult);
        void this.updateRoomListData(false, null, sourceTag);
    };

    public onSectionOrRoomDragStart = (isSectionDrag = true): void => {
        // A channel is dropped beside other channels in a server, so they stay in view while it is dragged.
        if (!isSectionDrag && isDesktopChannelList(this.roomsResult.spaceId)) return;
        this.savedExpansionStates.clear();
        for (const [tag, sectionVM] of this.roomSectionHeaderViewModels) {
            this.savedExpansionStates.set(tag, sectionVM.isExpanded);
            sectionVM.isExpanded = false;
        }
        void this.updateRoomListData();
    };

    public onSectionOrRoomDragEnd = (): void => {
        for (const [tag, expanded] of this.savedExpansionStates) {
            const sectionVM = this.roomSectionHeaderViewModels.get(tag);
            if (sectionVM) sectionVM.isExpanded = expanded;
        }
        this.savedExpansionStates.clear();
        void this.updateRoomListData();
    };

    public moveRoomBeside = (roomId: string, targetRoomId: string, side: "before" | "after"): void => {
        const space = this.channelListSpace;
        const section = this.sections.find((s) => s.rooms.some((room) => room.roomId === targetRoomId));
        if (!space || !section || !isDesktopChannelSection(section.tag) || roomId === targetRoomId) return;
        // The channels outside any category have no category id.
        const categoryId = categoryIdOfTag(section.tag) ?? null;
        moveChannel(space, roomId, categoryId, { anchor: targetRoomId, side }).catch(reportLayoutError);
    };

    /** Moves a person dropped on another voice channel of the listed server there. */
    public moveCallParticipant = (fromRoomId: string, userId: string, toRoomId: string): void => {
        if (!this.channelListSpace) return;
        void moveVoiceMember(this.props.client, fromRoomId, userId, toRoomId);
    };

    public changeRoomSection = (roomId: string, tag: string): void => {
        const room = this.props.client.getRoom(roomId);
        if (!room) return;

        // Dropping a channel on a server category moves it there, at the end, for everyone in the server.
        if (isDesktopChannelSection(tag)) {
            const categoryId = categoryIdOfTag(tag);
            const space = this.channelListSpace;
            if (space && categoryId !== undefined) moveChannel(space, roomId, categoryId).catch(reportLayoutError);
            return;
        }

        const currentTag = getSectionTagForRoom(room);
        // Room is already in the section
        if (currentTag === tag) return;

        tagRoom(room, tag, true);
    };
}

/**
 * Compute the sections to display in the room list based on the rooms result and section expansion state.
 * @param roomsResult - The current rooms result containing sections and rooms
 * @param isSectionExpanded - A function that takes a section tag and returns whether that section is currently expanded
 * @returns An object containing the computed sections (with rooms removed for collapsed sections) and a boolean indicating if this is a flat list (only one section with all rooms)
 */
function computeSections(
    roomsResult: RoomsResult,
    channelSections: Section[],
    isSectionExpanded: (tag: string) => boolean,
    keepWhenCollapsed: (room: Room) => boolean,
    showEmptyCategory: (tag: string) => boolean,
): { sections: Section[]; isFlatList: boolean } {
    const customSections = getCustomSectionData();

    const filtered = channelSections
        // Only include sections that have rooms, custom sections that were created in the current space, and
        // a server's empty categories for the people who can fill them.
        .filter(
            (section) =>
                section.rooms.length > 0 ||
                (isCustomSectionTag(section.tag) && customSections[section.tag]?.spaceId === roomsResult.spaceId) ||
                showEmptyCategory(section.tag),
        );
    const singleDesktopDMSection =
        SettingsStore.getValue("feature_desktop_shell") &&
        !roomsResult.spaceId.startsWith("!") &&
        filtered.length === 1 &&
        filtered[0].tag === DefaultTagID.DM;
    const isFlatList =
        filtered.length === 0 || (filtered.length === 1 && filtered[0].tag === CHATS_TAG) || singleDesktopDMSection;

    const sections = filtered.map((section) => {
        // A flat list has no section header to toggle, and nor do a server's channels outside any category, so
        // their rooms always show.
        if (isFlatList || section.tag === DESKTOP_UNCATEGORIZED || isSectionExpanded(section.tag)) return section;
        // A collapsed server category still shows what needs attention, as in Discord. Other sections show nothing.
        return {
            ...section,
            rooms: isDesktopChannelSection(section.tag) ? section.rooms.filter(keepWhenCollapsed) : [],
        };
    });

    return { sections, isFlatList };
}

/** The section the channels of a server the user is not in come in, before the server's layout places them. */
const UNJOINED_CHANNELS_TAG = "desktop.unjoined";

/** A channel the user is not in, listed in the open server or inside one of its folders. */
interface UnjoinedChannel {
    channel: ServerChannel;
    /** The empty room standing in for it, placed by the server's layout. */
    room: Room;
    /** Whether it shows inside a folder rather than in the open server's own list. */
    inFolder: boolean;
    /** The folder's server, to join first when the user is not in it either. */
    serverToJoin?: { roomId: string; via: string[] };
}

/**
 * Convert from the internal Section type used in the view model to the RoomListSection type used in the snapshot.
 */
function toRoomListSection(
    sections: Section[],
    canEditLayout: boolean,
    nestedRoomIds?: Map<string, string[]>,
): RoomListSection[] {
    return sections.map(({ tag, rooms }) => {
        const nested = nestedRoomIds?.get(tag);
        return {
            id: tag,
            roomIds: rooms.map((room) => room.roomId),
            // The people who may edit a server's layout reorder its channels by dropping one beside another.
            ...(canEditLayout && isDesktopChannelSection(tag) ? { canReorder: true } : {}),
            ...(nested ? { nestedRoomIds: nested } : {}),
        };
    });
}

/**
 * Whether a channel stays in view when its category is collapsed: the open one, the voice channel the person is in,
 * and one with unread messages the person did not mute, or a mention even if they did.
 */
function keepInCollapsedCategory(room: Room, selectedRoomId: string | null | undefined): boolean {
    if (room.roomId === selectedRoomId || isConnectedTo(room)) return true;
    const state = RoomNotificationStateStore.instance.getRoomState(room);
    return state.isMention || (state.hasAnyNotificationOrActivity && !isRoomMuted(room));
}

/** Whether the person may change the layout of the server with this id. */
function canEditLayout(client: MatrixClient, spaceId: string): boolean {
    if (!isDesktopChannelList(spaceId)) return false;
    const space = client.getRoom(spaceId);
    return !!space && SpaceLayoutStore.instance.canEditLayout(space);
}

/**
 * Which empty categories of a server to show: the ones someone made or changed, to the people who can fill them. An
 * untouched built-in category stays out of the way, so a new server shows its empty state instead.
 */
function emptyCategoryFilter(roomsResult: RoomsResult, canEditLayout: boolean): (tag: string) => boolean {
    if (!canEditLayout) return () => false;
    const categories = getDesktopCategories(roomsResult);
    return (tag) => !!categories.get(tag)?.defined;
}

/** Whether the list has nothing to show: no rooms, and no empty category waiting for some. */
/**
 * Whether a server's channel list is empty only because the channels the user is not in are still being looked up.
 * It then shows as loading, rather than as a server without channels.
 */
function isLookingUpChannels(client: MatrixClient, spaceId: string, isEmpty: boolean): boolean {
    if (!isEmpty || !isDesktopChannelList(spaceId)) return false;
    if (client.getRoom(spaceId)?.getMyMembership() !== KnownMembership.Join) return false;
    return !UnjoinedChannelsStore.instance.hasLookedUp(spaceId);
}

/** Whether the open server is one the user is invited to: its channels are only known once they accept. */
function isSpaceInvite(client: MatrixClient, spaceId: string): boolean {
    return isDesktopChannelList(spaceId) && client.getRoom(spaceId)?.getMyMembership() === KnownMembership.Invite;
}

function isEmptyList(roomsResult: RoomsResult, sections: Section[]): boolean {
    return (
        roomsResult.sections.every((section) => section.rooms.length === 0) &&
        !sections.some((section) => categoryIdOfTag(section.tag) !== undefined)
    );
}
