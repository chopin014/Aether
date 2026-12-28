/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX, memo, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import classNames from "classnames";
import { useMergeRefs } from "react-merge-refs";
import ThreadsIcon from "@vector-im/compound-design-tokens/assets/web/icons/threads-solid";
import { Avatar } from "@vector-im/compound-web";
import { useDraggable } from "@dnd-kit/react";
import { Feedback } from "@dnd-kit/dom";
import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers";
import {
    HeadphonesOffSolidIcon,
    MicOffSolidIcon,
    VolumeOffSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { Flex } from "../../../../core/utils/Flex";
import { type NotificationDecorationData } from "./NotificationDecoration";
import { RoomListItemContextMenu } from "./RoomListItemContextMenu";
import { RoomListItemContent } from "./RoomListItemContent";
import { type RoomNotifState } from "./RoomNotifs";
import styles from "./RoomListItemView.module.css";
import { type ChannelMenuViewModel } from "../../../../desktop/ChannelMenuView";
import { VoiceUserMenuView, type VoiceUserMenuViewModel } from "../../../../desktop/VoiceUserMenuView";
import { LiveBadge } from "../../../../desktop/LiveBadge";
import { useViewModel, type ViewModel } from "../../../../core/viewmodel";
import { type UserStatus } from "../../../../core/userStatus";
import { _t } from "../../../../core/i18n/i18n";
import { callParticipantDragId, type CallParticipantDragData } from "../../dragAndDrop";

/**
 * Opaque type representing a Room object from the parent application
 */
export type Room = unknown;

/**
 * Generate an accessible label for a room based on its notification state.
 */
function getA11yLabel(roomName: string, notification: NotificationDecorationData): string {
    if (notification.isUnsentMessage) {
        return _t("room_list|a11y|unsent_message", { roomName });
    } else if (notification.invited) {
        return _t("room_list|a11y|invitation", { roomName });
    } else if (notification.isMention && notification.count) {
        return notification.countIsLowerBound
            ? _t("room_list|a11y|mention_at_least", { roomName, count: notification.count })
            : _t("room_list|a11y|mention", { roomName, count: notification.count });
    } else if (notification.hasUnreadCount && notification.count) {
        return notification.countIsLowerBound
            ? _t("room_list|a11y|unread_at_least", { roomName, count: notification.count })
            : _t("room_list|a11y|unread", { roomName, count: notification.count });
    } else if (notification.callType === "voice") {
        return _t("room_list|a11y|voice_call", { roomName });
    } else if (notification.callType === "video") {
        return _t("room_list|a11y|video_call", { roomName });
    } else {
        return _t("room_list|a11y|default", { roomName });
    }
}

/**
 * Describes a section that a room can be assigned to.
 * Used to render toggle items in the "Move to section" submenu.
 */
export interface Section {
    /** The tag that identifies this section (e.g. `m.favourite`, custom tag) */
    tag: string;
    /** The human-readable display name of the section */
    name: string;
    /** Whether the room currently belongs to this section */
    isSelected: boolean;
}

/**
 * Snapshot for a room list item.
 * Contains all the data needed to render a room in the list.
 */
export interface RoomListItemViewSnapshot {
    /** Unique identifier for the room (used for list keying) */
    id: string;
    /** The opaque Room object from the client (e.g., matrix-js-sdk Room) */
    room: Room;
    /** The name of the room */
    name: string;
    /** Whether the room name should be bolded (has unread/activity) */
    isBold: boolean;
    /** Optional message preview text */
    messagePreview?: string;
    /** The MSC4426 user status of the other user in a DM room, if any */
    userStatus?: UserStatus;
    /** Notification decoration data */
    notification: NotificationDecorationData;
    /** Whether the more options menu should be shown */
    showMoreOptionsMenu: boolean;
    /** Whether the notification menu should be shown */
    showNotificationMenu: boolean;
    /** Whether the room is a favourite room */
    isFavourite: boolean;
    /** Whether the room is a low priority room */
    isLowPriority: boolean;
    /** Whether the room is a direct message */
    isDm: boolean;
    /** Desktop channel symbol; direct messages retain their profile avatars. */
    channelKind?: "text" | "voice";
    /**
     * Whether the room opens as the primary mouse button goes down rather than on the click that follows, which saves
     * the time the button is held. Touch, pens, the keyboard and folder rows still open on the click.
     */
    opensOnPress?: boolean;
    /**
     * Present when the row is a server nested in the open one, drawn as a folder of its channels with its avatar on
     * the front. Opening the row shows or hides the channels beneath it.
     */
    folder?: {
        /** Whether the server's channels show beneath it. */
        expanded: boolean;
        /** The server's avatar, as an http URL. */
        avatarUrl?: string;
        /** Whether its channels can show beneath it; a folder nested deeper only opens as its own server. */
        canExpand: boolean;
    };
    /**
     * How many people joined a group conversation, shown under its name when there is no message preview, as
     * Discord does for group messages. Absent for direct messages and channels.
     */
    memberCount?: number;
    /** The real Matrix thread currently open beneath this channel. */
    activeThread?: { id: string; title: string };
    /** Whether the desktop channel is private: people join it by invitation rather than through its server. */
    isPrivateChannel?: boolean;
    /** How many times the person was mentioned in a desktop channel since they last read it. */
    mentionCount?: number;
    /** A desktop channel's custom icon, taken from its room avatar, replacing the channel symbol. */
    channelIconUrl?: string;
    /** Whether the user may rename the channel and change its icon. */
    canEditChannel?: boolean;
    /**
     * Distinct users with live MatrixRTC memberships, visible before joining a voice room.
     * `isSpeaking` draws an activity ring around the participant's avatar while they talk; `isMuted` and
     * `isDeafened` mark a microphone that is off, or a participant who cannot hear the call.
     */
    callParticipants?: {
        userId: string;
        name: string;
        avatarUrl?: string;
        isSpeaking?: boolean;
        /** Soundboard playback takes precedence over the green microphone ring. */
        isSoundboardPlaying?: boolean;
        isMuted?: boolean;
        isDeafened?: boolean;
        /** Whether this user muted the participant for themselves only. */
        isLocallyMuted?: boolean;
        /** Whether a moderator muted the participant in the server: nobody using Aether hears them. */
        isServerMuted?: boolean;
        /** Whether a moderator deafened the participant in the server. */
        isServerDeafened?: boolean;
        /** Whether this is the user, still connecting to the call: shown dimmed until their media is up. */
        isConnecting?: boolean;
        /** Whether the participant is sharing their screen in the call, marked LIVE beside their name. */
        isScreenSharing?: boolean;
    }[];
    /**
     * Whether the user may move the people in this voice channel's call to another voice channel, by dragging them
     * there. Without that power, nobody in the call can be dragged.
     */
    canMoveCallParticipants?: boolean;
    /** When people started gathering in an occupied voice channel, in milliseconds since the epoch. */
    callStartedAt?: number;
    /**
     * Whether who is in a voice channel's call is not confirmed yet, such as while the app starts: the people shown
     * are the last ones known, and a channel shown empty may turn out to have people in it.
     */
    callPresencePending?: boolean;
    /** Can invite other users in the room */
    canInvite: boolean;
    /** Can copy the room link */
    canCopyRoomLink: boolean;
    /** Can mark the room as read */
    canMarkAsRead: boolean;
    /** Can mark the room as unread */
    canMarkAsUnread: boolean;
    /** The room's notification state */
    roomNotifState: RoomNotifState;
    /** Available sections the room can be assigned to */
    sections: Section[];
    /** Whether sections are enabled in the room list */
    areSectionsEnabled: boolean;
    /**
     * Whether the room can be moved to another section, by dragging it or through the menu entries
     * that assign a section (Favourited, Low priority and "Move to").
     */
    canChangeSection: boolean;
}

/**
 * Actions interface for room list item operations.
 * Implemented by the room item view model.
 */
export interface RoomListItemViewActions {
    /** Focus the currently open Matrix thread. */
    onOpenActiveThread?: () => void;
    /** Open a voice participant's real Matrix profile. */
    onViewCallParticipant?: (userId: string) => void;
    /** The menu for a voice participant, opened by right-clicking them. Only one is open at a time. */
    openCallParticipantMenu?: (userId: string) => VoiceUserMenuViewModel;
    /** Close the participant menu opened by {@link openCallParticipantMenu}. */
    closeCallParticipantMenu?: () => void;
    /** Open the channel's settings, where its name, topic and icon are changed. */
    onEditChannel?: () => void;
    /**
     * The desktop channel menu for this room, shared with the room header. When present, it replaces the
     * Element options in the item's context and "more options" menus.
     */
    getChannelMenu?: () => ChannelMenuViewModel;
    /** Called when the room should be opened. A folder's row shows or hides its channels instead. */
    onOpenRoom: () => void;
    /** Open the server a folder stands for, listing only its channels. */
    onOpenFolder?: () => void;
    /**
     * Called when the person points at or focuses the room, a hint that they may open it soon, so that slow work
     * (like getting a voice channel's call ready) can start early.
     */
    onIntentToOpen?: () => void;
    /** Called when the room should be marked as read */
    onMarkAsRead: () => void;
    /** Called when the room should be marked as unread */
    onMarkAsUnread: () => void;
    /** Called when the room's favorite status should be toggled */
    onToggleFavorite: () => void;
    /** Called when the room's low priority status should be toggled */
    onToggleLowPriority: () => void;
    /** Called when inviting users to the room */
    onInvite: () => void;
    /** Called when copying the room link */
    onCopyRoomLink: () => void;
    /** Called when leaving the room */
    onLeaveRoom: () => void;
    /** Called when setting the room notification state */
    onSetRoomNotifState: (state: RoomNotifState) => void;
    /** Called when creating a new section */
    onCreateSection: () => void;
    /** Called when toggling a room's membership in a section */
    onToggleSection: (tag: string) => void;
    /** Called when removing the room from a section */
    onRemoveFromSection: () => void;
}

/**
 * The view model type for a room list item
 */
export type RoomListItemViewModel = ViewModel<RoomListItemViewSnapshot, RoomListItemViewActions>;

/**
 * Props for RoomListItemView component
 */
export interface RoomListItemViewProps extends Omit<React.HTMLAttributes<HTMLButtonElement>, "onFocus"> {
    /** The room item view model */
    vm: RoomListItemViewModel;
    /** Whether the room is selected */
    isSelected: boolean;
    /** Whether the room should be focused */
    isFocused: boolean;
    /** Callback when item receives focus */
    onFocus: (roomId: string, e: React.FocusEvent) => void;
    /** Whether this is the first item in the list */
    isFirstItem: boolean;
    /** Whether this is the last item in the list */
    isLastItem: boolean;
    /** Function to render the room avatar */
    renderAvatar: (room: Room) => ReactNode;
    /** Whether this item is the source of an active drag operation */
    isDragSource?: boolean;
    /** Where a room dragged over this one would be dropped: before or after it. */
    dropIndicator?: "before" | "after";
    /**
     * Whether the people in the channel's call may be dragged, as they can be in the grouped list, which takes the
     * drop. They are only dragged when the user may also move them (`canMoveCallParticipants`).
     */
    canDragCallParticipants?: boolean;
    /**
     * Where a person dragged from another voice channel's call can be dropped to be moved here: the channel together
     * with the people in its call.
     */
    callParticipantDropRef?: Ref<Element>;
    /** Whether a person dragged from another voice channel's call is over this voice channel, to be moved here. */
    isCallParticipantDropTarget?: boolean;
    /** Whether the row sits inside an open folder, indented beneath it. */
    isNested?: boolean;
    ref?: Ref<Element>;
}

type CallParticipant = NonNullable<RoomListItemViewSnapshot["callParticipants"]>[number];

/**
 * A participant's accessible name. Their state is folded into it rather than announced through a live
 * region, so screen readers only hear it when the participant is focused.
 */
function participantLabel(participant: CallParticipant): string {
    const label = participantVoiceLabel(participant);
    return participant.isScreenSharing ? _t("desktop|voice|participant_live", { label }) : label;
}

/** A participant's name with what they hear and say folded in. */
function participantVoiceLabel({
    name,
    isSpeaking,
    isMuted,
    isDeafened,
    isServerMuted,
    isServerDeafened,
}: CallParticipant): string {
    if (isServerDeafened) return _t("desktop|voice|participant_server_deafened", { name });
    if (isServerMuted) return _t("desktop|voice|participant_server_muted", { name });
    if (isMuted && isDeafened) return _t("desktop|voice|participant_muted_and_deafened", { name });
    if (isDeafened) return _t("desktop|voice|participant_deafened", { name });
    if (isMuted) return _t("desktop|voice|participant_muted", { name });
    if (isSpeaking) return _t("desktop|voice|participant_speaking", { name });
    return name;
}

/**
 * Show each active voice status at the end of the participant's row. A moderator's mute or deafen is red, as red is
 * kept for what others did, and replaces the person's own.
 */
function ParticipantVoiceStatus({
    muted,
    deafened,
    locallyMuted,
    serverMuted,
    serverDeafened,
}: {
    muted?: boolean;
    deafened?: boolean;
    locallyMuted?: boolean;
    serverMuted?: boolean;
    serverDeafened?: boolean;
}): JSX.Element | null {
    if (!muted && !deafened && !locallyMuted && !serverMuted && !serverDeafened) return null;
    return (
        <span className={styles.participantVoiceStatus} aria-hidden="true">
            {locallyMuted && <VolumeOffSolidIcon data-testid="participant-locally-muted" />}
            {serverMuted ? (
                <MicOffSolidIcon className={styles.byModerator} data-testid="participant-server-muted" />
            ) : (
                muted && <MicOffSolidIcon data-testid="participant-muted" />
            )}
            {serverDeafened ? (
                <HeadphonesOffSolidIcon className={styles.byModerator} data-testid="participant-server-deafened" />
            ) : (
                deafened && <HeadphonesOffSolidIcon data-testid="participant-deafened" />
            )}
        </span>
    );
}

/** Where a participant's menu opens: at the pointer, or below the row when the keyboard opened it. */
function menuPosition(event: React.MouseEvent<HTMLElement>): { x: number; y: number } {
    if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: rect.left + 16, y: rect.bottom };
}

interface CallParticipantButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "draggable"> {
    /** The voice channel whose call the person is in. */
    roomId: string;
    participant: CallParticipant;
    /** Whether the person can be dragged to another voice channel, to move them there. */
    draggable: boolean;
}

/**
 * A person in a voice channel's call. When the user may move them, they can be dragged to another voice channel, as in
 * Discord; otherwise the row cannot be dragged at all.
 */
function CallParticipantButton({
    roomId,
    participant,
    draggable,
    className,
    ...props
}: CallParticipantButtonProps): JSX.Element {
    const {
        ref: draggableRef,
        handleRef,
        isDragSource,
    } = useDraggable<CallParticipantDragData>({
        id: callParticipantDragId(roomId, participant.userId),
        data: {
            type: "participant",
            roomId,
            userId: participant.userId,
            name: participant.name,
            avatarUrl: participant.avatarUrl,
        },
        // As for rooms, the drag overlay follows the pointer and the person stays in place in the list.
        plugins: [Feedback.configure({ feedback: "clone" })],
        modifiers: [RestrictToVerticalAxis],
        disabled: !draggable,
    });
    const dndRef = useMergeRefs<HTMLButtonElement>([draggableRef, handleRef]);
    // Only wire up the draggable refs when the person can be dragged, otherwise dnd-kit puts misleading
    // a11y attributes (aria-disabled=true) on the row.
    return (
        <button
            type="button"
            {...props}
            ref={draggable ? dndRef : undefined}
            className={classNames(className, { [styles.callParticipantDragSource]: isDragSource })}
        />
    );
}

/**
 * A presentational room list item component.
 * Displays room name, avatar, message preview, and notifications.
 */
export const RoomListItemView = memo(function RoomListItemView({
    vm,
    isSelected,
    isFocused,
    onFocus,
    isFirstItem,
    isLastItem,
    renderAvatar,
    isDragSource = false,
    dropIndicator,
    canDragCallParticipants = false,
    callParticipantDropRef,
    isCallParticipantDropTarget = false,
    isNested = false,
    ref,
    ...props
}: RoomListItemViewProps): JSX.Element {
    const internalRef = useRef<HTMLButtonElement>(null);
    const item = useViewModel(vm);
    // A voice channel with people in it takes a dragged person anywhere over its people too, not just over its row.
    const dropsOnParticipants = item.channelKind === "voice" && !!item.callParticipants?.length;
    const mergedRef = useMergeRefs([ref, internalRef, dropsOnParticipants ? undefined : callParticipantDropRef]);

    // Reveal the hover menu when the row is focused via the keyboard (not the mouse), and keep it
    // revealed while focus moves onto the menu buttons so they stay reachable by Tab. A pure CSS
    // :focus-visible rule can't do the latter: it drops the instant focus leaves the row for a child,
    // hiding the menu mid-Tab and dropping focus to <body>. A :focus-within rule reveals it for mouse
    // focus too, which clutters selected/clicked rows. So we mark keyboard focus in JS (using the
    // browser's own :focus-visible determination) and keep it set until focus leaves the row entirely.
    const [keyboardActive, setKeyboardActive] = useState(false);
    const [participantMenu, setParticipantMenu] = useState<{
        vm: VoiceUserMenuViewModel;
        position: { x: number; y: number };
        userId: string;
    } | null>(null);
    const closeParticipantMenu = (): void => {
        setParticipantMenu(null);
        vm.closeCallParticipantMenu?.();
    };

    useEffect(() => {
        if (isFocused) {
            internalRef.current?.focus({ preventScroll: true });
        }
    }, [isFocused]);

    // Set when a press already opened the room, so the click that ends the same press does not open it again.
    const openedOnPress = useRef(false);
    const onItemPointerDown = (e: React.PointerEvent<HTMLButtonElement>): void => {
        openedOnPress.current = false;
        if (!item.opensOnPress || item.folder) return;
        if (e.pointerType !== "mouse" || e.button !== 0) return;
        // A modified click opens the room the usual way, or does something else entirely.
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        // Only a press on the row itself, not on one of its buttons such as the menus.
        if ((e.target as Element).closest("button") !== e.currentTarget) return;
        openedOnPress.current = true;
        vm.onOpenRoom();
    };
    const onItemClick = (e: React.MouseEvent<HTMLButtonElement>): void => {
        // A click from the keyboard (detail 0) always opens: a press dragged off the row leaves no click to clear the
        // mark, and must not swallow the next Enter.
        const pressed = openedOnPress.current && e.detail > 0;
        openedOnPress.current = false;
        if (!pressed) vm.onOpenRoom();
    };

    const onItemFocus = (e: React.FocusEvent<HTMLButtonElement>): void => {
        onFocus(item.id, e);
        vm.onIntentToOpen?.();
        // Only when focus enters the row from outside via the keyboard.
        if (!e.currentTarget.contains(e.relatedTarget) && e.currentTarget.matches(":focus-visible")) {
            setKeyboardActive(true);
        }
    };

    const onItemBlur = (e: React.FocusEvent<HTMLButtonElement>): void => {
        // Keep it revealed while focus is on a child menu button, and while one of the menus is open
        // (focus is then in the portaled popover, outside the row). The latter means that when the
        // menu closes with Escape, the trigger is still revealed, so the popover's own focus
        // restoration lands on it instead of dropping to <body>. Clear once focus leaves for good.
        if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.querySelector('[data-state="open"]')) {
            setKeyboardActive(false);
        }
    };

    // Generate a11y label from notification state and room name
    // A folder is named by its server, as clicking it shows or hides the server's channels rather than opening a room.
    const a11yLabel = item.folder
        ? item.mentionCount
            ? _t("desktop|server_folder|label_mentions", { server: item.name, count: item.mentionCount })
            : item.name
        : getA11yLabel(item.name, item.notification);

    const roomItem = (
        <RoomListItemContextMenu vm={vm}>
            <Flex
                as="button"
                ref={mergedRef}
                className={classNames(styles.roomListItem, "mx_RoomListItemView", {
                    [styles.keyboardActive]: keyboardActive,
                    [styles.selected]: isSelected,
                    [styles.bold]: item.isBold,
                    [styles.firstItem]: isFirstItem,
                    [styles.lastItem]: isLastItem,
                    [styles.dragSource]: isDragSource,
                    [styles.dropBefore]: dropIndicator === "before",
                    [styles.dropAfter]: dropIndicator === "after",
                    [styles.callParticipantDropTarget]: isCallParticipantDropTarget,
                    [styles.nested]: isNested,
                    mx_RoomListItemView_selected: isSelected,
                })}
                gap="var(--cpd-space-3x)"
                align="stretch"
                type="button"
                aria-label={a11yLabel}
                // Said after the name, so the room keeps the same name whether or not it is private.
                aria-description={
                    item.folder
                        ? _t("desktop|server_folder|description")
                        : [
                              item.isPrivateChannel && _t("desktop|channel_row|private"),
                              item.callPresencePending && _t("desktop|voice|presence_pending"),
                          ]
                              .filter(Boolean)
                              .join(" ") || undefined
                }
                data-presence-pending={item.callPresencePending || undefined}
                aria-expanded={item.folder?.canExpand ? item.folder.expanded : undefined}
                onClick={onItemClick}
                onPointerDown={onItemPointerDown}
                onPointerEnter={vm.onIntentToOpen}
                onFocus={onItemFocus}
                onBlur={onItemBlur}
                tabIndex={isFocused ? 0 : -1}
                aria-selected={props.role === "option" ? isSelected : undefined}
                {...props}
            >
                <RoomListItemContent vm={vm} renderAvatar={renderAvatar} />
            </Flex>
        </RoomListItemContextMenu>
    );

    if (item.channelKind === "text" && item.activeThread) {
        return (
            <div className={classNames(styles.channelWithParticipants, { [styles.nestedGroup]: isNested })}>
                {roomItem}
                <button
                    type="button"
                    className={styles.activeThread}
                    aria-current="true"
                    aria-label={_t("desktop|threads|open", { title: item.activeThread.title })}
                    title={item.activeThread.title}
                    onClick={vm.onOpenActiveThread}
                >
                    <ThreadsIcon aria-hidden />
                    <span dir="auto">{item.activeThread.title}</span>
                </button>
            </div>
        );
    }

    if (item.channelKind !== "voice" || !item.callParticipants?.length) return roomItem;

    return (
        <div
            className={classNames(styles.channelWithParticipants, { [styles.nestedGroup]: isNested })}
            ref={callParticipantDropRef as Ref<HTMLDivElement>}
        >
            {roomItem}
            <div
                className={classNames(styles.callParticipants, {
                    [styles.participantsPending]: item.callPresencePending,
                })}
                role="group"
                aria-label={_t("desktop|voice|participants", { roomName: item.name })}
                aria-busy={item.callPresencePending || undefined}
            >
                {item.callParticipants.map((participant) => (
                    <CallParticipantButton
                        key={participant.userId}
                        roomId={item.id}
                        participant={participant}
                        draggable={canDragCallParticipants && !!item.canMoveCallParticipants}
                        className={styles.callParticipant}
                        onClick={() => vm.onViewCallParticipant?.(participant.userId)}
                        onContextMenu={(event) => {
                            if (!vm.openCallParticipantMenu) return;
                            event.preventDefault();
                            event.stopPropagation();
                            setParticipantMenu({
                                vm: vm.openCallParticipantMenu(participant.userId),
                                position: menuPosition(event),
                                userId: participant.userId,
                            });
                        }}
                        aria-haspopup={vm.openCallParticipantMenu ? "menu" : undefined}
                        aria-expanded={
                            vm.openCallParticipantMenu ? participantMenu?.userId === participant.userId : undefined
                        }
                        title={participant.name}
                        // Speaking state is folded into the name rather than announced through a live
                        // region, so screen readers only hear it when the participant is focused.
                        aria-label={participantLabel(participant)}
                        data-speaking={participant.isSpeaking || undefined}
                        data-connecting={participant.isConnecting || undefined}
                        data-soundboard={participant.isSoundboardPlaying || undefined}
                    >
                        <span
                            className={classNames(styles.participantAvatar, {
                                [styles.speaking]: participant.isSpeaking || participant.isSoundboardPlaying,
                                [styles.soundboard]: participant.isSoundboardPlaying,
                            })}
                        >
                            <Avatar
                                id={participant.userId}
                                name={participant.name}
                                src={participant.avatarUrl}
                                size="20px"
                                type="round"
                            />
                        </span>
                        <span className={styles.participantName}>{participant.name}</span>
                        {participant.isScreenSharing && <LiveBadge aria-hidden="true" data-testid="participant-live" />}
                        <ParticipantVoiceStatus
                            muted={participant.isMuted}
                            deafened={participant.isDeafened}
                            locallyMuted={participant.isLocallyMuted}
                            serverMuted={participant.isServerMuted}
                            serverDeafened={participant.isServerDeafened}
                        />
                    </CallParticipantButton>
                ))}
            </div>
            {participantMenu && (
                <VoiceUserMenuView
                    vm={participantMenu.vm}
                    position={participantMenu.position}
                    onClose={closeParticipantMenu}
                />
            )}
        </div>
    );
});
