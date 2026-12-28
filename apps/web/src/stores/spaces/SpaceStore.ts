/*
Copyright 2024 New Vector Ltd.
Copyright 2021, 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { sortBy } from "lodash";
import {
    EventType,
    RoomType,
    type Room,
    RoomEvent,
    type RoomMember,
    RoomStateEvent,
    type MatrixEvent,
    ClientEvent,
    type ISendEventResponse,
    type EmptyObject,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { AsyncStoreWithClient } from "../AsyncStoreWithClient";
import { UPDATE_EVENT } from "../AsyncStore";
import { getChildOrder, validOrder } from "./childOrder";
import { type MatrixDispatcher } from "../../dispatcher/dispatcher.ts";
import RoomListStoreV3 from "../room-list-v3/RoomListStoreV3";
import { UnjoinedChannelsStore, UnjoinedChannelsStoreEvent } from "./UnjoinedChannelsStore";
import SettingsStore from "../../settings/SettingsStore";
import DMRoomMap from "../../utils/DMRoomMap";
import { SpaceNotificationState } from "../notifications/SpaceNotificationState";
import { type RoomNotificationState } from "../notifications/RoomNotificationState";
import { RoomNotificationStateStore } from "../notifications/RoomNotificationStateStore";
import { EnhancedMap, mapDiff } from "../../utils/maps";
import { setDiff, setHasDiff } from "../../utils/sets";
import { Action } from "../../dispatcher/actions";
import { arrayHasDiff, arrayHasOrderChange, filterBoolean } from "../../utils/arrays";
import { reorderLexicographically } from "../../utils/stringOrderField";
import { type SettingUpdatedPayload } from "../../dispatcher/payloads/SettingUpdatedPayload";
import {
    isMetaSpace,
    type ISuggestedRoom,
    MetaSpace,
    type SpaceKey,
    UPDATE_HOME_BEHAVIOUR,
    UPDATE_INVITED_SPACES,
    UPDATE_SELECTED_SPACE,
    UPDATE_SUGGESTED_ROOMS,
    UPDATE_TOP_LEVEL_SPACES,
} from ".";
import { getCachedRoomIdForAlias } from "../../RoomAliasCache";
import { EffectiveMembership, getEffectiveMembership } from "../../utils/membership";
import {
    flattenSpaceHierarchyWithCache,
    type SpaceEntityMap,
    type SpaceDescendantMap,
    flattenSpaceHierarchy,
} from "./flattenSpaceHierarchy";
import { PosthogAnalytics } from "../../PosthogAnalytics";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type ViewHomePagePayload } from "../../dispatcher/payloads/ViewHomePagePayload";
import { type SwitchSpacePayload } from "../../dispatcher/payloads/SwitchSpacePayload";
import { type AfterLeaveRoomPayload } from "../../dispatcher/payloads/AfterLeaveRoomPayload";
import { type SDKContextClass } from "../../contexts/SDKContextClass";
import { ModuleApi } from "../../modules/Api.ts";
import { deferRoomEntryWork } from "../../performance/RoomEntryReady";
import { SPACE_CHILD_JOINABLE_FIELD } from "./joinableChild";
import { SpaceChildRepair } from "./SpaceChildRepair";

const ACTIVE_SPACE_LS_KEY = "mx_active_space";

const metaSpaceOrder: MetaSpace[] = [MetaSpace.Home, MetaSpace.Orphans, MetaSpace.VideoRooms];

const MAX_SUGGESTED_ROOMS = 20;
/** How long a just-joined server waits for a channel to open before staying on its overview. */
const LAND_IN_SPACE_TIMEOUT_MS = 20_000;

const getSpaceContextKey = (space: SpaceKey): string => `mx_space_context_${space}`;

const partitionSpacesAndRooms = (arr: Room[]): [Room[], Room[]] => {
    // [spaces, rooms]
    return arr.reduce<[Room[], Room[]]>(
        (result, room: Room) => {
            result[room.isSpaceRoom() ? 0 : 1].push(room);
            return result;
        },
        [[], []],
    );
};

export { getChildOrder } from "./childOrder";

type SpaceStoreActions =
    | SettingUpdatedPayload
    | ViewRoomPayload
    | ViewHomePagePayload
    | SwitchSpacePayload
    | AfterLeaveRoomPayload;

/**
 * Whether Home shows every room. The desktop shell keeps Home to direct messages and conversations outside any
 * server, as Discord does, so a server's channels only ever show in that server.
 */
function readAllRoomsInHome(): boolean {
    return SettingsStore.getValue("Spaces.allRoomsInHome") && !SettingsStore.getValue("feature_desktop_shell");
}

export default class SpaceStore extends AsyncStoreWithClient<EmptyObject> {
    // The spaces representing the roots of the various tree-like hierarchies
    private rootSpaces: Room[] = [];
    // Map from room/space ID to set of spaces which list it as a child
    private parentMap = new EnhancedMap<string, Set<string>>();
    // Map from SpaceKey to SpaceNotificationState instance representing that space
    private notificationStateMap = new Map<SpaceKey, SpaceNotificationState>();
    // Map from SpaceKey to Set of room IDs that are direct descendants of that space
    private roomIdsBySpace: SpaceEntityMap = new Map<SpaceKey, Set<string>>(); // won't contain MetaSpace.People
    // Map from space id to Set of space keys that are direct descendants of that space
    // meta spaces do not have descendants
    private childSpacesBySpace: SpaceDescendantMap = new Map<Room["roomId"], Set<Room["roomId"]>>();
    // Map from space id to Set of user IDs that are direct descendants of that space
    private userIdsBySpace: SpaceEntityMap = new Map<Room["roomId"], Set<string>>();
    // cache that stores the aggregated lists of roomIdsBySpace and userIdsBySpace
    // cleared on changes
    private _aggregatedSpaceCache = {
        roomIdsBySpace: new Map<SpaceKey, Set<string>>(),
        userIdsBySpace: new Map<Room["roomId"], Set<string>>(),
    };
    // The space currently selected in the Space Panel
    private _activeSpace: SpaceKey = MetaSpace.Home; // set properly by onReady
    /** Restores Space links that creating a channel left out. */
    private childRepair?: SpaceChildRepair;
    private cancelMemberPreparation?: () => void;
    // The remembered channel opened before it arrived, and what stops following it.
    private followedChannel?: string;
    private stopFollowingRememberedChannel?: () => void;
    /** Stops waiting to open a just-joined server's first channel. */
    private stopLandingInSpace?: () => void;
    // Spaces hidden while the user leaves them.
    private leavingSpaces = new Set<string>();
    private _suggestedRooms: ISuggestedRoom[] = [];
    private _invitedSpaces = new Set<Room>();
    private spaceOrderLocalEchoMap = new Map<string, string | undefined>();
    // The following properties are set by onReady as they live in account_data
    private _allRoomsInHome = false;
    private _enabledMetaSpaces: MetaSpace[] = [];
    /** Whether the feature flag is set for MSC3946 */
    private _msc3946ProcessDynamicPredecessor: boolean = SettingsStore.getValue("feature_dynamic_room_predecessors");
    private _storeReadyDeferred = Promise.withResolvers<void>();
    // Holds on telling everyone about changes to the rooms of every Space, such as while sync applies a batch of
    // rooms; whether rooms changed while held and are not worked out yet; and the Spaces whose change is not told yet.
    private readonly roomUpdateHolds = new Set<object>();
    private roomsStale = false;
    private readonly untoldSpaces = new Set<SpaceKey>();
    // What waits for the holds to end, each to run once.
    private readonly afterHolds = new Set<() => void>();
    private stopHoldingForBatches?: () => void;

    public constructor(
        dispatcher: MatrixDispatcher,
        private readonly sdkContext: SDKContextClass,
    ) {
        super(dispatcher, {});

        SettingsStore.monitorSetting("Spaces.allRoomsInHome", null);
        SettingsStore.monitorSetting("Spaces.enabledMetaSpaces", null);
        SettingsStore.monitorSetting("feature_dynamic_room_predecessors", null);
    }

    /**
     * A promise that resolves when the space store is ready.
     * This happens after an initial hierarchy of spaces and rooms has been computed.
     */
    public get storeReadyPromise(): Promise<void> {
        return this._storeReadyDeferred.promise;
    }

    /**
     * Hold off working out the rooms of every Space as rooms arrive or change membership, and telling everyone, until
     * the returned function is called. Working them out looks at every room, so a batch of rooms, such as a sliding
     * sync response bringing the whole account, is worked out once and told once at the end. Reading the rooms of a
     * Space meanwhile works out what changed first, so it is always current; only the telling waits. Holds can
     * overlap.
     * @returns A function ending the hold. Calling it again does nothing.
     */
    public holdRoomUpdates(): () => void {
        const hold = {};
        this.roomUpdateHolds.add(hold);
        return () => {
            if (!this.roomUpdateHolds.delete(hold)) return;
            if (this.roomUpdateHolds.size > 0) return;
            this.tellHeldRoomUpdates();
            const waiting = [...this.afterHolds];
            this.afterHolds.clear();
            for (const run of waiting) {
                try {
                    run();
                } catch (error) {
                    logger.error("Failed to follow the rooms that were held", error);
                }
            }
        };
    }

    /**
     * Run something that looks at every room: now, or while {@link holdRoomUpdates} holds, once the last hold ends.
     * Looking at every room for each room of a batch would take the square of their number.
     * @param run - Runs once however often it is given while held, so pass the same function each time.
     */
    public whenRoomsApplied(run: () => void): void {
        if (this.roomUpdateHolds.size === 0) run();
        else this.afterHolds.add(run);
    }

    /** Work out the rooms of every Space if rooms changed while held, so they are current, without telling anyone. */
    private refreshHeldRooms(): void {
        if (!this.roomsStale || !this.matrixClient) return;
        for (const key of this.computeRooms()) this.untoldSpaces.add(key);
    }

    /** The holds ended: work out what changed while held, and tell everyone. */
    private tellHeldRoomUpdates(): void {
        if (!this.matrixClient || (!this.roomsStale && this.untoldSpaces.size === 0)) return;
        this.publishRooms(this.roomsStale ? this.computeRooms() : new Set());
    }

    /** Rooms arrived or changed: work out every Space's rooms and tell everyone, now or once the holds end. */
    private onRoomsChanged(): void {
        if (this.roomUpdateHolds.size > 0) {
            this.roomsStale = true;
            return;
        }
        this.onRoomsUpdate();
    }

    /** Tell everyone a Space changed, now or, while held, along with the rest once the holds end. */
    private emitSpaceChange(key: SpaceKey): void {
        if (this.roomUpdateHolds.size > 0) this.untoldSpaces.add(key);
        else this.emit(key);
    }

    public get invitedSpaces(): Room[] {
        return Array.from(this._invitedSpaces);
    }

    public get enabledMetaSpaces(): MetaSpace[] {
        return this._enabledMetaSpaces;
    }

    public get spacePanelSpaces(): Room[] {
        return this.rootSpaces;
    }

    public get activeSpace(): SpaceKey {
        return this._activeSpace;
    }

    public get activeSpaceRoom(): Room | null {
        if (isMetaSpace(this._activeSpace)) return null;
        return this.matrixClient?.getRoom(this._activeSpace) ?? null;
    }

    public get suggestedRooms(): ISuggestedRoom[] {
        return this._suggestedRooms;
    }

    public get allRoomsInHome(): boolean {
        return this._allRoomsInHome;
    }

    public setActiveRoomInSpace(space: SpaceKey): void {
        if (!isMetaSpace(space) && !this.matrixClient?.getRoom(space)?.isSpaceRoom()) return;
        if (space !== this.activeSpace) this.setActiveSpace(space, false);

        let roomId: string | undefined;
        if (space === MetaSpace.Home && this.allRoomsInHome) {
            const rooms = RoomListStoreV3.instance.getSortedRoomsInActiveSpace().sections.flatMap((s) => s.rooms);
            const findRoom = (predicate: (state: RoomNotificationState) => boolean): Room | undefined =>
                rooms.find((room) => predicate(RoomNotificationStateStore.instance.getRoomState(room)));
            // Prefer a room with a mention and fall back to any unread one. The summarised state
            // the badge renders from may lag behind the per-room states, so letting its hasMentions
            // choose a single scan can leave the click doing nothing at all.
            roomId = (findRoom((state) => state.hasMentions) ?? findRoom((state) => state.isUnread))?.roomId;
        } else {
            roomId = this.getNotificationState(space).getFirstRoomWithNotifications();
        }

        if (!!roomId) {
            this.dispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: roomId,
                context_switch: true,
                metricsTrigger: "WebSpacePanelNotificationBadge",
            });
        }
    }

    /**
     * Sets the active space, updates room list filters,
     * optionally switches the user's room back to where they were when they last viewed that space.
     * @param space which space to switch to.
     * @param contextSwitch whether to switch the user's context,
     * should not be done when the space switch is done implicitly due to another event like switching room.
     * @param reopen switch even if the space is already active, to return to it from a page outside any space.
     */
    public setActiveSpace(space: SpaceKey, contextSwitch = true, reopen = false): void {
        if (!space || !this.matrixClient || (space === this.activeSpace && !reopen)) return;

        let cliSpace: Room | null = null;
        if (ModuleApi.instance.extras.spacePanelItems.has(space)) {
            // it's a "space" provided by a module: that's good enough
        } else if (!isMetaSpace(space)) {
            cliSpace = this.matrixClient.getRoom(space);
            if (!cliSpace?.isSpaceRoom()) return;
        } else if (!this.enabledMetaSpaces.includes(space)) {
            return;
        }

        window.localStorage.setItem(ACTIVE_SPACE_LS_KEY, (this._activeSpace = space)); // Update & persist selected space
        this.cancelMemberPreparation?.();
        this.stopFollowingRememberedChannel?.();
        let destinationRoomId =
            this.sdkContext.roomViewStore.getRoomId() ?? this.getLastSelectedRoomIdForSpace(space) ?? undefined;

        let view: ViewRoomPayload | ViewHomePagePayload | undefined;
        if (contextSwitch) {
            // A remembered channel sliding sync has not brought yet still opens: the room view shows it once it
            // arrives, rather than quietly opening another channel.
            const canView = (roomId: string | null): roomId is string =>
                !!roomId &&
                cliSpace?.getMyMembership() !== KnownMembership.Invite &&
                ((this.matrixClient!.getRoom(roomId)?.getMyMembership() === KnownMembership.Join &&
                    this.isRoomInSpace(space, roomId)) ||
                    this.isChannelOnItsWay(space, roomId));
            // view last selected room from space; without one, the desktop shell opens the space's first text
            // channel, so that opening a server lands in a chat rather than the space overview
            const lastRoomId = this.getLastSelectedRoomIdForSpace(space);
            const roomId =
                canView(lastRoomId) || !cliSpace || !SettingsStore.getValue("feature_desktop_shell")
                    ? lastRoomId
                    : this.getFirstTextChannel(cliSpace.roomId);

            // if the space being selected is an invite then always view that invite
            // else if the last viewed room (or first channel) in this space is joined then view that
            // else view space home or home depending on what is being clicked on
            if (canView(roomId)) {
                destinationRoomId = roomId;
                const onItsWay = !this.matrixClient.getRoom(roomId);
                view = {
                    action: Action.ViewRoom,
                    room_id: roomId,
                    context_switch: true,
                    metricsTrigger: "WebSpaceContextSwitch",
                };
                if (onItsWay) this.followRememberedChannel(space, roomId);
            } else if (cliSpace) {
                view = {
                    action: Action.ViewRoom,
                    room_id: space,
                    context_switch: true,
                    metricsTrigger: "WebSpaceContextSwitch",
                };
            } else if (ModuleApi.instance.extras.spacePanelItems.has(space)) {
                // module will handle this
            } else {
                view = {
                    action: Action.ViewHomePage,
                    context_switch: true,
                };
            }
        }

        this.emit(UPDATE_SELECTED_SPACE, this.activeSpace);
        this.emit(UPDATE_SUGGESTED_ROOMS, (this._suggestedRooms = []));
        // With sliding sync, the selected Space's channels are loaded first. Home keeps the last Space's channels.
        this.sdkContext.slidingSyncManager.setActiveSpace(cliSpace?.roomId ?? null);

        if (cliSpace) {
            void this.loadSuggestedRooms(cliSpace);

            // Load all members for the selected space and its subspaces,
            // so we can correctly show DMs we have with members of this space.
            this.cancelMemberPreparation = deferRoomEntryWork(this.matrixClient, destinationRoomId, () => {
                if (this.activeSpace !== space) return;
                if (destinationRoomId && this.sdkContext.roomViewStore.getRoomId() !== destinationRoomId) return;
                this.traverseSpace(
                    space,
                    (roomId) => {
                        void this.sdkContext.memberListStore.ensureMembersLoaded(roomId).catch((error: unknown) => {
                            logger.warn("Unable to load Space members", error);
                        });
                    },
                    false,
                );
            });
        }

        // Last, and at once where nothing asked for earlier still waits: the space's channel then opens in the same step
        // as its channel list is drawn, rather than after it. As in RoomListItemViewModel, the click's own user activity
        // may be overtaken.
        if (view) {
            const { dispatcher } = this;
            dispatcher.dispatch(
                view,
                !dispatcher.isDispatching() && !dispatcher.hasQueuedOtherThan(Action.UserActivity),
            );
        }
    }

    /**
     * Note that someone is likely to switch to a space soon, such as by pointing at its button: the history of the room
     * it opens is fetched in the background.
     * @param space - The space they may switch to.
     */
    public noteIntentToSwitch(space: SpaceKey): void {
        if (space === this.activeSpace) return;
        const roomId = this.getLastSelectedRoomIdForSpace(space);
        if (roomId) this.sdkContext.slidingSyncManager.prefetchRoom(roomId);
    }

    /**
     * Returns the room-id of the last active room in a given space.
     * This is the room that would be opened when you switch to a given space.
     * @param space The space you're interested in.
     * @returns room-id of the room or null if there's no last active room.
     */
    public getLastSelectedRoomIdForSpace(space: SpaceKey): string | null {
        const roomId = window.localStorage.getItem(getSpaceContextKey(space));
        if (!SettingsStore.getValue("feature_desktop_shell") || isMetaSpace(space)) return roomId;
        const room = roomId ? this.matrixClient?.getRoom(roomId) : null;
        if (
            room &&
            !room.isCallRoom() &&
            !room.isElementVideoRoom() &&
            this.isRoomInSpace(space, room.roomId) &&
            room.getMyMembership() === KnownMembership.Join
        )
            return roomId;
        // Sliding sync may not have brought the remembered channel yet. It is kept rather than replaced.
        if (!room && roomId && this.isChannelOnItsWay(space, roomId)) return roomId;
        return this.getFirstTextChannel(space);
    }

    /**
     * Whether a room is a channel of the Space that sliding sync may still bring: the client does not know it yet,
     * and the Space, or a joined Space inside it, lists it as a child.
     */
    private isChannelOnItsWay(space: SpaceKey, roomId: string): boolean {
        if (isMetaSpace(space) || !roomId.startsWith("!")) return false;
        if (!this.sdkContext.slidingSyncManager.mayStillArrive(roomId)) return false;
        const visited = new Set<string>();
        const queue = [space];
        while (queue.length > 0) {
            const spaceId = queue.shift()!;
            if (visited.has(spaceId)) continue;
            visited.add(spaceId);
            const child = this.matrixClient
                ?.getRoom(spaceId)
                ?.currentState.getStateEvents(EventType.SpaceChild, roomId);
            // As in getChildren, a child event without `via` has been removed.
            if (child?.getContent()?.via) return true;
            queue.push(...this.getChildSpaces(spaceId).map((subspace) => subspace.roomId));
        }
        return false;
    }

    /**
     * Note that the user is leaving a room, by any means: a remembered channel being followed is no longer followed,
     * as where they land after is the leave's to decide.
     * @param roomId - The room being left.
     */
    public noteLeavingRoom(roomId: string): void {
        if (roomId === this.followedChannel) this.stopFollowingRememberedChannel?.();
    }

    /**
     * Hide a space the user chose to leave while it and its rooms are being left, moving to the first space if it
     * was open.
     * @param spaceId - The space being left.
     * @returns Shows the space again, once leaving has finished: it then stays hidden only if it was left.
     */
    public hideLeavingSpace(spaceId: string): () => void {
        this.leavingSpaces.add(spaceId);
        this.rebuildSpaceHierarchy();
        if (this._activeSpace === spaceId) this.goToFirstSpace(true);
        return () => {
            if (this.leavingSpaces.delete(spaceId)) this.rebuildSpaceHierarchy();
        };
    }

    /**
     * Open the first text channel of a server the user just joined from its overview, such as by accepting its
     * invitation, as Discord opens a server on a channel. Its channels may not be known yet: the user joins them in
     * the background, and the ones they are not in are looked up. Waits for one for a while, unless the user moves on.
     */
    private landInSpace(spaceId: string): void {
        this.stopLandingInSpace?.();
        const client = this.matrixClient;
        if (!client) return;
        const roomViewStore = this.sdkContext.roomViewStore;
        const land = (): boolean => {
            if (roomViewStore.getRoomId() !== spaceId) return true;
            const joined = this.getFirstTextChannel(spaceId);
            const unjoined = joined
                ? undefined
                : UnjoinedChannelsStore.instance.getChannels(spaceId).find((channel) => channel.kind === "text");
            if (!joined && !unjoined) return false;
            this.dispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: joined ?? unjoined!.roomId,
                // Opening a channel the user is not in joins it, as clicking it in the channel list does.
                auto_join: !joined,
                via_servers: unjoined?.via,
                metricsTrigger: "WebSpaceContextSwitch",
            });
            return true;
        };
        if (land()) return;

        const check = (): void => {
            if (land()) stop();
        };
        const onUnjoinedChannels = (changedSpaceId: string): void => {
            if (changedSpaceId === spaceId) check();
        };
        const timer = setTimeout(() => stop(), LAND_IN_SPACE_TIMEOUT_MS);
        const stop = (): void => {
            clearTimeout(timer);
            client.off(RoomEvent.MyMembership, check);
            client.off(RoomStateEvent.Events, check);
            UnjoinedChannelsStore.instance.off(UnjoinedChannelsStoreEvent.Changed, onUnjoinedChannels);
            if (this.stopLandingInSpace === stop) this.stopLandingInSpace = undefined;
        };
        client.on(RoomEvent.MyMembership, check);
        client.on(RoomStateEvent.Events, check);
        UnjoinedChannelsStore.instance.on(UnjoinedChannelsStoreEvent.Changed, onUnjoinedChannels);
        this.stopLandingInSpace = stop;
    }

    /**
     * Follow a remembered channel opened before sliding sync brought it, while it stays open in this Space. If it
     * turns out the user is no longer in it, the channel is forgotten and the Space's first channel opens instead.
     * That can be known late: after the room view gave up waiting, once the lists cover the whole account, or once
     * saved rooms are checked against the server after a restart. Following ends once the channel is joined and the
     * server has sent it on this connection.
     */
    private followRememberedChannel(space: string, roomId: string): void {
        const client = this.matrixClient;
        if (!client) return;
        const roomViewStore = this.sdkContext.roomViewStore;
        const manager = this.sdkContext.slidingSyncManager;
        // The room view opens it with the next dispatch. Until then, other room view updates are not a move away.
        let opened = false;
        const check = (): void => {
            if (this._activeSpace !== space) return stop();
            if (roomViewStore.getRoomId() !== roomId) {
                if (opened) stop();
                return;
            }
            opened = true;
            const room = client.getRoom(roomId);
            if (!room) {
                if (!manager.mayStillArrive(roomId)) gone();
                return;
            }
            // The user's own member event, or the server's list of joined rooms after a restart, decides. The SDK
            // reports "leave" for a room it has no membership for yet, so that alone does not.
            const userId = client.getUserId();
            const membership = userId
                ? room.currentState.getStateEvents(EventType.RoomMember, userId)?.getContent().membership
                : undefined;
            if (membership === KnownMembership.Leave || membership === KnownMembership.Ban) return gone();
            if (manager.wasLeftWhileAway(roomId)) return gone();
            if (room.getMyMembership() === KnownMembership.Join && manager.hasLiveData(roomId)) stop();
        };
        const onMembership = (room: Room): void => {
            if (room.roomId === roomId) check();
        };
        const stopArrivals = manager.onArrivalChange(check);
        const stop = (): void => {
            roomViewStore.off(UPDATE_EVENT, check);
            client.off(ClientEvent.Room, onMembership);
            client.off(RoomEvent.MyMembership, onMembership);
            stopArrivals();
            if (this.stopFollowingRememberedChannel === stop) {
                this.stopFollowingRememberedChannel = undefined;
                this.followedChannel = undefined;
            }
        };
        const gone = (): void => {
            stop();
            logger.info(`Space ${space} no longer has its remembered channel ${roomId}`);
            window.localStorage.removeItem(getSpaceContextKey(space));
            this.dispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                // Sliding sync marks the rooms it sends as joined, so the channel itself is passed over.
                room_id: this.getFirstTextChannel(space, roomId) ?? space,
                context_switch: true,
                metricsTrigger: "WebSpaceContextSwitch",
            });
        };
        this.stopFollowingRememberedChannel?.();
        this.stopFollowingRememberedChannel = stop;
        this.followedChannel = roomId;
        roomViewStore.on(UPDATE_EVENT, check);
        client.on(ClientEvent.Room, onMembership);
        client.on(RoomEvent.MyMembership, onMembership);
    }

    private async loadSuggestedRooms(space: Room): Promise<void> {
        const suggestedRooms = await this.fetchSuggestedRooms(space);
        if (this._activeSpace === space.roomId) {
            this._suggestedRooms = suggestedRooms;
            this.emit(UPDATE_SUGGESTED_ROOMS, this._suggestedRooms);
        }
    }

    public fetchSuggestedRooms = async (space: Room, limit = MAX_SUGGESTED_ROOMS): Promise<ISuggestedRoom[]> => {
        try {
            const { rooms } = await this.matrixClient!.getRoomHierarchy(space.roomId, limit, 1, true);

            const viaMap = new EnhancedMap<string, Set<string>>();
            rooms.forEach((room) => {
                room.children_state.forEach((ev) => {
                    if (ev.type === EventType.SpaceChild && ev.content.via?.length) {
                        ev.content.via.forEach((via) => {
                            viaMap.getOrCreate(ev.state_key, new Set()).add(via);
                        });
                    }
                });
            });

            return rooms
                .filter((roomInfo) => {
                    return (
                        roomInfo.room_type !== RoomType.Space &&
                        this.matrixClient?.getRoom(roomInfo.room_id)?.getMyMembership() !== KnownMembership.Join
                    );
                })
                .map((roomInfo) => ({
                    ...roomInfo,
                    viaServers: Array.from(viaMap.get(roomInfo.room_id) || []),
                }));
        } catch (e) {
            logger.error(e);
        }
        return [];
    };

    /**
     * Add a room to a Space.
     * @param joinable - whether every member of the Space can join the room, when known: their clients then join a
     *     new channel without asking the server about it first.
     */
    public addRoomToSpace(
        space: Room,
        roomId: string,
        via: string[],
        suggested = false,
        joinable?: boolean,
    ): Promise<ISendEventResponse> {
        return this.matrixClient!.sendStateEvent(
            space.roomId,
            EventType.SpaceChild,
            {
                via,
                suggested,
                ...(joinable === undefined ? {} : { [SPACE_CHILD_JOINABLE_FIELD]: joinable }),
            },
            roomId,
        );
    }

    public getChildren(spaceId: string): Room[] {
        const room = this.matrixClient?.getRoom(spaceId);
        const childEvents = room?.currentState
            .getStateEvents(EventType.SpaceChild)
            .filter((ev) => ev.getContent()?.via);
        return (
            sortBy(childEvents, (ev) => {
                // Sorting compares the keys as strings, so each is made one once rather than for every comparison.
                return String(getChildOrder(ev.getContent().order, ev.getTs(), ev.getStateKey()!));
            })
                .map((ev) => {
                    const history = this.matrixClient!.getRoomUpgradeHistory(
                        ev.getStateKey()!,
                        true,
                        this._msc3946ProcessDynamicPredecessor,
                    );
                    return history[history.length - 1];
                })
                .filter((room) => {
                    return (
                        room?.getMyMembership() === KnownMembership.Join ||
                        room?.getMyMembership() === KnownMembership.Invite
                    );
                }) || []
        );
    }

    public getChildRooms(spaceId: string): Room[] {
        return this.getChildren(spaceId).filter((r) => !r.isSpaceRoom());
    }

    /**
     * The first joined room of a space, in the space's own order, that is a chat rather than a call.
     * @param except - A room to pass over, such as a channel the user turned out to have left.
     */
    private getFirstTextChannel(spaceId: string, except?: string): string | null {
        const channel = this.getChildRooms(spaceId).find(
            (room) =>
                room.roomId !== except &&
                room.getMyMembership() === KnownMembership.Join &&
                !room.isCallRoom() &&
                !room.isElementVideoRoom(),
        );
        return channel?.roomId ?? null;
    }

    public getChildSpaces(spaceId: string): Room[] {
        // don't show invited subspaces as they surface at the top level for better visibility
        return this.getChildren(spaceId).filter((r) => r.isSpaceRoom() && r.getMyMembership() === KnownMembership.Join);
    }

    public getParents(roomId: string, canonicalOnly = false): Room[] {
        if (!this.matrixClient) return [];
        const userId = this.matrixClient.getSafeUserId();
        const room = this.matrixClient.getRoom(roomId);
        const events = room?.currentState.getStateEvents(EventType.SpaceParent) ?? [];
        return filterBoolean(
            events.map((ev) => {
                const content = ev.getContent();
                if (!Array.isArray(content.via) || (canonicalOnly && !content.canonical)) {
                    return; // skip
                }

                // only respect the relationship if the sender has sufficient permissions in the parent to set
                // child relations, as per MSC1772.
                // https://github.com/matrix-org/matrix-doc/blob/main/proposals/1772-groups-as-rooms.md#relationship-between-rooms-and-spaces
                const parent = this.matrixClient?.getRoom(ev.getStateKey());
                const relation = parent?.currentState.getStateEvents(EventType.SpaceChild, roomId);
                if (
                    !parent?.currentState.maySendStateEvent(EventType.SpaceChild, userId) ||
                    // also skip this relation if the parent had this child added but then since removed it
                    (relation && !Array.isArray(relation.getContent().via))
                ) {
                    return; // skip
                }

                return parent;
            }),
        );
    }

    public getCanonicalParent(roomId: string): Room | null {
        const parents = this.getParents(roomId, true);
        return sortBy(parents, (r) => r.roomId)?.[0] || null;
    }

    public getKnownParents(roomId: string, includeAncestors?: boolean): Set<string> {
        this.refreshHeldRooms();
        if (includeAncestors) {
            return flattenSpaceHierarchy(this.parentMap, this.parentMap, roomId);
        }
        return this.parentMap.get(roomId) || new Set();
    }

    /**
     * Whether a room is in a Space.
     * @param space - The Space.
     * @param roomId - The room.
     * @param includeDescendantSpaces - Whether the rooms of the Space's sub-Spaces count.
     * @param asLastWorkedOut - Read the rooms of each Space as last worked out, without working out rooms that
     *   changed while updates are held. For readers told when a Space changes, such as the room list checking each
     *   room as it arrives, which would otherwise work out every Space again for each room of a batch.
     */
    public isRoomInSpace(
        space: SpaceKey,
        roomId: string,
        includeDescendantSpaces = true,
        asLastWorkedOut = false,
    ): boolean {
        if (!asLastWorkedOut) this.refreshHeldRooms();
        if (space === MetaSpace.Home && this.allRoomsInHome) {
            return true;
        }
        if (space === MetaSpace.VideoRooms) {
            return !!this.matrixClient?.getRoom(roomId)?.isCallRoom();
        }
        if (this.spaceFilteredRoomIds(space, includeDescendantSpaces)?.has(roomId)) {
            return true;
        }

        const dmPartner = DMRoomMap.shared().getUserIdForRoomId(roomId);
        if (!dmPartner) {
            return false;
        }
        // beyond this point we know this is a DM

        if (space === MetaSpace.Home) {
            // these spaces contain all DMs
            return true;
        }

        return false;
    }

    // get all rooms in a space
    // including descendant spaces
    public getSpaceFilteredRoomIds = (
        space: SpaceKey,
        includeDescendantSpaces = true,
        useCache = true,
    ): Set<string> => {
        this.refreshHeldRooms();
        return this.spaceFilteredRoomIds(space, includeDescendantSpaces, useCache);
    };

    private spaceFilteredRoomIds = (space: SpaceKey, includeDescendantSpaces = true, useCache = true): Set<string> => {
        if (space === MetaSpace.Home && this.allRoomsInHome) {
            return new Set(
                this.matrixClient!.getVisibleRooms(this._msc3946ProcessDynamicPredecessor).map((r) => r.roomId),
            );
        }

        // meta spaces never have descendants
        // and the aggregate cache is not managed for meta spaces
        if (!includeDescendantSpaces || isMetaSpace(space)) {
            return this.roomIdsBySpace.get(space) || new Set();
        }

        return this.getAggregatedRoomIdsBySpace(this.roomIdsBySpace, this.childSpacesBySpace, space, useCache);
    };

    public getSpaceFilteredUserIds = (
        space: SpaceKey,
        includeDescendantSpaces = true,
        useCache = true,
    ): Set<string> | undefined => {
        this.refreshHeldRooms();
        if (space === MetaSpace.Home && this.allRoomsInHome) {
            return undefined;
        }
        if (isMetaSpace(space)) {
            return undefined;
        }

        // meta spaces never have descendants
        // and the aggregate cache is not managed for meta spaces
        if (!includeDescendantSpaces || isMetaSpace(space)) {
            return this.userIdsBySpace.get(space) || new Set();
        }

        return this.getAggregatedUserIdsBySpace(this.userIdsBySpace, this.childSpacesBySpace, space, useCache);
    };

    private getAggregatedRoomIdsBySpace = flattenSpaceHierarchyWithCache(this._aggregatedSpaceCache.roomIdsBySpace);
    private getAggregatedUserIdsBySpace = flattenSpaceHierarchyWithCache(this._aggregatedSpaceCache.userIdsBySpace);

    private markTreeChildren = (rootSpace: Room, unseen: Set<Room>): void => {
        const stack = [rootSpace];
        while (stack.length) {
            const space = stack.pop()!;
            unseen.delete(space);
            this.getChildSpaces(space.roomId).forEach((space) => {
                if (unseen.has(space)) {
                    stack.push(space);
                }
            });
        }
    };

    private findRootSpaces = (joinedSpaces: Room[]): Room[] => {
        // exclude invited spaces from unseenChildren as they will be forcibly shown at the top level of the treeview
        const unseenSpaces = new Set(joinedSpaces);

        joinedSpaces.forEach((space) => {
            this.getChildSpaces(space.roomId).forEach((subspace) => {
                unseenSpaces.delete(subspace);
            });
        });

        // Consider any spaces remaining in unseenSpaces as root,
        // given they are not children of any known spaces.
        // The hierarchy from these roots may not yet be exhaustive due to the possibility of full-cycles.
        const rootSpaces = Array.from(unseenSpaces);

        // Next we need to determine the roots of any remaining full-cycles.
        // We sort spaces by room ID to force the cycle breaking to be deterministic.
        const detachedNodes = new Set<Room>(sortBy(joinedSpaces, (space) => space.roomId));

        // Mark any nodes which are children of our existing root spaces as attached.
        rootSpaces.forEach((rootSpace) => {
            this.markTreeChildren(rootSpace, detachedNodes);
        });

        // Handle spaces forming fully cyclical relationships.
        // In order, assume each remaining detachedNode is a root unless it has already
        // been claimed as the child of prior detached node.
        // Work from a copy of the detachedNodes set as it will be mutated as part of this operation.
        // TODO consider sorting by number of in-refs to favour nodes with fewer parents.
        Array.from(detachedNodes).forEach((detachedNode) => {
            if (!detachedNodes.has(detachedNode)) return; // already claimed, skip
            // declare this detached node a new root, find its children, without ever looping back to it
            rootSpaces.push(detachedNode); // consider this node a new root space
            this.markTreeChildren(detachedNode, detachedNodes); // declare this node and its children attached
        });

        return rootSpaces;
    };

    private rebuildSpaceHierarchy = (): void => {
        if (!this.matrixClient) return;
        const visibleSpaces = this.matrixClient
            .getVisibleRooms(this._msc3946ProcessDynamicPredecessor)
            .filter((r) => r.isSpaceRoom() && !this.leavingSpaces.has(r.roomId));
        const [joinedSpaces, invitedSpaces] = visibleSpaces.reduce(
            ([joined, invited], s) => {
                switch (getEffectiveMembership(s.getMyMembership())) {
                    case EffectiveMembership.Join:
                        joined.push(s);
                        break;
                    case EffectiveMembership.Invite:
                        invited.push(s);
                        break;
                }
                return [joined, invited];
            },
            [[], []] as [Room[], Room[]],
        );

        const rootSpaces = this.findRootSpaces(joinedSpaces);
        const oldRootSpaces = this.rootSpaces;
        this.rootSpaces = this.sortRootSpaces(rootSpaces);

        this.onRoomsUpdate();

        if (arrayHasOrderChange(oldRootSpaces, this.rootSpaces)) {
            this.emit(UPDATE_TOP_LEVEL_SPACES, this.spacePanelSpaces, this.enabledMetaSpaces);
        }

        const oldInvitedSpaces = this._invitedSpaces;
        this._invitedSpaces = new Set(this.sortRootSpaces(invitedSpaces));
        if (setHasDiff(oldInvitedSpaces, this._invitedSpaces)) {
            this.emit(UPDATE_INVITED_SPACES, this.invitedSpaces);
        }
    };

    private rebuildParentMap = (): void => {
        if (!this.matrixClient) return;
        const joinedSpaces = this.matrixClient.getVisibleRooms(this._msc3946ProcessDynamicPredecessor).filter((r) => {
            return r.isSpaceRoom() && r.getMyMembership() === KnownMembership.Join;
        });

        this.parentMap = new EnhancedMap<string, Set<string>>();
        joinedSpaces.forEach((space) => {
            const children = this.getChildren(space.roomId);
            children.forEach((child) => {
                this.parentMap.getOrCreate(child.roomId, new Set()).add(space.roomId);
            });
        });
        if (SettingsStore.getValue("feature_desktop_shell")) {
            // A server also lists the rooms that name it as their parent, so in the desktop shell those are its
            // channels too, and Home leaves them to it.
            const joinedSpaceIds = new Set(joinedSpaces.map((space) => space.roomId));
            for (const room of this.matrixClient.getVisibleRooms(this._msc3946ProcessDynamicPredecessor)) {
                if (room.isSpaceRoom()) continue;
                for (const parent of this.getParents(room.roomId)) {
                    if (joinedSpaceIds.has(parent.roomId)) {
                        this.parentMap.getOrCreate(room.roomId, new Set()).add(parent.roomId);
                    }
                }
            }
        }

        PosthogAnalytics.instance.setProperty("numSpaces", joinedSpaces.length);
    };

    private rebuildHomeSpace = (switchIfNeeded = true): void => {
        if (this.allRoomsInHome) {
            // this is a special-case to not have to maintain a set of all rooms
            this.roomIdsBySpace.delete(MetaSpace.Home);
        } else {
            const rooms = new Set(
                this.matrixClient!.getVisibleRooms(this._msc3946ProcessDynamicPredecessor)
                    .filter(this.showInHomeSpace)
                    .map((r) => r.roomId),
            );
            this.roomIdsBySpace.set(MetaSpace.Home, rooms);
        }

        if (switchIfNeeded && this.activeSpace === MetaSpace.Home) {
            this.switchSpaceIfNeeded();
        }
    };

    private rebuildMetaSpaces = (switchIfNeeded = true): void => {
        if (!this.matrixClient) return;
        const enabledMetaSpaces = new Set(this.enabledMetaSpaces);
        const visibleRooms = this.matrixClient.getVisibleRooms(this._msc3946ProcessDynamicPredecessor);

        if (enabledMetaSpaces.has(MetaSpace.Home)) {
            this.rebuildHomeSpace(switchIfNeeded);
        } else {
            this.roomIdsBySpace.delete(MetaSpace.Home);
        }

        // The People metaspace doesn't need maintaining

        // Populate the orphans space if the Home space is enabled as it is a superset of it.
        // Home is effectively a super set of People + Orphans with the addition of having all invites too.
        if (enabledMetaSpaces.has(MetaSpace.Orphans) || enabledMetaSpaces.has(MetaSpace.Home)) {
            const orphans = visibleRooms.filter((r) => {
                // filter out DMs and rooms with >0 parents
                return !this.parentMap.get(r.roomId)?.size && !DMRoomMap.shared().getUserIdForRoomId(r.roomId);
            });
            this.roomIdsBySpace.set(MetaSpace.Orphans, new Set(orphans.map((r) => r.roomId)));
        }

        if (switchIfNeeded && isMetaSpace(this.activeSpace)) {
            this.switchSpaceIfNeeded();
        }
    };

    private updateNotificationStates = (spaces?: SpaceKey[]): void => {
        if (!this.matrixClient) return;
        const enabledMetaSpaces = new Set(this.enabledMetaSpaces);
        const visibleRooms = this.matrixClient.getVisibleRooms(this._msc3946ProcessDynamicPredecessor);

        let dmBadgeSpace: MetaSpace | undefined;
        // only show badges on home
        if (enabledMetaSpaces.has(MetaSpace.Home)) {
            dmBadgeSpace = MetaSpace.Home;
        }

        if (!spaces) {
            spaces = [...this.roomIdsBySpace.keys()];
            if (enabledMetaSpaces.has(MetaSpace.Home) && !this.allRoomsInHome) {
                spaces.push(MetaSpace.Home);
            }
        }

        spaces.forEach((s) => {
            if (this.allRoomsInHome && s === MetaSpace.Home) return; // we'll be using the global notification state, skip

            const flattenedRoomsForSpace = this.getSpaceFilteredRoomIds(s, true);

            // Update NotificationStates
            this.getNotificationState(s).setRooms(
                visibleRooms.filter((room) => {
                    if (room.isSpaceRoom() || !flattenedRoomsForSpace.has(room.roomId)) return false;

                    if (dmBadgeSpace && DMRoomMap.shared().getUserIdForRoomId(room.roomId)) {
                        return s === dmBadgeSpace;
                    }

                    return true;
                }),
            );
        });
    };

    private showInHomeSpace = (room: Room): boolean => {
        if (this.allRoomsInHome) return true;
        if (room.isSpaceRoom()) return false;
        return (
            !this.parentMap.get(room.roomId)?.size || // put all orphaned rooms in the Home Space
            !!DMRoomMap.shared().getUserIdForRoomId(room.roomId) || // put all DMs in the Home Space
            // put all invites in the Home Space, except in the desktop shell: there an invitation to a server's
            // channel waits in that server, as Home only holds conversations outside servers
            (room.getMyMembership() === KnownMembership.Invite && !SettingsStore.getValue("feature_desktop_shell"))
        );
    };

    private static isInSpace(member?: RoomMember | null): boolean {
        return member?.membership === KnownMembership.Join || member?.membership === KnownMembership.Invite;
    }

    // Method for resolving the impact of a single user's membership change in the given Space and its hierarchy
    private onMemberUpdate = (space: Room, userId: string): void => {
        this.refreshHeldRooms();
        const inSpace = SpaceStore.isInSpace(space.getMember(userId));

        if (inSpace) {
            this.userIdsBySpace.get(space.roomId)?.add(userId);
        } else {
            this.userIdsBySpace.get(space.roomId)?.delete(userId);
        }

        // bust cache
        this._aggregatedSpaceCache.userIdsBySpace.clear();

        const affectedParentSpaceIds = this.getKnownParents(space.roomId, true);
        this.emit(space.roomId);
        affectedParentSpaceIds.forEach((spaceId) => this.emit(spaceId));

        if (!inSpace) {
            // switch space if the DM is no longer considered part of the space
            this.switchSpaceIfNeeded();
        }
    };

    private onRoomsUpdate = (): void => {
        if (!this.matrixClient) return;
        this.publishRooms(this.computeRooms());
    };

    /**
     * Work out the rooms, members and sub-Spaces of every Space again, rooms changed while held included, without
     * telling anyone.
     * @returns The Spaces that changed, with their parents.
     */
    private computeRooms(): Set<SpaceKey> {
        this.roomsStale = false;
        if (!this.matrixClient) return new Set();
        const visibleRooms = this.matrixClient.getVisibleRooms(this._msc3946ProcessDynamicPredecessor);

        const prevRoomsBySpace = this.roomIdsBySpace;
        const prevUsersBySpace = this.userIdsBySpace;
        const prevChildSpacesBySpace = this.childSpacesBySpace;

        this.roomIdsBySpace = new Map();
        this.userIdsBySpace = new Map();
        this.childSpacesBySpace = new Map();

        this.rebuildParentMap();
        // mutates this.roomIdsBySpace. Switching away from a meta space waits until everything is worked out.
        this.rebuildMetaSpaces(false);

        const hiddenChildren = new EnhancedMap<string, Set<string>>();
        visibleRooms.forEach((room) => {
            if (!([KnownMembership.Join, KnownMembership.Invite] as Array<string>).includes(room.getMyMembership()))
                return;
            this.getParents(room.roomId).forEach((parent) => {
                hiddenChildren.getOrCreate(parent.roomId, new Set()).add(room.roomId);
            });
        });

        this.rootSpaces.forEach((s) => {
            // traverse each space tree in DFS to build up the supersets as you go up,
            // reusing results from like subtrees.
            const traverseSpace = (
                spaceId: string,
                parentPath: Set<string>,
            ): [Set<string>, Set<string>] | undefined => {
                if (parentPath.has(spaceId)) return; // prevent cycles
                // reuse existing results if multiple similar branches exist
                if (this.roomIdsBySpace.has(spaceId) && this.userIdsBySpace.has(spaceId)) {
                    return [this.roomIdsBySpace.get(spaceId)!, this.userIdsBySpace.get(spaceId)!];
                }

                const [childSpaces, childRooms] = partitionSpacesAndRooms(this.getChildren(spaceId));

                this.childSpacesBySpace.set(spaceId, new Set(childSpaces.map((space) => space.roomId)));

                const roomIds = new Set(childRooms.map((r) => r.roomId));

                const space = this.matrixClient?.getRoom(spaceId);
                const userIds = new Set(
                    space
                        ?.getMembers()
                        .filter((m) => {
                            return m.membership === KnownMembership.Join || m.membership === KnownMembership.Invite;
                        })
                        .map((m) => m.userId),
                );

                const newPath = new Set(parentPath).add(spaceId);

                childSpaces.forEach((childSpace) => {
                    traverseSpace(childSpace.roomId, newPath);
                });
                hiddenChildren.get(spaceId)?.forEach((roomId) => {
                    roomIds.add(roomId);
                });

                // Expand room IDs to all known versions of the given rooms
                const expandedRoomIds = new Set(
                    Array.from(roomIds).flatMap((roomId) => {
                        return this.matrixClient!.getRoomUpgradeHistory(
                            roomId,
                            true,
                            this._msc3946ProcessDynamicPredecessor,
                        ).map((r) => r.roomId);
                    }),
                );

                this.roomIdsBySpace.set(spaceId, expandedRoomIds);

                this.userIdsBySpace.set(spaceId, userIds);
                return [expandedRoomIds, userIds];
            };

            traverseSpace(s.roomId, new Set());
        });

        const roomDiff = mapDiff(prevRoomsBySpace, this.roomIdsBySpace);
        const userDiff = mapDiff(prevUsersBySpace, this.userIdsBySpace);
        const spaceDiff = mapDiff(prevChildSpacesBySpace, this.childSpacesBySpace);
        // filter out keys which changed by reference only by checking whether the sets differ
        const roomsChanged = roomDiff.changed.filter((k) => {
            return setHasDiff(prevRoomsBySpace.get(k)!, this.roomIdsBySpace.get(k)!);
        });
        const usersChanged = userDiff.changed.filter((k) => {
            return setHasDiff(prevUsersBySpace.get(k)!, this.userIdsBySpace.get(k)!);
        });
        const spacesChanged = spaceDiff.changed.filter((k) => {
            return setHasDiff(prevChildSpacesBySpace.get(k)!, this.childSpacesBySpace.get(k)!);
        });

        const changeSet = new Set([
            ...roomDiff.added,
            ...userDiff.added,
            ...spaceDiff.added,
            ...roomDiff.removed,
            ...userDiff.removed,
            ...spaceDiff.removed,
            ...roomsChanged,
            ...usersChanged,
            ...spacesChanged,
        ]);

        const affectedParents = Array.from(changeSet).flatMap((changedId) => [
            ...this.getKnownParents(changedId, true),
        ]);
        affectedParents.forEach((parentId) => changeSet.add(parentId));
        // bust aggregate cache
        this._aggregatedSpaceCache.roomIdsBySpace.clear();
        this._aggregatedSpaceCache.userIdsBySpace.clear();
        return changeSet;
    }

    /** Tell everyone which Spaces changed, along with those that changed while held and were not told yet. */
    private publishRooms(changeSet: Set<SpaceKey>): void {
        for (const key of this.untoldSpaces) changeSet.add(key);
        this.untoldSpaces.clear();

        // The room being viewed may no longer be in the meta space shown, as working out the meta spaces found.
        if (isMetaSpace(this.activeSpace)) {
            this.switchSpaceIfNeeded();
        }

        changeSet.forEach((k) => {
            this.emit(k);
        });

        if (changeSet.has(this.activeSpace)) {
            this.switchSpaceIfNeeded();
        }

        this.updateNotificationStates([...changeSet]);
    }

    private switchSpaceIfNeeded = (roomId = this.sdkContext.roomViewStore.getRoomId()): void => {
        if (!roomId) return;
        if (!this.isRoomInSpace(this.activeSpace, roomId) && !this.matrixClient?.getRoom(roomId)?.isSpaceRoom()) {
            this.switchToRelatedSpace(roomId);
        }
    };

    private switchToRelatedSpace = (roomId: string): void => {
        if (this.suggestedRooms.find((r) => r.room_id === roomId)) return;

        // try to find the canonical parent first
        let parent: SpaceKey | undefined = this.getCanonicalParent(roomId)?.roomId;

        // otherwise, try to find a root space which contains this room
        if (!parent) {
            parent = this.rootSpaces.find((s) => this.isRoomInSpace(s.roomId, roomId))?.roomId;
        }

        // otherwise, try to find a metaspace which contains this room
        if (!parent) {
            // search meta spaces in reverse as Home is the first and least specific one
            parent = [...this.enabledMetaSpaces].reverse().find((s) => this.isRoomInSpace(s, roomId));
        }

        // don't trigger a context switch when we are switching a space to match the chosen room
        if (parent) {
            this.setActiveSpace(parent, false);
        } else {
            this.goToFirstSpace();
        }
    };

    private onRoom = (room: Room, newMembership?: string, oldMembership?: string): void => {
        const roomMembership = room.getMyMembership();
        if (!roomMembership) {
            // room is still being baked in the js-sdk, we'll process it at Room.myMembership instead
            return;
        }
        const membership = newMembership || roomMembership;
        // A Space arriving after its channels lets their missing links be checked.
        if (room.isSpaceRoom()) this.childRepair?.checkAll();
        else this.childRepair?.check(room);

        if (!room.isSpaceRoom()) {
            this.onRoomsChanged();

            if (membership === KnownMembership.Join) {
                // the user just joined a room, remove it from the suggested list if it was there
                const numSuggestedRooms = this._suggestedRooms.length;
                this._suggestedRooms = this._suggestedRooms.filter((r) => r.room_id !== room.roomId);
                if (numSuggestedRooms !== this._suggestedRooms.length) {
                    this.emit(UPDATE_SUGGESTED_ROOMS, this._suggestedRooms);
                    // If the suggested room was present in the list then we know we don't need to switch space
                    return;
                }

                // if the room currently being viewed was just joined then switch to its related space
                if (
                    newMembership === KnownMembership.Join &&
                    room.roomId === this.sdkContext.roomViewStore.getRoomId()
                ) {
                    this.switchSpaceIfNeeded(room.roomId);
                }
            }
            return;
        }

        // Space
        if (membership === KnownMembership.Invite) {
            const len = this._invitedSpaces.size;
            this._invitedSpaces.add(room);
            if (len !== this._invitedSpaces.size) {
                this.emit(UPDATE_INVITED_SPACES, this.invitedSpaces);
            }
        } else if (oldMembership === KnownMembership.Invite && membership !== KnownMembership.Join) {
            if (this._invitedSpaces.delete(room)) {
                this.emit(UPDATE_INVITED_SPACES, this.invitedSpaces);
            }
        } else {
            this.rebuildSpaceHierarchy();
            // fire off updates to all parent listeners
            this.parentMap.get(room.roomId)?.forEach((parentId) => {
                this.emit(parentId);
            });
            this.emit(room.roomId);
        }

        if (membership === KnownMembership.Join && room.roomId === this.sdkContext.roomViewStore.getRoomId()) {
            // if the user was looking at the space and then joined: select that space
            this.setActiveSpace(room.roomId, false);
            if (oldMembership !== KnownMembership.Join && SettingsStore.getValue("feature_desktop_shell")) {
                this.landInSpace(room.roomId);
            }
        } else if (membership === KnownMembership.Leave && room.roomId === this.activeSpace) {
            // user's active space has gone away, go back to home
            this.goToFirstSpace(true);
        }
    };

    private notifyIfOrderChanged(): void {
        const rootSpaces = this.sortRootSpaces(this.rootSpaces);
        if (arrayHasOrderChange(this.rootSpaces, rootSpaces)) {
            this.rootSpaces = rootSpaces;
            this.emit(UPDATE_TOP_LEVEL_SPACES, this.spacePanelSpaces, this.enabledMetaSpaces);
        }
    }

    private onRoomState = (ev: MatrixEvent): void => {
        const room = this.matrixClient?.getRoom(ev.getRoomId());

        if (!this.matrixClient || !room) return;

        switch (ev.getType()) {
            case EventType.SpaceChild: {
                const target = this.matrixClient.getRoom(ev.getStateKey());
                if (target) this.childRepair?.check(target);

                if (room.isSpaceRoom()) {
                    if (target?.isSpaceRoom()) {
                        this.rebuildSpaceHierarchy();
                        this.emit(target.roomId);
                    } else {
                        this.onRoomsChanged();
                    }
                    this.emitSpaceChange(room.roomId);
                }

                if (
                    room.roomId === this.activeSpace && // current space
                    target?.getMyMembership() !== KnownMembership.Join && // target not joined
                    ev.getPrevContent().suggested !== ev.getContent().suggested // suggested flag changed
                ) {
                    void this.loadSuggestedRooms(room);
                }

                break;
            }

            case EventType.SpaceParent:
                this.childRepair?.check(room);
                // TODO rebuild the space parent and not the room - check permissions?
                // TODO confirm this after implementing parenting behaviour
                if (room.isSpaceRoom()) {
                    this.rebuildSpaceHierarchy();
                } else {
                    this.onRoomsChanged();
                }
                this.emitSpaceChange(room.roomId);
                break;

            case EventType.RoomPowerLevels:
                if (room.isSpaceRoom()) {
                    this.onRoomsChanged();
                }
                break;
            case EventType.RoomCreate:
                // The room might become a video room. We need to tag it for that videoRooms space.
                this.onRoomsChanged();
                break;
        }
    };

    // listening for m.room.member events in onRoomState above doesn't work as the Member object isn't updated by then
    private onRoomStateMembers = (ev: MatrixEvent): void => {
        const room = this.matrixClient?.getRoom(ev.getRoomId());

        const userId = ev.getStateKey()!;
        if (
            room?.isSpaceRoom() && // only consider space rooms
            DMRoomMap.shared().getDMRoomsForUserId(userId).length > 0 && // only consider members we have a DM with
            ev.getPrevContent().membership !== ev.getContent().membership // only consider when membership changes
        ) {
            this.onMemberUpdate(room, userId);
        }
    };

    private onRoomAccountData = (ev: MatrixEvent, room: Room, lastEv?: MatrixEvent): void => {
        if (room.isSpaceRoom() && ev.getType() === EventType.SpaceOrder) {
            this.spaceOrderLocalEchoMap.delete(room.roomId); // clear any local echo
            const order = ev.getContent()?.order;
            const lastOrder = lastEv?.getContent()?.order;
            if (order !== lastOrder) {
                this.notifyIfOrderChanged();
            }
        }
    };

    private onRoomDmChange(room: Room, isDm: boolean): void {
        this.refreshHeldRooms();
        const enabledMetaSpaces = new Set(this.enabledMetaSpaces);

        if (!this.allRoomsInHome && enabledMetaSpaces.has(MetaSpace.Home)) {
            const homeRooms = this.roomIdsBySpace.get(MetaSpace.Home);
            if (this.showInHomeSpace(room)) {
                homeRooms?.add(room.roomId);
            } else if (!this.roomIdsBySpace.get(MetaSpace.Orphans)?.has(room.roomId)) {
                this.roomIdsBySpace.get(MetaSpace.Home)?.delete(room.roomId);
            }

            this.emit(MetaSpace.Home);
        }

        if (enabledMetaSpaces.has(MetaSpace.Orphans) || enabledMetaSpaces.has(MetaSpace.Home)) {
            if (isDm && this.roomIdsBySpace.get(MetaSpace.Orphans)?.delete(room.roomId)) {
                this.emit(MetaSpace.Orphans);
                this.emit(MetaSpace.Home);
            }
        }
    }

    private onAccountData = (ev: MatrixEvent, prevEv?: MatrixEvent): void => {
        if (ev.getType() === EventType.Direct) {
            const previousRooms = new Set(Object.values(prevEv?.getContent<Record<string, string[]>>() ?? {}).flat());
            const currentRooms = new Set(Object.values(ev.getContent<Record<string, string[]>>()).flat());

            const diff = setDiff(previousRooms, currentRooms);
            [...diff.added, ...diff.removed].forEach((roomId) => {
                const room = this.matrixClient?.getRoom(roomId);
                if (room) {
                    this.onRoomDmChange(room, currentRooms.has(roomId));
                }
            });

            if (diff.removed.length > 0) {
                this.switchSpaceIfNeeded();
            }
        }
    };

    protected async reset(): Promise<void> {
        this.cancelMemberPreparation?.();
        this.stopFollowingRememberedChannel?.();
        this.rootSpaces = [];
        this.parentMap = new EnhancedMap();
        this.notificationStateMap = new Map();
        this.roomIdsBySpace = new Map();
        this.userIdsBySpace = new Map();
        this._aggregatedSpaceCache.roomIdsBySpace.clear();
        this._aggregatedSpaceCache.userIdsBySpace.clear();
        this._activeSpace = MetaSpace.Home; // set properly by onReady
        this._suggestedRooms = [];
        this._invitedSpaces = new Set();
        this._enabledMetaSpaces = [];
        this.roomUpdateHolds.clear();
        this.afterHolds.clear();
        this.roomsStale = false;
        this.untoldSpaces.clear();
    }

    protected async onNotReady(): Promise<void> {
        if (this.matrixClient) {
            this.matrixClient.removeListener(ClientEvent.Room, this.onRoom);
            this.matrixClient.removeListener(RoomEvent.MyMembership, this.onRoom);
            this.matrixClient.removeListener(RoomEvent.AccountData, this.onRoomAccountData);
            this.matrixClient.removeListener(RoomStateEvent.Events, this.onRoomState);
            this.matrixClient.removeListener(RoomStateEvent.Members, this.onRoomStateMembers);
            this.matrixClient.removeListener(ClientEvent.AccountData, this.onAccountData);
        }
        this.stopHoldingForBatches?.();
        this.stopHoldingForBatches = undefined;
        this.childRepair?.stop();
        this.childRepair = undefined;
        await this.reset();
    }

    protected async onReady(): Promise<void> {
        if (!this.matrixClient) return;
        this.matrixClient.on(ClientEvent.Room, this.onRoom);
        this.matrixClient.on(RoomEvent.MyMembership, this.onRoom);
        this.matrixClient.on(RoomEvent.AccountData, this.onRoomAccountData);
        this.matrixClient.on(RoomStateEvent.Events, this.onRoomState);
        this.matrixClient.on(RoomStateEvent.Members, this.onRoomStateMembers);
        this.matrixClient.on(ClientEvent.AccountData, this.onAccountData);
        // Sliding sync brings rooms in batches, such as a response bringing the whole account, or the rooms this
        // device saved: each batch is worked out once it is applied.
        this.stopHoldingForBatches?.();
        this.stopHoldingForBatches = this.sdkContext.slidingSyncManager.holdWhileApplyingRooms(() =>
            this.holdRoomUpdates(),
        );

        const oldMetaSpaces = this._enabledMetaSpaces;
        const enabledMetaSpaces = SettingsStore.getValue("Spaces.enabledMetaSpaces");
        this._enabledMetaSpaces = metaSpaceOrder.filter((k) => enabledMetaSpaces[k]);

        this._allRoomsInHome = readAllRoomsInHome();
        this.sendUserProperties();

        this.rebuildSpaceHierarchy(); // trigger an initial update
        this.childRepair = new SpaceChildRepair(this.matrixClient);
        // rebuildSpaceHierarchy will only send an update if the spaces have changed.
        // If only the meta spaces have changed, we need to send an update ourselves.
        if (arrayHasDiff(oldMetaSpaces, this._enabledMetaSpaces)) {
            this.emit(UPDATE_TOP_LEVEL_SPACES, this.spacePanelSpaces, this.enabledMetaSpaces);
        }

        // restore selected state from last session if any and still valid
        const lastSpaceId = window.localStorage.getItem(ACTIVE_SPACE_LS_KEY) as MetaSpace;
        const valid =
            lastSpaceId &&
            (ModuleApi.instance.extras.spacePanelItems.has(lastSpaceId) ||
                (!isMetaSpace(lastSpaceId) ? this.matrixClient.getRoom(lastSpaceId) : enabledMetaSpaces[lastSpaceId]));
        if (valid) {
            // don't context switch here as it may break permalinks
            this.setActiveSpace(lastSpaceId, false);
        } else {
            this.switchSpaceIfNeeded();
        }
        this._storeReadyDeferred.resolve();

        // Adding missing channel links is best effort: a failure must not keep the Space list from becoming ready.
        try {
            this.childRepair.checkAll();
        } catch (error) {
            logger.warn("SpaceChildRepair: could not check the rooms", error);
        }
    }

    private sendUserProperties(): void {
        const enabled = new Set(this.enabledMetaSpaces);
        PosthogAnalytics.instance.setProperty("WebMetaSpaceHomeEnabled", enabled.has(MetaSpace.Home));
        PosthogAnalytics.instance.setProperty("WebMetaSpaceHomeAllRooms", this.allRoomsInHome);
        PosthogAnalytics.instance.setProperty("WebMetaSpaceOrphansEnabled", enabled.has(MetaSpace.Orphans));
    }

    private goToFirstSpace(contextSwitch = false): void {
        this.setActiveSpace(this.enabledMetaSpaces[0] ?? this.spacePanelSpaces[0]?.roomId, contextSwitch);
    }

    protected async onAction(payload: SpaceStoreActions): Promise<void> {
        if (!this.matrixClient) return;

        switch (payload.action) {
            case Action.ViewRoom: {
                // Don't auto-switch rooms when reacting to a context-switch or for new rooms being created
                // as this is not helpful and can create loops of rooms/space switching
                const isSpace = payload.justCreatedOpts?.roomType === RoomType.Space;
                if (payload.context_switch || (payload.justCreatedOpts && !isSpace)) break;
                let roomId = payload.room_id;

                if (payload.room_alias && !roomId) {
                    const result = getCachedRoomIdForAlias(payload.room_alias);
                    if (result) roomId = result.roomId;
                }

                if (!roomId) return; // we'll get re-fired with the room ID shortly

                const room = this.matrixClient.getRoom(roomId);
                if (room?.isSpaceRoom()) {
                    // Don't context switch when navigating to the space room
                    // as it will cause you to end up in the wrong room
                    this.setActiveSpace(room.roomId, false);
                } else {
                    this.switchSpaceIfNeeded(roomId);
                }

                // Persist last viewed room from a space
                // we don't await setActiveSpace above as we only care about this.activeSpace being up to date
                // synchronously for the below code - everything else can and should be async.
                if (
                    !SettingsStore.getValue("feature_desktop_shell") ||
                    isMetaSpace(this.activeSpace) ||
                    (!room?.isCallRoom() && !room?.isElementVideoRoom())
                ) {
                    window.localStorage.setItem(getSpaceContextKey(this.activeSpace), payload.room_id ?? "");
                }
                break;
            }

            case Action.ViewHomePage:
                if (!payload.context_switch && this.enabledMetaSpaces.includes(MetaSpace.Home)) {
                    this.setActiveSpace(MetaSpace.Home, false);
                    window.localStorage.setItem(getSpaceContextKey(this.activeSpace), "");
                }
                break;

            case Action.AfterLeaveRoom:
                if (!isMetaSpace(this._activeSpace) && payload.room_id === this._activeSpace) {
                    // User has left the current space, go to first space
                    this.goToFirstSpace(true);
                }
                break;

            case Action.SwitchSpace: {
                // Metaspaces start at 1, Spaces follow
                if (payload.num < 1 || payload.num > 9) break;
                const numMetaSpaces = this.enabledMetaSpaces.length;
                if (payload.num <= numMetaSpaces) {
                    this.setActiveSpace(this.enabledMetaSpaces[payload.num - 1]);
                } else if (this.spacePanelSpaces.length > payload.num - numMetaSpaces - 1) {
                    this.setActiveSpace(this.spacePanelSpaces[payload.num - numMetaSpaces - 1].roomId);
                }
                break;
            }

            case Action.SettingUpdated: {
                switch (payload.settingName) {
                    case "Spaces.allRoomsInHome": {
                        const newValue = readAllRoomsInHome();
                        if (this.allRoomsInHome !== newValue) {
                            this._allRoomsInHome = newValue;
                            if (this.enabledMetaSpaces.includes(MetaSpace.Home)) {
                                this.rebuildHomeSpace();
                            }
                            this.sendUserProperties();
                            this.emit(UPDATE_HOME_BEHAVIOUR, this.allRoomsInHome);
                        }
                        break;
                    }

                    case "Spaces.enabledMetaSpaces": {
                        const newValue = SettingsStore.getValue("Spaces.enabledMetaSpaces");
                        const enabledMetaSpaces = metaSpaceOrder.filter((k) => newValue[k]);
                        if (arrayHasDiff(this._enabledMetaSpaces, enabledMetaSpaces)) {
                            const hadHomeEnabled = this.enabledMetaSpaces.some((s) => s === MetaSpace.Home);
                            this._enabledMetaSpaces = enabledMetaSpaces;
                            const hasHomeEnabled = this.enabledMetaSpaces.some((s) => s === MetaSpace.Home);

                            // if a metaspace currently being viewed was removed, go to another one
                            if (isMetaSpace(this.activeSpace) && !newValue[this.activeSpace]) {
                                this.switchSpaceIfNeeded();
                            }
                            this.rebuildMetaSpaces();

                            if (hadHomeEnabled !== hasHomeEnabled) {
                                // in this case we have to rebuild everything as DM badges will move to/from real spaces
                                this.updateNotificationStates();
                            } else {
                                this.updateNotificationStates(enabledMetaSpaces);
                            }

                            this.emit(UPDATE_TOP_LEVEL_SPACES, this.spacePanelSpaces, this.enabledMetaSpaces);
                            this.sendUserProperties();
                        }
                        break;
                    }

                    case "feature_dynamic_room_predecessors":
                        this._msc3946ProcessDynamicPredecessor = SettingsStore.getValue(
                            "feature_dynamic_room_predecessors",
                        );
                        this.rebuildSpaceHierarchy();
                        break;
                }
            }
        }
    }

    public getNotificationState(key: SpaceKey): SpaceNotificationState {
        if (this.notificationStateMap.has(key)) {
            return this.notificationStateMap.get(key)!;
        }

        const state = new SpaceNotificationState();
        this.notificationStateMap.set(key, state);
        return state;
    }

    // traverse space tree with DFS calling fn on each space including the given root one,
    // if includeRooms is true then fn will be called on each leaf room, if it is present in multiple sub-spaces
    // then fn will be called with it multiple times.
    public traverseSpace(
        spaceId: string,
        fn: (roomId: string) => void,
        includeRooms = false,
        parentPath?: Set<string>,
    ): void {
        if (parentPath && parentPath.has(spaceId)) return; // prevent cycles

        fn(spaceId);

        const newPath = new Set(parentPath).add(spaceId);
        const [childSpaces, childRooms] = partitionSpacesAndRooms(this.getChildren(spaceId));

        if (includeRooms) {
            childRooms.forEach((r) => fn(r.roomId));
        }
        childSpaces.forEach((s) => this.traverseSpace(s.roomId, fn, includeRooms, newPath));
    }

    private getSpaceTagOrdering = (space: Room): string | undefined => {
        if (this.spaceOrderLocalEchoMap.has(space.roomId)) return this.spaceOrderLocalEchoMap.get(space.roomId);
        return validOrder(space.getAccountData(EventType.SpaceOrder)?.getContent()?.order);
    };

    private sortRootSpaces(spaces: Room[]): Room[] {
        return sortBy(spaces, [this.getSpaceTagOrdering, "roomId"]);
    }

    private async setRootSpaceOrder(space: Room, order: string): Promise<void> {
        this.spaceOrderLocalEchoMap.set(space.roomId, order);
        try {
            await this.matrixClient?.setRoomAccountData(space.roomId, EventType.SpaceOrder, { order });
        } catch (e) {
            logger.warn("Failed to set root space order", e);
            if (this.spaceOrderLocalEchoMap.get(space.roomId) === order) {
                this.spaceOrderLocalEchoMap.delete(space.roomId);
            }
        }
    }

    public moveRootSpace(fromIndex: number, toIndex: number): void {
        const currentOrders = this.rootSpaces.map(this.getSpaceTagOrdering);
        const changes = reorderLexicographically(currentOrders, fromIndex, toIndex);

        changes.forEach(({ index, order }) => {
            void this.setRootSpaceOrder(this.rootSpaces[index], order);
        });

        this.notifyIfOrderChanged();
    }
}
