/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX, type ReactNode } from "react";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { RoomListPrimaryFilters, type FilterId } from "../RoomListPrimaryFilters";
import { RoomListLoadingSkeleton } from "./RoomListLoadingSkeleton";
import { RoomListEmptyStateView } from "./RoomListEmptyStateView";
import { VirtualizedRoomListView, type RoomListViewState } from "../VirtualizedRoomListView";
import { type Room, type RoomListItemViewModel } from "../VirtualizedRoomListView/RoomListItemWrapper/RoomListItemView";
import { type RoomListSectionHeaderViewModel } from "../VirtualizedRoomListView/RoomListSectionHeaderView";
import { type ToastType, RoomListToast } from "./RoomListToast";
import {
    ChannelListContextMenu,
    type ChannelListMenuActions,
    type ChannelListMenuSnapshot,
} from "./ChannelListContextMenu";
import styles from "./RoomListView.module.css";
import { Flex } from "../../core/utils/Flex";
import { AutoHideScrollbar } from "../../core/utils/Scrollbar";

export type RoomListSection = {
    /** Unique identifier for the section */
    id: string;
    /** Array of room IDs that belong to this section */
    roomIds: string[];
    /** Whether the person may reorder this section's rooms by dropping one beside another, as in a server category */
    canReorder?: boolean;
    /**
     * The rooms listed inside an open folder of this section, drawn indented beneath it. They belong to the folder's
     * own server, so they are never dragged or dropped beside here.
     */
    nestedRoomIds?: string[];
};

/**
 * Snapshot for the room list view
 */
export type RoomListViewSnapshot = {
    /** Whether the rooms are currently loading */
    isLoadingRooms: boolean;
    /** Whether the room list is empty */
    isRoomListEmpty: boolean;
    /** Array of filter IDs */
    filterIds: FilterId[];
    /** Space channel navigation uses categories rather than primary filter chips. */
    hidePrimaryFilters?: boolean;
    /** Whether this lists channels in a desktop server, with server-specific empty actions. */
    isSpaceChannelList?: boolean;
    /** Whether the open server is one the user is invited to, whose channels show once they accept. */
    isSpaceInvite?: boolean;
    /** The menu right-clicking the empty part of a server's channel list opens; absent outside a server. */
    channelListMenu?: ChannelListMenuSnapshot;
    /** Currently active filter ID (if any) */
    activeFilterId?: FilterId;
    /** Room list state */
    roomListState: RoomListViewState;
    /** Array of sections in the room list */
    sections: RoomListSection[];
    /** Optional description for the empty state */
    emptyStateDescription?: string;
    /** Optional action element for the empty state */
    emptyStateAction?: ReactNode;
    /** Whether the user can create rooms */
    canCreateRoom?: boolean;
    /** Whether the room list is displayed as a flat list */
    isFlatList: boolean;
    /**
     * The single toast to display (if any). The view model owns which toast wins when more
     * than one applies (e.g. a transient "chat_moved" event toast takes precedence over the
     * persistent "unread_activity" toast), so the view just renders whatever it is given.
     */
    toast?: ToastType;
};

/**
 * Actions interface for room list operations
 */
export interface RoomListViewActions {
    /** Called when a filter is toggled */
    onToggleFilter: (filterId: FilterId) => void;
    /** Called to create a new chat room */
    createChatRoom: () => void;
    /** Called to create a new room */
    createRoom: () => void;
    /**
     * Get view model for a specific room (virtualization API)
     * Allow undefined to be returned if we don't have a view model for the room. In this case the room will not be rendered.
     */
    getRoomItemViewModel: (roomId: string) => RoomListItemViewModel | undefined;
    /**
     * Called when the rendered range changes (virtualization API). Indices are in room-index
     * space (section header entries excluded): startIndex is inclusive, endIndex exclusive.
     */
    updateVisibleRooms: (startIndex: number, endIndex: number) => void;
    /**
     * Called when the last genuinely-visible item index changes (excluding the rendered
     * overscan buffer), used to decide whether unread activity is below the fold.
     */
    updateVisibleFold: (visibleEndIndex: number) => void;
    /** Get view model for a specific section header (virtualization API) */
    getSectionHeaderViewModel: (sectionId: string) => RoomListSectionHeaderViewModel;
    /** Called to close the toast message */
    closeToast: () => void;
    /** Called to scroll the next unread room below the visible area of the list into view */
    scrollToUnreadActivity: () => void;
    /**
     * Registers (or, with `undefined`, clears) the imperative scroll handler the view model
     * uses to scroll a virtualized item index into view. The view owns the scroll handle, so
     * it provides this on mount; the view model calls it in response to user actions such as
     * clicking the "unread activity" toast.
     */
    setScrollToIndex: (scrollToIndex: ((index: number) => void) | undefined) => void;
    /** Called to change the section of a room */
    changeRoomSection: (roomId: string, tag: string) => void;
    /** Called to change the order of sections */
    changeSectionOrder: (sourceTag: string, targetTag: string) => void;
    /** Called to move a room before or after another room, into that room's section. */
    moveRoomBeside?: (roomId: string, targetRoomId: string, side: "before" | "after") => void;
    /**
     * Called when a person in one voice channel's call is dropped on another voice channel, to move them there.
     * People can only be dragged when the voice channel says the user may move them.
     */
    moveCallParticipant?: (fromRoomId: string, userId: string, toRoomId: string) => void;
    /**
     * Called when a drag starts. Dragging a section collapses every section; so does dragging a room, except where
     * rooms can be dropped beside each other, which needs them in view.
     */
    onSectionOrRoomDragStart: (isSectionDrag?: boolean) => void;
    /** Called when a section drag ends (drop or cancel) — restores expansion states */
    onSectionOrRoomDragEnd: () => void;
    /** Hide or show the muted channels of the server whose channels are listed. */
    toggleHideMutedChannels?: ChannelListMenuActions["toggleHideMutedChannels"];
    /** Create a text channel in the server. */
    createChannel?: ChannelListMenuActions["createChannel"];
    /** Create a category in the server. */
    createCategory?: ChannelListMenuActions["createCategory"];
    /** Invite people to the server. */
    inviteToServer?: ChannelListMenuActions["inviteToServer"];
}

/**
 * The view model type for the room list view
 */
export type RoomListViewModel = ViewModel<RoomListViewSnapshot, RoomListViewActions>;

/**
 * Props for RoomListView component
 */
export interface RoomListViewProps {
    /** The view model containing all data and callbacks */
    vm: RoomListViewModel;
    /** Render function for room avatar */
    renderAvatar: (room: Room) => ReactNode;
    /** Optional callback for keyboard events on the room list */
    onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

/**
 * Room list view component that manages filters, loading states, empty states, and the room list.
 */
export const RoomListView: React.FC<RoomListViewProps> = ({ vm, renderAvatar, onKeyDown }): JSX.Element => {
    const snapshot = useViewModel(vm);
    let listBody: ReactNode;

    if (snapshot.isLoadingRooms) {
        listBody = <RoomListLoadingSkeleton />;
    } else if (snapshot.isRoomListEmpty) {
        listBody = <RoomListEmptyStateView vm={vm} />;
    } else {
        listBody = <VirtualizedRoomListView vm={vm} renderAvatar={renderAvatar} onKeyDown={onKeyDown} />;
    }

    const list = (
        <Flex direction="column" className={styles.list}>
            <AutoHideScrollbar className={styles.scrollbar}>
                {listBody}
                {snapshot.toast && (
                    <RoomListToast type={snapshot.toast} onClose={vm.closeToast} onClick={vm.scrollToUnreadActivity} />
                )}
            </AutoHideScrollbar>
        </Flex>
    );

    return (
        <>
            {!snapshot.hidePrimaryFilters && (
                <div>
                    <RoomListPrimaryFilters
                        filterIds={snapshot.filterIds}
                        activeFilterId={snapshot.activeFilterId}
                        onToggleFilter={vm.onToggleFilter}
                    />
                </div>
            )}
            {snapshot.channelListMenu ? (
                <ChannelListContextMenu menu={snapshot.channelListMenu} actions={channelListActions(vm)}>
                    {list}
                </ChannelListContextMenu>
            ) : (
                list
            )}
        </>
    );
};

/** The channel list menu's actions, doing nothing where the view model offers none. */
function channelListActions(vm: RoomListViewModel): ChannelListMenuActions {
    const none = (): void => {};
    return {
        toggleHideMutedChannels: vm.toggleHideMutedChannels ?? none,
        createChannel: vm.createChannel ?? none,
        createCategory: vm.createCategory ?? none,
        inviteToServer: vm.inviteToServer ?? none,
    };
}
