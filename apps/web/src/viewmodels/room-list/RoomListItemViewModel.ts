/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
    BaseViewModel,
    Disposables,
    RoomNotifState,
    type RoomListItemViewSnapshot,
    type RoomListItemViewActions,
    type Section,
    type UserStatus,
    type ChannelMenuViewModel as ChannelMenuViewModelInterface,
} from "@element-hq/web-shared-components";
import {
    ClientEvent,
    MatrixEventEvent,
    EventType,
    JoinRule,
    KnownMembership,
    NotificationCountType,
    RoomEvent,
    RoomStateEvent,
} from "matrix-js-sdk/src/matrix";
import { CallType } from "matrix-js-sdk/src/webrtc/call";
import { logger } from "matrix-js-sdk/src/logger";

import type { Room, MatrixClient, ClientEventHandlerMap, MatrixEvent } from "matrix-js-sdk/src/matrix";
import type { RoomNotificationState } from "../../stores/notifications/RoomNotificationState";
import { RoomNotificationStateStore } from "../../stores/notifications/RoomNotificationStateStore";
import { NotificationStateEvents } from "../../stores/notifications/NotificationState";
import { MessagePreviewStore } from "../../stores/message-preview";
import { DefaultTagID } from "../../stores/room-list-v3/skip-list/tag";
import DMRoomMap from "../../utils/DMRoomMap";
import SettingsStore from "../../settings/SettingsStore";
import { NotificationLevel } from "../../stores/notifications/NotificationLevel";
import { hasAccessToNotificationMenu, hasAccessToOptionsMenu } from "./utils";
import { EchoChamber } from "../../stores/local-echo/EchoChamber";
import { PROPERTY_UPDATED } from "../../stores/local-echo/GenericEchoChamber";
import { getUnreadNotificationCount, RoomNotifState as ElementRoomNotifState } from "../../RoomNotifs";
import { shouldShowComponent } from "../../customisations/helpers/UIComponents";
import { UIComponent } from "../../settings/UIFeature";
import { CallStore, CallStoreEvent } from "../../stores/CallStore";
import { clearRoomNotification, setMarkedUnreadState } from "../../utils/notifications";
import { tagRoom } from "../../utils/room/tagRoom";
import { keepIfSame } from "../../utils/keepIfSame";
import dispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import type { ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import PosthogTrackers from "../../PosthogTrackers";
import { type Call, CallEvent, ElementCall } from "../../models/Call";
import RoomListStoreV3 from "../../stores/room-list-v3/RoomListStoreV3";
import { getCustomSectionData, isDefaultSectionTag } from "../../stores/room-list-v3/section";
import { _t } from "../../languageHandler";
import { fetchUserStatus } from "../../utils/userStatus";
import { mediaFromMxc } from "../../customisations/Media";
import { type ViewUserPayload } from "../../dispatcher/payloads/ViewUserPayload";
import RightPanelStore from "../../stores/right-panel/RightPanelStore";
import { RightPanelPhases } from "../../stores/right-panel/RightPanelStorePhases";
import { UPDATE_EVENT } from "../../stores/AsyncStore";
import { type ShowThreadPayload } from "../../dispatcher/payloads/ShowThreadPayload";
import { threadLabel } from "../threads/threadLabel";
import { RoomSettingsTab } from "../../components/views/dialogs/RoomSettingsDialog-tab";
import { ChannelMenuViewModel } from "../desktop/ChannelMenuViewModel";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { prepareCallInBackground, prepareCallSoon } from "../../components/views/voip/prepareElementCall";
import { SlidingSyncManager } from "../../SlidingSyncManager";
import { getCallSessionStart } from "../../utils/call/callSessionStart";
import { getPublishedVoiceState, VOICE_STATE_EVENT_TYPE } from "../../utils/call/publishedVoiceState";
import { mayMoveVoiceMembers } from "../../utils/call/voiceMove";
import { getServerVoiceMute, onServerVoiceMutesChanged } from "../../utils/call/serverVoiceMute";
import { VoiceUserMenuViewModel } from "../desktop/VoiceUserMenuViewModel";
import { VoiceUserPreferences, VoiceUserPreferencesEvent } from "../../audio/desktop/VoiceUserPreferences";
import { viewedAsPermissions, ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";

/**
 * View section type without `isSelected` field
 */
type Sections = Array<Omit<Section, "isSelected">>;

interface RoomItemProps {
    room: Room;
    client: MatrixClient;
    /**
     * Whether the room is listed as one of a server's channels. In the desktop shell, a server's rooms show as
     * channels, while Home shows every conversation, direct or group, as a person row, as Discord does.
     */
    isServerChannel?: boolean;
}

/**
 * View model for an individual room list item.
 * Manages per-room subscriptions and updates only when this specific room's data changes.
 * Implements RoomListItemViewActions to provide interaction callbacks.
 */
export class RoomListItemViewModel
    extends BaseViewModel<RoomListItemViewSnapshot, RoomItemProps>
    implements RoomListItemViewActions
{
    private notifState: RoomNotificationState;
    /**
     * Track the current call for this room to manage listeners
     */
    private currentCall: Call | null = null;
    private callDisposables = new Disposables();
    private threadDisposables = new Disposables();
    /**
     * The sections available in the "Move to section" submenu (tag + display name), identical
     * for every update of this item. Computing it reads the custom section settings, so it is
     * built once and rebuilt only when those settings change (see {@link onCustomSectionsChange})
     * rather than on every snapshot rebuild; only the per-room isSelected flag is derived per
     * snapshot (see {@link buildSections}).
     */
    private availableSections: Sections;

    /**
     * The user ID of the other user if this room is a DM, used to show their user status.
     */
    private dmUserId?: string;

    public constructor(props: RoomItemProps) {
        // Get notification state first so we can generate a complete initial snapshot
        const notifState = RoomNotificationStateStore.instance.getRoomState(props.room);
        const availableSections = RoomListItemViewModel.computeAvailableSections();
        const initialItem = RoomListItemViewModel.generateItemSync(
            props.room,
            props.client,
            notifState,
            availableSections,
            !!props.isServerChannel,
        );
        super(props, initialItem);

        this.notifState = notifState;
        this.disposables.trackListener(RightPanelStore.instance, UPDATE_EVENT, this.updateActiveThread);
        this.disposables.track(() => this.threadDisposables.dispose());
        this.updateActiveThread();
        this.availableSections = availableSections;

        // Subscribe to notification state changes for this room
        this.disposables.trackListener(this.notifState, NotificationStateEvents.Update, this.onNotificationChanged);

        // Subscribe to message preview changes for this specific room
        this.disposables.trackListener(
            MessagePreviewStore.instance,
            MessagePreviewStore.getPreviewChangedEventName(props.room),
            this.onMessagePreviewChanged,
        );

        // Subscribe to settings changes for message preview toggle
        const settingsWatchRef = SettingsStore.watchSetting(
            "RoomList.showMessagePreview",
            null,
            this.onMessagePreviewSettingChanged,
        );
        this.disposables.track(() => {
            SettingsStore.unwatchSetting(settingsWatchRef);
        });

        // Subscribe to settings changes for section toggle
        const settingsShowSectionsRef = SettingsStore.watchSetting(
            "RoomList.showSections",
            null,
            this.onShowSectionsChange,
        );
        this.disposables.track(() => SettingsStore.unwatchSetting(settingsShowSectionsRef));

        // Subscribe to call state changes
        this.disposables.trackListener(CallStore.instance, CallStoreEvent.Call, this.onCallStateChanged);
        // A participant muted for this user only is marked in the channel's list.
        this.disposables.trackListener(
            VoiceUserPreferences.instance,
            VoiceUserPreferencesEvent.Changed,
            this.onVoiceActivityChanged,
        );
        this.disposables.track(() => this.closeCallParticipantMenu());
        this.disposables.track(() => this.callDisposables.dispose());
        // If there is an active call for this room, listen to participant changes
        this.listenToCallParticipants();
        // A voice channel in view is a likely next click: have its call token ready when the app is idle.
        if (initialItem.channelKind === "voice") prepareCallInBackground(props.room);

        // Subscribe to room-specific events
        this.disposables.trackListener(props.room, RoomEvent.Name, this.onRoomChanged);
        // The room's notification level, including one changed on another device or by a timed mute ending.
        this.disposables.trackListener(EchoChamber.forRoom(props.room), PROPERTY_UPDATED, this.onRoomChanged);
        // A channel's badge counts mentions, which can change while its overall notification state does not.
        this.disposables.trackListener(props.room, RoomEvent.UnreadNotifications, this.onUnreadNotifications);
        this.disposables.trackListener(props.room, RoomEvent.Tags, this.onRoomChanged);
        this.disposables.trackListener(props.room, RoomStateEvent.Members, this.onParticipantProfileChanged);
        this.disposables.trackListener(props.room, RoomStateEvent.Events, this.onRoomStateEvent);
        // What the row offers follows the roles the user views its server as.
        this.disposables.trackListener(ViewAsRoleStore.instance, ViewAsRoleStoreEvent.Changed, this.onRoomChanged);
        // Moderators mute people in the server's state, not the channel's.
        if (initialItem.channelKind === "voice") {
            this.disposables.track(onServerVoiceMutesChanged(props.client, this.onVoiceActivityChanged));
            // Who is in the channel is confirmed once the server sends the room, and again after a new connection.
            const stopWatchingArrivals = SlidingSyncManager.instance.onArrivalChange(this.onCallPresenceMaybeConfirmed);
            this.disposables.track(() => {
                stopWatchingArrivals();
            });
        }

        // Rebuild the available sections when their order changes or when one is created/renamed/removed
        const orderSectionsRef = SettingsStore.watchSetting("RoomList.OrderedCustomSections", null, () =>
            this.onCustomSectionsChange(),
        );
        const sectionDataRef = SettingsStore.watchSetting("RoomList.CustomSectionData", null, () =>
            this.onCustomSectionsChange(),
        );
        this.disposables.track(() => {
            SettingsStore.unwatchSetting(orderSectionsRef);
            SettingsStore.unwatchSetting(sectionDataRef);
        });

        // Load message preview asynchronously (sync data is already complete)
        void this.loadAndSetMessagePreview();

        // If this room is a DM, show the MSC4426 user status of the other user
        this.dmUserId = DMRoomMap.shared().getUserIdForRoomId(props.room.roomId) ?? undefined;
        props.client.on(ClientEvent.UserProfileUpdate, this.onUserProfileUpdate);
        this.disposables.track(() => {
            props.client.off(ClientEvent.UserProfileUpdate, this.onUserProfileUpdate);
        });
        if (this.dmUserId) this.updateUserStatus();
        // A new DM reaches the list before the server confirms it is a DM, so the row first looks like a group
        // conversation and must change once the confirmation arrives.
        this.disposables.trackListener(props.client, ClientEvent.AccountData, this.onAccountData);
    }

    private readonly onAccountData = (...args: unknown[]): void => {
        // trackListener types its listeners loosely; ClientEvent.AccountData passes the event first.
        const [event] = args as [MatrixEvent];
        if (event.getType() !== EventType.Direct) return;
        const dmUserId = DMRoomMap.shared().getUserIdForRoomId(this.props.room.roomId) ?? undefined;
        if (dmUserId === this.dmUserId) return;
        this.dmUserId = dmUserId;
        this.updateItem();
        this.updateUserStatus();
    };

    private onNotificationChanged = (): void => {
        this.updateItem();
    };

    private onMessagePreviewChanged = (): void => {
        void this.loadAndSetMessagePreview();
    };

    private onMessagePreviewSettingChanged = (): void => {
        void this.loadAndSetMessagePreview();
    };

    private readonly onShowSectionsChange = (): void => {
        const areSectionsEnabled = SettingsStore.getValue("RoomList.showSections");
        this.snapshot.merge({ areSectionsEnabled });
    };

    /**
     * Refresh voice participants on every membership change. Other rooms only refresh when call presence changes.
     */
    /** The user's own place in this voice channel: listed while joining, dimmed until connected. */
    private ownCallPresence?: string;

    private onOwnCallPresenceChanged = (): void => {
        if (this.snapshot.current.channelKind !== "voice") return;
        const call = this.currentCall;
        const presence =
            call instanceof ElementCall && !call.locallyLeaving && (call.joinRequested || call.connected)
                ? call.connectionStats.state === "connected"
                    ? "connected"
                    : "connecting"
                : "out";
        // Connection statistics arrive every second; only a change in where the user stands redraws the row.
        if (presence === this.ownCallPresence) return;
        this.ownCallPresence = presence;
        this.updateItem();
    };

    private readonly onCallPresenceMaybeConfirmed = (): void => {
        if (this.snapshot.current.channelKind !== "voice") return;
        const pending = RoomListItemViewModel.callPresencePending(this.props.room, this.props.client, this.currentCall);
        // Confirmed people replace the last ones known: read them afresh, with the flag.
        if (pending !== this.snapshot.current.callPresencePending) this.updateItem();
    };

    private onCallParticipantsChanged = (): void => {
        if (this.snapshot.current.channelKind === "voice") {
            this.updateItem();
            return;
        }
        const hasCall = Boolean(this.snapshot.current.notification.callType);
        // There is already an active call, we don't need to update the item
        if (hasCall && (this.currentCall?.participants.size ?? 0) > 0) return;

        this.updateItem();
    };

    /**
     * Handler for call type changes. Only updates the item if the call type is actually present in the snapshot.
     */
    private onCallTypeChanged = (): void => {
        if (this.snapshot.current.notification.callType !== undefined) this.updateItem();
    };

    private onVoiceActivityChanged = (): void => {
        const { callParticipants } = this.snapshot.current;
        if (!callParticipants) return;
        const devices = RoomListItemViewModel.participantDevices(this.currentCall);
        this.snapshot.merge({
            callParticipants: callParticipants.map((member) => ({
                ...member,
                ...RoomListItemViewModel.voiceActivityOf(
                    this.props.client,
                    this.props.room,
                    this.currentCall,
                    member.userId,
                    devices.get(member.userId),
                ),
            })),
        });
    };

    /** The devices each person has in a call, by user ID. */
    private static participantDevices(call: Call | null | undefined): Map<string, ReadonlySet<string>> {
        return new Map([...(call?.participants ?? [])].map(([member, devices]) => [member.userId, devices]));
    }

    /**
     * Whether a call participant is talking, muted, deafened or sharing their screen, and whether this user muted them
     * for themselves. While we are in the call it says so itself; from outside it, mute, deafen and screen sharing
     * come from what the participant's devices have published to the room.
     */
    private static voiceActivityOf(
        client: MatrixClient,
        room: Room,
        call: Call | null | undefined,
        userId: string,
        deviceIds: Iterable<string> = [],
    ): {
        isSpeaking: boolean;
        isSoundboardPlaying: boolean;
        isMuted: boolean;
        isDeafened: boolean;
        isLocallyMuted: boolean;
        isServerMuted: boolean;
        isServerDeafened: boolean;
        isScreenSharing: boolean;
    } {
        const published = call?.connected
            ? undefined
            : getPublishedVoiceState(room, userId, deviceIds, (deviceId) => call?.deviceJoinedAt(userId, deviceId));
        const voiceState = call?.connected ? call.voiceStates.get(userId) : published;
        // In the call, the user's own share from another device is one of the call's remote shares.
        const isScreenSharing = call?.connected
            ? (userId === client.getUserId() && call.screenShare.sharing) ||
              call.screenShare.remoteSharerIds.includes(userId)
            : (published?.screensharing ?? false);
        const serverMute = getServerVoiceMute(client, room.roomId, userId);
        return {
            isServerMuted: serverMute.muted,
            isServerDeafened: serverMute.deafened,
            isSpeaking: call?.speakingUserIds.has(userId) ?? false,
            isSoundboardPlaying: call?.soundboardUserIds?.has(userId) ?? false,
            isMuted: voiceState?.muted ?? false,
            isDeafened: voiceState?.deafened ?? false,
            isLocallyMuted: VoiceUserPreferences.instance.get(userId).muted,
            isScreenSharing,
        };
    }

    /**
     * Listen to participant changes for the current call in this room (if any) to trigger updates when participants join/leave the call.
     */
    private listenToCallParticipants(): void {
        const call = CallStore.instance.getCall(this.props.room.roomId);

        // Remove listeners from previous call (if any) and add to new call to track changes
        if (call !== this.currentCall) {
            this.callDisposables.dispose();
            this.callDisposables = new Disposables();
            if (call) {
                this.callDisposables.trackListener(call, CallEvent.Participants, this.onCallParticipantsChanged);
                this.callDisposables.trackListener(call, CallEvent.CallTypeChanged, this.onCallTypeChanged);
                this.callDisposables.trackListener(call, CallEvent.SpeakingUsers, this.onVoiceActivityChanged);
                this.callDisposables.trackListener(call, CallEvent.SoundboardUsers, this.onVoiceActivityChanged);
                this.callDisposables.trackListener(call, CallEvent.VoiceStates, this.onVoiceActivityChanged);
                this.callDisposables.trackListener(call, CallEvent.ScreenShare, this.onVoiceActivityChanged);
                this.callDisposables.trackListener(
                    call,
                    CallEvent.ParticipantsKnown,
                    this.onCallPresenceMaybeConfirmed,
                );
                // The user is listed while joining, dimmed until their media connects.
                this.callDisposables.trackListener(call, CallEvent.JoinRequested, this.onOwnCallPresenceChanged);
                this.callDisposables.trackListener(call, CallEvent.ConnectionState, this.onOwnCallPresenceChanged);
                this.callDisposables.trackListener(call, CallEvent.ConnectionStats, this.onOwnCallPresenceChanged);
            }
        }
        this.currentCall = call;
    }

    private onCallStateChanged = (): void => {
        // Only update if call state for this room actually changed
        const call = CallStore.instance.getCall(this.props.room.roomId);

        this.listenToCallParticipants();

        const currentCallType = this.snapshot.current.notification.callType;
        const newCallType =
            call && call.participants.size > 0 ? (call.callType === CallType.Voice ? "voice" : "video") : undefined;

        if (currentCallType !== newCallType || this.snapshot.current.channelKind === "voice") {
            this.updateItem();
        }
    };

    private readonly onParticipantProfileChanged = (): void => {
        if (this.snapshot.current.channelKind === "voice") {
            this.updateItem();
        } else if (this.snapshot.current.memberCount !== undefined) {
            // A group conversation in Home says how many people are in it.
            this.snapshot.merge({ memberCount: this.props.room.getJoinedMemberCount() });
        }
    };

    private updateActiveThread = (): void => {
        this.threadDisposables.dispose();
        this.threadDisposables = new Disposables();
        const store = RightPanelStore.instance;
        const card = store.currentCard;
        const root = card.phase === RightPanelPhases.ThreadView ? card.state?.threadHeadEvent : undefined;
        const active =
            this.snapshot.current.channelKind === "text" && store.isOpen && root?.getRoomId() === this.props.room.roomId
                ? root
                : undefined;
        this.snapshot.merge({ activeThread: active ? { id: active.getId()!, title: threadLabel(active) } : undefined });
        if (active) {
            for (const event of [
                MatrixEventEvent.Decrypted,
                MatrixEventEvent.Replaced,
                MatrixEventEvent.BeforeRedaction,
            ]) {
                this.threadDisposables.trackListener(active, event, this.refreshActiveThreadContent);
            }
        }
    };

    private refreshActiveThreadContent = (): void => {
        queueMicrotask(() => {
            if (!this.isDisposed) this.updateActiveThread();
        });
    };

    public onOpenActiveThread = (): void => {
        const card = RightPanelStore.instance.currentCard;
        const root = card.phase === RightPanelPhases.ThreadView ? card.state?.threadHeadEvent : undefined;
        if (this.getSnapshot().activeThread && root?.getRoomId() === this.props.room.roomId) {
            dispatcher.dispatch<ShowThreadPayload>({ action: Action.ShowThread, rootEvent: root });
        }
    };

    public onViewCallParticipant = (userId: string): void => {
        const member = this.props.room.getMember(userId);
        if (member) dispatcher.dispatch<ViewUserPayload>({ action: Action.ViewUser, member });
    };

    private callParticipantMenu?: VoiceUserMenuViewModel;

    /** The right-click menu for a voice participant; opening another closes the previous one. */
    public openCallParticipantMenu = (userId: string): VoiceUserMenuViewModel => {
        this.closeCallParticipantMenu();
        this.callParticipantMenu = new VoiceUserMenuViewModel({
            client: this.props.client,
            userId,
            room: this.props.room,
        });
        return this.callParticipantMenu;
    };

    public closeCallParticipantMenu = (): void => {
        this.callParticipantMenu?.dispose();
        this.callParticipantMenu = undefined;
    };

    private onRoomChanged = (): void => {
        this.updateItem();
    };

    private readonly onUnreadNotifications = (): void => {
        if (this.snapshot.current.channelKind) this.updateItem();
    };

    /**
     * A desktop channel shows the room avatar as its icon, its edit entry follows power level changes, and its lock
     * follows its join rule.
     */
    private readonly onRoomStateEvent = (...args: unknown[]): void => {
        if (!this.snapshot.current.channelKind) return;
        // trackListener types its listeners loosely; RoomStateEvent.Events passes the event first.
        const [event] = args as [MatrixEvent];
        const type = event.getType();
        if (type === EventType.RoomAvatar || type === EventType.RoomPowerLevels || type === EventType.RoomJoinRules) {
            this.updateItem();
        } else if (type === VOICE_STATE_EVENT_TYPE) this.onVoiceActivityChanged();
    };

    private channelMenu?: ChannelMenuViewModel;

    /** The desktop channel menu for this room, built when a menu first asks for it and disposed with this item. */
    public getChannelMenu = (): ChannelMenuViewModelInterface => {
        if (!this.channelMenu) {
            this.channelMenu = new ChannelMenuViewModel({
                room: this.props.room,
                client: this.props.client,
                item: this,
            });
            this.disposables.track(this.channelMenu);
        }
        return this.channelMenu;
    };

    public onEditChannel = (): void => {
        dispatcher.dispatch({
            action: "open_room_settings",
            room_id: this.props.room.roomId,
            initial_tab_id: RoomSettingsTab.General,
        });
    };

    /**
     * Update the item snapshot with current sync data.
     * Preserves the message preview which is managed separately.
     */
    private updateItem(): void {
        const newItem = RoomListItemViewModel.generateItemSync(
            this.props.room,
            this.props.client,
            this.notifState,
            this.availableSections,
            !!this.props.isServerChannel,
        );
        this.snapshot.merge({
            ...newItem,
            notification: keepIfSame(this.snapshot.current.notification, newItem.notification),
            sections: keepIfSame(this.snapshot.current.sections, newItem.sections),
            // Preserve message preview - it's managed separately by loadAndSetMessagePreview
            messagePreview: this.snapshot.current.messagePreview,
        });
    }

    private getMessagePreviewTag(): string {
        const isDm = Boolean(DMRoomMap.shared().getUserIdForRoomId(this.props.room.roomId));
        return isDm ? DefaultTagID.DM : DefaultTagID.Untagged;
    }

    /**
     * Load the message preview for this room if enabled.
     * Returns undefined if previews are disabled or couldn't be loaded.
     */
    private async loadMessagePreview(): Promise<string | undefined> {
        const shouldShowMessagePreview = SettingsStore.getValue("RoomList.showMessagePreview");
        if (!shouldShowMessagePreview) {
            return undefined;
        }

        const messagePreviewTag = this.getMessagePreviewTag();
        const preview = await MessagePreviewStore.instance.getPreviewForRoom(this.props.room, messagePreviewTag);
        return preview?.text;
    }

    /**
     * Load and set the message preview if it differs from current.
     */
    private async loadAndSetMessagePreview(): Promise<void> {
        const messagePreview = await this.loadMessagePreview();
        this.snapshot.merge({ messagePreview });
    }

    /**
     * Handler for profile updates received via sync, to keep the DM user's status up to date.
     */
    private onUserProfileUpdate: ClientEventHandlerMap[ClientEvent.UserProfileUpdate] = async (userId) => {
        if (userId !== this.dmUserId || !SettingsStore.getValue("feature_user_status")) return;
        this.snapshot.merge({
            userStatus: await fetchUserStatus(this.props.client, this.dmUserId),
        });
    };

    /**
     * Fetch and set the user status of the DM user, if the feature is enabled.
     */
    private updateUserStatus(): void {
        (async () => {
            let userStatus: UserStatus | undefined;
            if (this.dmUserId && SettingsStore.getValue("feature_user_status")) {
                userStatus = await fetchUserStatus(this.props.client, this.dmUserId);
            }
            if (this.disposables.isDisposed) return;
            this.snapshot.merge({ userStatus });
        })().catch((ex) => {
            logger.warn(`Failed to update userStatus for ${this.dmUserId}`, ex);
        });
    }

    /**
     * Generate a complete RoomListItem with all synchronous data.
     * Message preview is loaded separately to avoid blocking initial render.
     */
    /**
     * Who is in a voice channel. The user is listed from the moment they ask to join, dimmed until their media is
     * connected, as Discord does, rather than once the call service has answered.
     */
    private static voiceParticipantsOf(
        room: Room,
        client: MatrixClient,
        call: Call | null,
    ): NonNullable<RoomListItemViewSnapshot["callParticipants"]> {
        const me = client.getUserId();
        const members = new Map(call?.participants ?? []);
        const joining = call instanceof ElementCall && (call.joinRequested || call.connected) && !call.locallyLeaving;
        const meMember = me ? room.getMember(me) : null;
        if (joining && meMember && ![...members.keys()].some((member) => member.userId === me)) {
            members.set(meMember, new Set([client.getDeviceId() ?? ""]));
        }
        const connecting = joining && call.connectionStats.state !== "connected";
        return [...members]
            .map(([member, devices]) => {
                const mxc = member.getMxcAvatarUrl();
                return {
                    userId: member.userId,
                    name: member.name,
                    ...RoomListItemViewModel.voiceActivityOf(client, room, call, member.userId, devices),
                    avatarUrl: mxc
                        ? (mediaFromMxc(mxc).getThumbnailOfSourceHttp(48, 48, "crop") ?? undefined)
                        : undefined,
                    ...(connecting && member.userId === me ? { isConnecting: true } : {}),
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
    }

    /**
     * Whether who is in a voice channel's call is not confirmed yet: the server has not sent the room on this
     * connection, so what is shown was saved by an earlier session, or the call is still working out or fetching
     * who is in it.
     */
    private static callPresencePending(room: Room, client: MatrixClient, call: Call | null): boolean {
        if (call?.participantsKnown === false) return true;
        const slidingSync = SlidingSyncManager.instance;
        return slidingSync.isActiveFor(client) && !slidingSync.hasLiveData(room.roomId);
    }

    private static generateItemSync(
        room: Room,
        client: MatrixClient,
        notifState: RoomNotificationState,
        availableSections: Sections,
        isServerChannel: boolean,
    ): RoomListItemViewSnapshot {
        // Get room tags for menu state
        const roomTags = room.tags;
        const isDm = Boolean(DMRoomMap.shared().getUserIdForRoomId(room.roomId));

        // Message preview will be loaded asynchronously and updated separately
        const messagePreview = undefined;

        const isFavourite = Boolean(roomTags[DefaultTagID.Favourite]);
        const isLowPriority = Boolean(roomTags[DefaultTagID.LowPriority]);
        const isArchived = Boolean(roomTags[DefaultTagID.Archived]);

        // More options menu state
        const showMoreOptionsMenu = hasAccessToOptionsMenu(room);
        const showNotificationMenu = hasAccessToNotificationMenu(room, client.isGuest(), isArchived);

        // Notification levels
        const canMarkAsRead = notifState.level > NotificationLevel.None;
        const canMarkAsUnread = !canMarkAsRead && !isArchived;

        // Viewing the room's server as some roles, only what those roles may do is offered, as on Discord.
        const viewedAs = viewedAsPermissions(client, room);
        const canInvite =
            room.canInvite(client.getUserId()!) &&
            !isDm &&
            shouldShowComponent(UIComponent.InviteUsers) &&
            (viewedAs?.has("create_invite") ?? true);
        const canCopyRoomLink = !isDm;

        // Get the current room notification state from EchoChamber
        const echoChamber = EchoChamber.forRoom(room);
        const elementRoomNotifState = echoChamber.notificationVolume;

        // Convert element-web RoomNotifState to shared-components RoomNotifState
        let roomNotifState: RoomNotifState;
        switch (elementRoomNotifState) {
            case ElementRoomNotifState.AllMessages:
                roomNotifState = RoomNotifState.AllMessages;
                break;
            case ElementRoomNotifState.AllMessagesLoud:
                roomNotifState = RoomNotifState.AllMessagesLoud;
                break;
            case ElementRoomNotifState.MentionsOnly:
                roomNotifState = RoomNotifState.MentionsOnly;
                break;
            case ElementRoomNotifState.Mute:
                roomNotifState = RoomNotifState.Mute;
                break;
            default:
                roomNotifState = RoomNotifState.AllMessages;
        }

        const isNotificationMute = elementRoomNotifState === ElementRoomNotifState.Mute;

        // Video room and call state tracking
        const call = CallStore.instance.getCall(room.roomId);
        const participantCount = call?.participants.size ?? 0;
        const hasParticipantsInCall = participantCount > 0;
        const callType =
            call?.callType === CallType.Voice ? "voice" : call?.callType === CallType.Video ? "video" : undefined;

        // Build sections list for the "Move to section" submenu
        const sections: Section[] = RoomListItemViewModel.buildSections(roomTags, availableSections);
        const areSectionsEnabled = SettingsStore.getValue("RoomList.showSections");

        // A room with a pending invitation always sits in the Invites section, so it can't be moved
        // to another one, by dragging it or through the menu entries that assign a section.
        const canChangeSection = room.getMyMembership() !== KnownMembership.Invite;
        const desktopShell = SettingsStore.getValue("feature_desktop_shell");
        const channelKind =
            desktopShell && isServerChannel && !isDm
                ? room.isCallRoom() || room.isElementVideoRoom()
                    ? "voice"
                    : "text"
                : undefined;
        // A group conversation in Home says how many people are in it, as Discord's group messages do.
        const memberCount = desktopShell && !isServerChannel && !isDm ? room.getJoinedMemberCount() : undefined;
        const callParticipants =
            channelKind === "voice" ? RoomListItemViewModel.voiceParticipantsOf(room, client, call) : undefined;
        // A channel's Matrix room avatar is its custom icon.
        const channelAvatarMxc = channelKind ? room.getMxcAvatarUrl() : null;
        const channelIconUrl = channelAvatarMxc
            ? (mediaFromMxc(channelAvatarMxc).getThumbnailOfSourceHttp(40, 40, "crop") ?? undefined)
            : undefined;
        const canEditChannel =
            !!channelKind &&
            room.currentState.maySendStateEvent(EventType.RoomName, client.getSafeUserId()) &&
            (viewedAs?.has("manage_channels") ?? true);
        // Without the power to move people, nobody in the channel's call can be dragged to another channel.
        const canMoveCallParticipants = channelKind === "voice" && mayMoveVoiceMembers(room, client.getSafeUserId());
        // A server's channels are open to its members; one that takes an invitation or a request to join is private.
        const isPrivateChannel =
            !!channelKind && [JoinRule.Invite, JoinRule.Knock, JoinRule.Private].includes(room.getJoinRule());
        // A channel's badge counts mentions only, not every message that notifies, as in Discord.
        const mentionCount =
            channelKind && notifState.isMention
                ? Math.max(1, getUnreadNotificationCount(room, NotificationCountType.Highlight, true))
                : undefined;

        return {
            id: room.roomId,
            room,
            name: room.name,
            isBold: notifState.hasAnyNotificationOrActivity,
            messagePreview,
            notification: {
                hasAnyNotificationOrActivity: notifState.hasAnyNotificationOrActivity || hasParticipantsInCall,
                isUnsentMessage: notifState.isUnsentMessage,
                invited: notifState.invited,
                isMention: notifState.isMention,
                isActivityNotification: notifState.isActivityNotification,
                isNotification: notifState.isNotification,
                hasUnreadCount: notifState.hasUnreadCount,
                count: notifState.count,
                countIsLowerBound: notifState.countIsLowerBound,
                muted: isNotificationMute,
                callType: hasParticipantsInCall ? callType : undefined,
            },
            showMoreOptionsMenu,
            showNotificationMenu,
            isFavourite,
            isLowPriority,
            isDm,
            channelKind,
            // A voice channel or other call room may be joined by opening it, so it waits for the click: pressing it to
            // drag it elsewhere must not join its call. Decided by the room's type, however its row is drawn.
            opensOnPress:
                !room.isCallRoom() && !room.isElementVideoRoom() && SettingsStore.getValue("feature_open_on_press"),
            memberCount,
            channelIconUrl,
            canEditChannel,
            isPrivateChannel,
            mentionCount,
            callParticipants,
            callPresencePending:
                channelKind === "voice" ? RoomListItemViewModel.callPresencePending(room, client, call) : undefined,
            canMoveCallParticipants,
            callStartedAt: callParticipants?.length
                ? getCallSessionStart(room, client.matrixRTC.getRoomSession(room).memberships)
                : undefined,
            canInvite,
            canCopyRoomLink,
            canMarkAsRead,
            canMarkAsUnread,
            roomNotifState,
            sections,
            areSectionsEnabled,
            canChangeSection,
        };
    }

    /**
     * Someone pointing at or focusing a room is likely to open it: fetch its history in the background, and make sure
     * a voice channel's call is ready to go.
     */
    public onIntentToOpen = (): void => {
        SlidingSyncManager.instance.prefetchRoom(this.props.room.roomId);
        if (this.snapshot.current.channelKind === "voice") prepareCallSoon(this.props.room);
    };

    public onOpenRoom = (): void => {
        // A voice channel the user is not in is joined where they are, without opening it.
        if (SDKContextClass.instance.roomViewStore.joinVoiceChannel(this.props.room)) return;
        // At once, so that the room opens in the click's own task, before the browser paints the click, rather than a
        // frame later; but not during a dispatch, nor while anything dispatched earlier waits, such as a room asked
        // for with the keyboard or a draft to clear, which must come first. The click's own user activity, which only
        // presence follows, always waits, and may be overtaken.
        dispatcher.dispatch<ViewRoomPayload>(
            {
                action: Action.ViewRoom,
                room_id: this.props.room.roomId,
                metricsTrigger: "RoomList",
            },
            !dispatcher.isDispatching() && !dispatcher.hasQueuedOtherThan(Action.UserActivity),
        );
    };

    public onMarkAsRead = async (): Promise<void> => {
        await clearRoomNotification(this.props.room, this.props.client);
        PosthogTrackers.trackInteraction("WebRoomListRoomTileContextMenuMarkRead");
    };

    public onMarkAsUnread = async (): Promise<void> => {
        await setMarkedUnreadState(this.props.room, this.props.client, true);
        PosthogTrackers.trackInteraction("WebRoomListRoomTileContextMenuMarkUnread");
    };

    public onToggleFavorite = (): void => {
        tagRoom(this.props.room, DefaultTagID.Favourite);
        PosthogTrackers.trackInteraction("WebRoomListRoomTileContextMenuFavouriteToggle");
    };

    public onToggleLowPriority = (): void => {
        tagRoom(this.props.room, DefaultTagID.LowPriority);
    };

    public onInvite = (): void => {
        dispatcher.dispatch({
            action: "view_invite",
            roomId: this.props.room.roomId,
        });
        PosthogTrackers.trackInteraction("WebRoomListRoomTileContextMenuInviteItem");
    };

    public onCopyRoomLink = (): void => {
        dispatcher.dispatch({
            action: "copy_room",
            room_id: this.props.room.roomId,
        });
    };

    public onLeaveRoom = (): void => {
        const isArchived = Boolean(this.props.room.tags[DefaultTagID.Archived]);
        dispatcher.dispatch({
            action: isArchived ? "forget_room" : "leave_room",
            room_id: this.props.room.roomId,
        });
        PosthogTrackers.trackInteraction("WebRoomListRoomTileContextMenuLeaveItem");
    };

    public onSetRoomNotifState = (notifState: RoomNotifState): void => {
        // Convert shared-components RoomNotifState to element-web RoomNotifState
        let elementNotifState: ElementRoomNotifState;
        switch (notifState) {
            case "all_messages":
                elementNotifState = ElementRoomNotifState.AllMessages;
                break;
            case "all_messages_loud":
                elementNotifState = ElementRoomNotifState.AllMessagesLoud;
                break;
            case "mentions_only":
                elementNotifState = ElementRoomNotifState.MentionsOnly;
                break;
            case "mute":
                elementNotifState = ElementRoomNotifState.Mute;
                break;
            default:
                elementNotifState = ElementRoomNotifState.AllMessages;
        }

        // Set the notification state using EchoChamber
        const echoChamber = EchoChamber.forRoom(this.props.room);
        echoChamber.notificationVolume = elementNotifState;
    };

    public onCreateSection = async (): Promise<void> => {
        // The room the menu was opened on is preselected in the dialog, which takes care of
        // adding it to the new section.
        await RoomListStoreV3.instance.createSection(this.props.room.roomId);
        PosthogTrackers.trackSectionCreation("RoomListItemOverflowMenu");
    };

    public onToggleSection = (tag: string): void => {
        tagRoom(this.props.room, tag, true);
    };

    public onRemoveFromSection = (): void => {
        const roomTags = this.props.room.tags;
        const sectionTag = RoomListStoreV3.instance.orderedSectionTags.find((tag) => Boolean(roomTags[tag]));
        if (sectionTag) {
            tagRoom(this.props.room, sectionTag, true);
        }
    };

    private onCustomSectionsChange = (): void => {
        // Rebuild the available sections and the sections list to reflect the new settings
        this.availableSections = RoomListItemViewModel.computeAvailableSections();
        const sections = RoomListItemViewModel.buildSections(this.props.room.tags, this.availableSections);
        this.snapshot.merge({ sections: keepIfSame(this.snapshot.current.sections, sections) });
    };

    /**
     * Compute the sections available in the "Move to section" submenu.
     * Order follows the canonical section order from RoomListStoreV3.
     * Reads the custom section settings, so callers should cache the result and recompute only
     * when those settings change.
     */
    private static computeAvailableSections(): Sections {
        const customSectionData = getCustomSectionData();

        return (
            RoomListStoreV3.instance.orderedSectionTags
                // Exclude the Chats because the user toggle the other sections to move rooms in and out of the Chats section.
                // Also exclude the default sections because they are available as toggles in the main context menu, and we don't want them to be duplicated in the "Move to section" submenu.
                .filter((tag) => !isDefaultSectionTag(tag))
                .map((tag) => ({
                    tag,
                    name: RoomListItemViewModel.getSectionName(tag, customSectionData),
                }))
        );
    }

    /**
     * Build the list of sections for the "Move to section" submenu by deriving the per-room
     * selected state from the room's tags.
     */
    private static buildSections(roomTags: Room["tags"], availableSections: Sections): Section[] {
        return availableSections.map(({ tag, name }) => ({
            tag,
            name,
            isSelected: Boolean(roomTags[tag]),
        }));
    }

    /**
     * Get the display name for a section based on its tag.
     */
    private static getSectionName(tag: string, customSectionData: Record<string, { name: string }>): string {
        if (tag === DefaultTagID.Favourite) return _t("room_list|section|favourites");
        if (tag === DefaultTagID.LowPriority) return _t("room_list|section|low_priority");
        return customSectionData[tag]?.name || tag;
    }
}
