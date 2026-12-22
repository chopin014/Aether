/*
Copyright 2024 New Vector Ltd.
Copyright 2019-2023 The Matrix.org Foundation C.I.C.
Copyright 2018, 2019 New Vector Ltd
Copyright 2017 Vector Creations Ltd
Copyright 2015, 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, {
    type ComponentProps,
    createRef,
    type ReactElement,
    type ReactNode,
    type RefObject,
    type JSX,
    useEffect,
} from "react";
import classNames from "classnames";
import { Resizable } from "re-resizable";
import {
    type IRecommendedVersion,
    NotificationCountType,
    type Room,
    RoomEvent,
    type RoomState,
    RoomStateEvent,
    type MatrixEvent,
    MatrixEventEvent,
    type EventTimeline,
    type IRoomTimelineData,
    EventType,
    HistoryVisibility,
    JoinRule,
    ClientEvent,
    type MatrixError,
    type ISearchResults,
    THREAD_RELATION_TYPE,
    type MatrixClient,
    type RoomSummary,
    RoomType,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";
import { type CallState, type MatrixCall } from "matrix-js-sdk/src/webrtc/call";
import { debounce, throttle } from "lodash";
import { CryptoEvent } from "matrix-js-sdk/src/crypto-api";
import { type RoomViewProps } from "@element-hq/element-web-module-api";
import {
    EncryptionEventView,
    RoomStatusBarView,
    useCreateAutoDisposedViewModel,
} from "@element-hq/web-shared-components";

import shouldHideEvent from "../../shouldHideEvent";
import { _t } from "../../languageHandler";
import * as TimezoneHandler from "../../TimezoneHandler";
import { RoomPermalinkCreator } from "../../utils/permalinks/Permalinks";
import type ResizeNotifier from "../../utils/ResizeNotifier";
import ContentMessages from "../../ContentMessages";
import Modal from "../../Modal";
import { LegacyCallHandlerEvent } from "../../LegacyCallHandler";
import defaultDispatcher from "../../dispatcher/dispatcher";
import * as Rooms from "../../Rooms";
import MainSplit from "./MainSplit";
import { DesktopSearchResultsHost } from "../views/desktop/DesktopSearchResultsHost";
import { DesktopDmOngoingCall } from "../views/desktop/DesktopDmOngoingCall";
import DMRoomMap from "../../utils/DMRoomMap";
import { DESKTOP_SEARCH_UPDATE, DesktopMessageSearchStore } from "../../stores/DesktopMessageSearchStore";
import RightPanel from "./RightPanel";
import { deferRoomEntryWork } from "../../performance/RoomEntryReady";
import RoomScrollStateStore, { type ScrollState } from "../../stores/RoomScrollStateStore";
import WidgetEchoStore from "../../stores/WidgetEchoStore";
import SettingsStore from "../../settings/SettingsStore";
import UIStore from "../../stores/UIStore";
import { Layout } from "../../settings/enums/Layout";
import AccessibleButton, { type ButtonEvent } from "../views/elements/AccessibleButton";
import { TimelineRenderingType, MainSplitContentType } from "../../contexts/RoomContext";
import { E2EStatus, shieldStatusForRoom } from "../../utils/ShieldUtils";
import { Action } from "../../dispatcher/actions";
import { type IMatrixClientCreds } from "../../utils/createMatrixClient";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import ScrollPanel from "./ScrollPanel";
import TimelinePanel from "./TimelinePanel";
import type { RoomMessagePanel } from "./RoomMessagePanel";
import { NewTimelinePanel } from "./NewTimelinePanel";
import { RoomTimelineSlot } from "./RoomTimelineSlot";
import ErrorBoundary from "../views/elements/ErrorBoundary";
import RoomPreviewBar from "../views/rooms/RoomPreviewBar";
import RoomPreviewCard from "../views/rooms/RoomPreviewCard";
import RoomUpgradeWarningBar from "../views/rooms/RoomUpgradeWarningBar";
import AuxPanel from "../views/rooms/AuxPanel";
import RoomHeader from "../views/rooms/RoomHeader/RoomHeader";
import { type IOOBData, type IThreepidInvite } from "../../stores/ThreepidInviteStore";
import EffectsOverlay from "../views/elements/EffectsOverlay";
import { containsEmoji } from "../../effects/utils";
import { CHAT_EFFECTS } from "../../effects";
import { CallView } from "../views/voip/CallView";
import { UPDATE_EVENT } from "../../stores/AsyncStore";
import { showToast as showNotificationsToast } from "../../toasts/DesktopNotificationsToast";
import { WidgetLayoutStore } from "../../stores/widgets/WidgetLayoutStore";
import { getKeyBindingsManager } from "../../KeyBindingsManager";
import { objectHasDiff } from "../../utils/objects";
import SpaceRoomView from "./SpaceRoomView";
import SpaceHierarchy, { showRoom } from "./SpaceHierarchy";
import { getPreparedHierarchySummary, prepareSpaceHierarchy } from "../../performance/PreparedSpaceHierarchy";
import { takeAliasSummary } from "../../performance/AliasRoomSummary";
import { type IOpts } from "../../createRoom";
import EditorStateTransfer from "../../utils/EditorStateTransfer";
import ErrorDialog from "../views/dialogs/ErrorDialog";
import UploadBar from "./UploadBar";
import MessageComposer from "../views/rooms/MessageComposer";
import JumpToBottomButton from "../views/rooms/JumpToBottomButton";
import EventTile from "../views/rooms/EventTile";
import TopUnreadMessagesBar from "../views/rooms/TopUnreadMessagesBar";
import { fetchInitialEvent } from "../../utils/EventUtils";
import { type ComposerInsertPayload, ComposerType } from "../../dispatcher/payloads/ComposerInsertPayload";
import AppsDrawer from "../views/rooms/AppsDrawer";
import { RightPanelPhases } from "../../stores/right-panel/RightPanelStorePhases";
import { type ActionPayload } from "../../dispatcher/payloads";
import { KeyBindingAction } from "../../accessibility/KeyboardShortcuts";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type JoinRoomPayload } from "../../dispatcher/payloads/JoinRoomPayload";
import { type DoAfterSyncPreparedPayload } from "../../dispatcher/payloads/DoAfterSyncPreparedPayload";
import FileDropTarget from "./FileDropTarget";
import Measured from "../views/elements/Measured";
import { type FocusComposerPayload } from "../../dispatcher/payloads/FocusComposerPayload";
import { LocalRoom } from "../../models/LocalRoom";
import { createRoomFromLocalRoom } from "../../utils/direct-messages";
import NewRoomIntro from "../views/rooms/NewRoomIntro";
import { isLocalRoom } from "../../utils/localRoom/isLocalRoom";
import { type ShowThreadPayload } from "../../dispatcher/payloads/ShowThreadPayload";
import { isVideoRoom } from "../../utils/video-rooms";
import { SDKContext } from "../../contexts/SDKContext";
import { RoomSearchView } from "./RoomSearchView";
import eventSearch, { type SearchInfo, SearchScope } from "../../Searching";
import { WidgetType } from "../../widgets/WidgetType";
import WidgetUtils from "../../utils/WidgetUtils";
import { shouldEncryptRoomWithSingle3rdPartyInvite } from "../../utils/room/shouldEncryptRoomWithSingle3rdPartyInvite";
import { WaitingForThirdPartyRoomView } from "./WaitingForThirdPartyRoomView";
import { isNotUndefined } from "../../Typeguards";
import { type CancelAskToJoinPayload } from "../../dispatcher/payloads/CancelAskToJoinPayload";
import { type SubmitAskToJoinPayload } from "../../dispatcher/payloads/SubmitAskToJoinPayload";
import { onView3pidInvite } from "../../stores/right-panel/action-handlers";
import RoomSearchAuxPanel from "../views/rooms/RoomSearchAuxPanel";
import { PinnedMessageBanner } from "../views/rooms/PinnedMessageBanner";
import { ScopedRoomContextProvider, useScopedRoomContext } from "../../contexts/ScopedRoomContext";
import { DeclineAndBlockInviteDialog } from "../views/dialogs/DeclineAndBlockInviteDialog";
import { type FocusMessageSearchPayload } from "../../dispatcher/payloads/FocusMessageSearchPayload.ts";
import { isRoomEncrypted } from "../../hooks/useIsEncrypted";
import { type RoomViewStore } from "../../stores/RoomViewStore.tsx";
import { RoomStatusBarViewModel } from "../../viewmodels/room/RoomStatusBar.ts";
import { EncryptionEventViewModel } from "../../viewmodels/room/timeline/event-tile/EncryptionEventViewModel.ts";
import { ModuleApi } from "../../modules/Api.ts";
import { RoomUploadContextProvider } from "../../viewmodels/room/RoomUploadViewModel.tsx";
import { EventPresentationContextProvider } from "../../utils/EventPresentationContextProvider";
import { markRoomSwitch } from "../../performance/RoomSwitchPerformance";
import { composerKeyBuffer } from "../../performance/ComposerKeyBuffer";
import { slicesRoomComposer } from "../../performance/SlicedRoomSwitch";
import { DeferredComposer } from "./DeferredComposer";
import { myTimeoutEnd, RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { viewedAsPermissions, ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";

const DEBUG = false;
const PREVENT_MULTIPLE_JITSI_WITHIN = 30_000;
/** How tall a conversation's call is until resized, as a share of the window: about a third, as in Discord. */
const CONVERSATION_CALL_HEIGHT_VH = 33;
let debuglog = function (msg: string): void {};

const BROWSER_SUPPORTS_SANDBOX = "sandbox" in document.createElement("iframe");

/* istanbul ignore next */
if (DEBUG) {
    // using bind means that we get to keep useful line numbers in the console
    debuglog = logger.log.bind(console);
}

interface IRoomProps extends RoomViewProps {
    threepidInvite?: IThreepidInvite;
    oobData?: IOOBData;

    justCreatedOpts?: IOpts;

    forceTimeline?: boolean; // should we force access to the timeline, overriding (for eg) spaces

    // Called with the credentials of a registered user (if they were a ROU that transitioned to PWLU)
    onRegistered?(credentials: IMatrixClientCreds): void;

    /**
     * Only necessary if RoomView should get it's RoomViewStore through the MultiRoomViewStore.
     * Omitting this will mean that RoomView renders for the room held in SDKContext.RoomViewStore.
     */
    roomId?: string;

    /*
     * If true, hide the header
     */
    hideHeader?: boolean;

    /*
     * If true, hide the composer
     */
    hideComposer?: boolean;

    /*
     * If true, hide the right panel
     */
    hideRightPanel?: boolean;

    /**
     * If true, hide the pinned messages banner
     */
    hidePinnedMessageBanner?: boolean;

    /**
     * If true, hide the widgets
     */
    hideWidgets?: boolean;

    /**
     * If true, enable sending read receipts and markers on user activity in the room view. When the user interacts with the room view, read receipts and markers are sent.
     * If false, the read receipts and markers are only send when the room view is focused. The user has to focus the room view in order to clear any unreads and to move the unread marker to the bottom of the view.
     * @default true
     */
    enableReadReceiptsAndMarkersOnActivity?: boolean;

    /**
     * Whether this is the app's main room view, whose timeline the room timeline host draws when that lab is on; see
     * `RoomTimelineHost`. Room views a module embeds leave it unset and draw their own.
     */
    primaryTimelineHost?: boolean;
}

export interface IRoomState {
    /** Active desktop search ID, so opening or closing results updates the split. */
    desktopSearchId?: number | null;
    room?: Room;
    roomId?: string;
    roomAlias?: string;
    roomLoading: boolean;
    /** Fetching room summary and peeking */
    peekAndSummaryLoading: boolean;
    shouldPeek: boolean;
    // used to trigger a rerender in TimelinePanel once the members are loaded,
    // so RR are rendered again (now with the members available), ...
    membersLoaded: boolean;
    // The event to be scrolled to initially
    initialEventId?: string;
    // The offset in pixels from the event with which to scroll vertically
    initialEventPixelOffset?: number;
    // Whether to highlight the event scrolled to
    isInitialEventHighlighted?: boolean;
    // Whether to scroll the event into view
    initialEventScrollIntoView?: boolean;
    replyToEvent?: MatrixEvent;
    numUnreadMessages: number;
    /**
     * The state of an ongoing search if there is one.
     */
    search?: SearchInfo;
    callState?: CallState;
    canPeek: boolean;
    canSelfRedact: boolean;
    showApps: boolean;
    isPeeking: boolean;
    showRightPanel: boolean;
    rightPanelPhase?: RightPanelPhases | null;
    // error object, as from the matrix client/server API
    // If we failed to load information about the room,
    // store the error here.
    roomLoadError?: MatrixError;
    // Have we sent a request to join the room that we're waiting to complete?
    joining: boolean;
    // this is true if we are fully scrolled-down, and are looking at
    // the end of the live timeline. It has the effect of hiding the
    // 'scroll to bottom' knob, among a couple of other things.
    atEndOfLiveTimeline?: boolean;
    showTopUnreadMessagesBar: boolean;
    statusBarVisible: boolean;
    // We load this later by asking the js-sdk to suggest a version for us.
    // This object is the result of Room#getRecommendedVersion()

    upgradeRecommendation?: IRecommendedVersion;
    canReact: boolean;
    canSendMessages: boolean;
    tombstone?: MatrixEvent;
    resizing: boolean;
    conversationCallHeight?: number;
    layout: Layout;
    lowBandwidth: boolean;
    alwaysShowTimestamps: boolean;
    showTwelveHourTimestamps: boolean;
    userTimezone: string | undefined;
    readMarkerInViewThresholdMs: number;
    readMarkerOutOfViewThresholdMs: number;
    showHiddenEvents: boolean;
    showReadReceipts: boolean;
    showRedactions: boolean;
    showJoinLeaves: boolean;
    showAvatarChanges: boolean;
    showDisplaynameChanges: boolean;
    matrixClientIsReady: boolean;
    showUrlPreview: boolean;
    e2eStatus?: E2EStatus;
    rejecting?: boolean;
    hasPinnedWidgets?: boolean;
    mainSplitContentType: MainSplitContentType;
    // whether or not a spaces context switch brought us here,
    // if it did we don't want the room to be marked as read as soon as it is loaded.
    wasContextSwitch?: boolean;
    editState?: EditorStateTransfer;
    timelineRenderingType: TimelineRenderingType;
    liveTimeline?: EventTimeline;
    narrow: boolean;
    msc3946ProcessDynamicPredecessor: boolean;
    /**
     * Whether the room is encrypted or not.
     * If null, we are still determining the encryption status.
     */
    isRoomEncrypted: boolean | null;

    /**
     * Room summary for the room
     * See https://spec.matrix.org/latest/client-server-api/#room-summaries
     */
    roomSummary?: RoomSummary;
    /** Public hierarchy adapter, separate from SDK membership and conversation state. */
    previewSpace?: Room;
    /** HTTP join acknowledgement only; canonical membership still controls joined capabilities. */
    previewSpaceJoinAcknowledged?: string;
    promptAskToJoin: boolean;
}

interface LocalRoomViewProps {
    localRoom: LocalRoom;
    resizeNotifier: ResizeNotifier;
    permalinkCreator: RoomPermalinkCreator;
    roomView: RefObject<HTMLElement | null>;
    e2eStatus?: E2EStatus;
}

/**
 * Local room view. Uses only the bits necessary to display a local room view like room header or composer.
 *
 * @param {LocalRoomViewProps} props Room view props
 * @returns {ReactElement}
 */
function LocalRoomView(props: LocalRoomViewProps): ReactElement {
    const context = useScopedRoomContext("room");
    const room = context.room as LocalRoom;
    const encryptionEvent = props.localRoom.currentState.getStateEvents(EventType.RoomEncryption)[0];
    let encryptionTile: ReactNode;

    if (encryptionEvent) {
        encryptionTile = <EncryptionEventWrappedView mxEvent={encryptionEvent} />;
    }

    let statusBar: ReactElement | null = null;
    let composer: ReactElement | null = null;

    if (room.isError) {
        statusBar = <RoomStatusBarWrappedView room={room} />;
    } else {
        composer = (
            <MessageComposer
                e2eStatus={props.e2eStatus}
                room={props.localRoom}
                resizeNotifier={props.resizeNotifier}
                permalinkCreator={props.permalinkCreator}
            />
        );
    }

    return (
        <div className="mx_RoomView mx_RoomView--local">
            <ErrorBoundary>
                <RoomHeader room={room} />
                <RoomUploadContextProvider>
                    <main className="mx_RoomView_body" ref={props.roomView} aria-label={_t("room|room_content")}>
                        <FileDropTarget parent={props.roomView.current} />
                        <div className="mx_RoomView_timeline">
                            <ScrollPanel className="mx_RoomView_messagePanel">
                                {encryptionTile}
                                <NewRoomIntro />
                                {/* Messages sent while the actual room is set up, shown at once as being sent. */}
                                {props.localRoom.pendingMessages.map((event, index) => (
                                    <EventTile
                                        key={event.getId()}
                                        mxEvent={event}
                                        eventSendStatus={event.status ?? undefined}
                                        continuation={index > 0}
                                        last={index === props.localRoom.pendingMessages.length - 1}
                                    />
                                ))}
                            </ScrollPanel>
                        </div>
                        {statusBar}
                        {composer}
                    </main>
                </RoomUploadContextProvider>
            </ErrorBoundary>
        </div>
    );
}

/**
 * Wrap a RoomStatusBarView and ViewModel into one component, for usage with legacy React components.
 */
function RoomStatusBarWrappedView(props: ConstructorParameters<typeof RoomStatusBarViewModel>[0]): ReactElement {
    const vm = useCreateAutoDisposedViewModel(() => new RoomStatusBarViewModel(props));
    useEffect(() => {
        // Note: We need to tell the parent component whether the viewmodel expects to render anything
        // (see onStatusBarVisible). This is ugly, but works.
        if ("onVisible" in props) {
            // Initial setup
            if (vm.getSnapshot().state !== null) {
                props.onVisible();
            } else {
                props.onHidden?.();
            }
            vm.subscribe(() => {
                if (vm.getSnapshot().state !== null) {
                    props.onVisible?.();
                } else {
                    props.onHidden?.();
                }
            });
        }
    }, [vm, props]);

    return <RoomStatusBarView vm={vm} />;
}

/**
 * Wrap an EncryptionEventView and ViewModel into one component, for usage with legacy React components.
 */
function EncryptionEventWrappedView({ mxEvent }: { mxEvent: MatrixEvent }): ReactElement | null {
    const cli = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new EncryptionEventViewModel({ mxEvent, cli }));

    return <EncryptionEventView vm={vm} className="mx_EventTileBubble mx_cryptoEvent" />;
}

export class RoomView extends React.Component<IRoomProps, IRoomState> {
    // We cache the latest computed e2eStatus per room to show as soon as we switch rooms otherwise defaulting to
    // unencrypted causes a flicker which can yield confusion/concern in a larger room.
    private static e2eStatusCache = new Map<string, E2EStatus>();

    private readonly askToJoinEnabled: boolean;
    /**
     * Whether opening this room is split into shorter tasks: the composer is drawn a task after the messages. Read once,
     * as each room gets a view of its own. Not with the rich text composer, which does not take the keys typed before
     * it is drawn.
     */
    private readonly slicedSwitch = slicesRoomComposer();
    /** Whether the last render drew the composer or its placeholder, so that keys are kept for it only while it may come. */
    private composerShown = false;
    private dispatcherRef?: string;
    private settingWatchers: string[] = [];
    /** The watchers of the settings that can differ per room, and the room they watch; see {@link watchRoomSettings}. */
    private roomSettingWatchers: { roomId: string | null; watchers: string[] } | null = null;

    private unmounted = false;
    // Counts room view store updates, so one that waited on the server can tell that a newer one came meanwhile.
    private storeUpdates = 0;
    /**
     * Whether the room is encrypted, as last answered while this view was shown, or `null` until an answer has come,
     * and again while the room is asked about anew because its encryption changed. URL previews follow this; see
     * getPreviewUrlVisibility.
     */
    private checkedEncryption: boolean | null = null;
    /** Counts the checks of whether the room is encrypted started, so that only the newest one's answer is shown. */
    private encryptionChecks = 0;
    /** The check of whether the room is encrypted that still waits for crypto; see {@link getIsRoomEncrypted}. */
    private pendingEncryptionCheck?: { room: Room; check: number; result: Promise<boolean> };
    private cancelMemberPreparation?: () => void;
    private permalinkCreators: Record<string, RoomPermalinkCreator> = {};

    // The userId from which we received this invite.
    // Only populated if the membership of our user is invite.
    private inviter?: string;

    private roomView = createRef<HTMLDivElement>();
    private conversationCallStage = createRef<Resizable>();
    private searchResultsPanel = createRef<ScrollPanel>();
    private messagePanel: RoomMessagePanel | null = null;
    private roomViewBody = createRef<HTMLDivElement>();

    private roomViewStore: RoomViewStore;

    public static contextType = SDKContext;
    declare public context: React.ContextType<typeof SDKContext>;

    public static readonly defaultProps = {
        enableReadReceiptsAndMarkersOnActivity: true,
    };

    public constructor(props: IRoomProps, context: React.ContextType<typeof SDKContext>) {
        super(props, context);

        this.askToJoinEnabled = SettingsStore.getValue("feature_ask_to_join");

        if (!context.client) {
            throw new Error("Unable to create RoomView without MatrixClient");
        }

        if (props.roomId) {
            this.roomViewStore = this.context.multiRoomViewStore.getRoomViewStoreForRoom(props.roomId);
        } else {
            this.roomViewStore = context.roomViewStore;
        }

        const llMembers = context.client.hasLazyLoadMembersEnabled();
        this.state = {
            desktopSearchId: DesktopMessageSearchStore.instance.active?.id ?? null,
            roomId: undefined,
            roomLoading: true,
            peekAndSummaryLoading: false,
            shouldPeek: true,
            membersLoaded: !llMembers,
            numUnreadMessages: 0,
            callState: undefined,
            canPeek: false,
            canSelfRedact: false,
            showApps: false,
            isPeeking: false,
            showRightPanel: false,
            joining: false,
            showTopUnreadMessagesBar: false,
            statusBarVisible: false,
            canReact: false,
            canSendMessages: false,
            resizing: false,
            layout: SettingsStore.getValue("layout"),
            lowBandwidth: SettingsStore.getValue("lowBandwidth"),
            alwaysShowTimestamps: SettingsStore.getValue("alwaysShowTimestamps"),
            showTwelveHourTimestamps: SettingsStore.getValue("showTwelveHourTimestamps"),
            userTimezone: TimezoneHandler.getUserTimezone(),
            readMarkerInViewThresholdMs: SettingsStore.getValue("readMarkerInViewThresholdMs"),
            readMarkerOutOfViewThresholdMs: SettingsStore.getValue("readMarkerOutOfViewThresholdMs"),
            showHiddenEvents: SettingsStore.getValue("showHiddenEventsInTimeline"),
            showReadReceipts: true,
            showRedactions: true,
            showJoinLeaves: true,
            showAvatarChanges: true,
            showDisplaynameChanges: true,
            // Default to false to avoid any accidental leakage.
            showUrlPreview: false,
            matrixClientIsReady: context.client?.isInitialSyncComplete(),
            mainSplitContentType: MainSplitContentType.Timeline,
            timelineRenderingType: TimelineRenderingType.Room,
            liveTimeline: undefined,
            narrow: false,
            msc3946ProcessDynamicPredecessor: SettingsStore.getValue("feature_dynamic_room_predecessors"),
            isRoomEncrypted: null,
            roomSummary: undefined,
            promptAskToJoin: false,
        };
    }

    private onIsResizing = (resizing: boolean): void => {
        this.setState({ resizing });
    };

    private onConversationCallResizeKeyDown = (event: React.KeyboardEvent): void => {
        const element = this.conversationCallStage.current?.resizable;
        if (!element) return;
        const minimum = 248;
        const maximum = Math.max(minimum, (element.parentElement?.clientHeight || UIStore.instance.windowHeight) * 0.8);
        const current = this.state.conversationCallHeight ?? (element.getBoundingClientRect().height || minimum);
        const heights: Record<string, number> = {
            ArrowUp: current - 24,
            ArrowDown: current + 24,
            Home: minimum,
            End: maximum,
        };
        const next = heights[event.key];
        if (next === undefined) return;
        event.preventDefault();
        this.setState({ conversationCallHeight: Math.max(minimum, Math.min(next, maximum)) }, () => {
            this.context.resizeNotifier.notifyTimelineHeightChanged();
        });
    };

    private onWidgetStoreUpdate = (): void => {
        if (!this.state.room) return;
        this.checkWidgets(this.state.room);
        this.doMaybeRemoveOwnJitsiWidget();
    };

    private onWidgetEchoStoreUpdate = (): void => {
        if (!this.state.room) return;
        this.checkWidgets(this.state.room);
    };

    private onWidgetLayoutChange = (): void => {
        if (!this.state.room) return;
        defaultDispatcher.dispatch({
            action: "appsDrawer",
            show: true,
        });
        if (this.context.widgetLayoutStore.hasMaximisedWidget(this.state.room)) {
            // Show chat in right panel when a widget is maximised
            this.context.rightPanelStore.setCard({ phase: RightPanelPhases.Timeline });
        }
        this.checkWidgets(this.state.room);
    };

    /**
     * Removes the Jitsi widget from the current user if
     * - Multiple Jitsi widgets have been added within {@link PREVENT_MULTIPLE_JITSI_WITHIN}
     * - The last (server timestamp) of these widgets is from the current user
     * This solves the issue if some people decide to start a conference and click the call button at the same time.
     */
    private doMaybeRemoveOwnJitsiWidget(): void {
        if (!this.state.roomId || !this.state.room || !this.context.client) return;

        const apps = this.context.widgetStore.getApps(this.state.roomId);
        const jitsiApps = apps.filter((app) => app.eventId && WidgetType.JITSI.matches(app.type));

        // less than two Jitsi widgets → nothing to do
        if (jitsiApps.length < 2) return;

        const currentUserId = this.context.client.getSafeUserId();
        const createdByCurrentUser = jitsiApps.find((apps) => apps.creatorUserId === currentUserId);

        // no Jitsi widget from current user → nothing to do
        if (!createdByCurrentUser) return;

        const createdByCurrentUserEvent = this.state.room.findEventById(createdByCurrentUser.eventId!);

        // widget event not found → nothing can be done
        if (!createdByCurrentUserEvent) return;

        const createdByCurrentUserTs = createdByCurrentUserEvent.getTs();

        // widget timestamp is empty → nothing can be done
        if (!createdByCurrentUserTs) return;

        const lastCreatedByOtherTs = jitsiApps.reduce((maxByNow: number, app) => {
            if (app.eventId === createdByCurrentUser.eventId) return maxByNow;

            const appCreateTs = this.state.room!.findEventById(app.eventId!)?.getTs() || 0;
            return Math.max(maxByNow, appCreateTs);
        }, 0);

        // last widget timestamp from other is empty → nothing can be done
        if (!lastCreatedByOtherTs) return;

        if (
            createdByCurrentUserTs > lastCreatedByOtherTs &&
            createdByCurrentUserTs - lastCreatedByOtherTs < PREVENT_MULTIPLE_JITSI_WITHIN
        ) {
            // more than one Jitsi widget with the last one from the current user → remove it
            void WidgetUtils.setRoomWidget(this.context.client, this.state.roomId, createdByCurrentUser.id);
        }
    }

    private checkWidgets = (room: Room): void => {
        this.setState({
            hasPinnedWidgets: this.context.widgetLayoutStore.hasPinnedWidgets(room),
            mainSplitContentType: this.getMainSplitContentType(room),
            showApps: this.shouldShowApps(room),
        });
    };

    private getMainSplitContentType = (room: Room): MainSplitContentType => {
        if (this.roomViewStore.isViewingCall() || isVideoRoom(room)) {
            return MainSplitContentType.Call;
        }
        if (this.context.widgetLayoutStore.hasMaximisedWidget(room)) {
            return MainSplitContentType.MaximisedWidget;
        }
        return MainSplitContentType.Timeline;
    };

    /**
     * Watch the settings that can differ per room for `roomId`, once: the store updates many times while a room is shown,
     * such as for a reply being quoted, and each watcher added again would call back again on every change. Watchers of
     * another room, such as the room being looked up before it was known, are replaced.
     */
    private watchRoomSettings(roomId: string | null): void {
        if (this.roomSettingWatchers?.roomId === roomId) return;
        this.unwatchRoomSettings();
        this.roomSettingWatchers = {
            roomId,
            watchers: [
                SettingsStore.watchSetting("showReadReceipts", roomId, (...[, , , value]) =>
                    this.setState({ showReadReceipts: value! }),
                ),
                SettingsStore.watchSetting("showRedactions", roomId, (...[, , , value]) =>
                    this.setState({ showRedactions: value! }),
                ),
                SettingsStore.watchSetting("showJoinLeaves", roomId, (...[, , , value]) =>
                    this.setState({ showJoinLeaves: value! }),
                ),
                SettingsStore.watchSetting("showAvatarChanges", roomId, (...[, , , value]) =>
                    this.setState({ showAvatarChanges: value! }),
                ),
                SettingsStore.watchSetting("showDisplaynameChanges", roomId, (...[, , , value]) =>
                    this.setState({ showDisplaynameChanges: value! }),
                ),
            ],
        };
    }

    /** Stop the watchers {@link watchRoomSettings} added. */
    private unwatchRoomSettings(): void {
        for (const watcher of this.roomSettingWatchers?.watchers ?? []) {
            SettingsStore.unwatchSetting(watcher);
        }
        this.roomSettingWatchers = null;
    }

    private onRoomViewStoreUpdate = async (initial?: boolean): Promise<void> => {
        if (this.unmounted) {
            return;
        }

        const roomLoadError = this.roomViewStore.getRoomLoadError() ?? undefined;
        if (!initial && !roomLoadError && this.state.roomId !== this.roomViewStore.getRoomId()) {
            // RoomView explicitly does not support changing what room
            // is being viewed: instead it should just be re-mounted when
            // switching rooms. Therefore, if the room ID changes, we
            // ignore this. We either need to do this or add code to handle
            // saving the scroll position (otherwise we end up saving the
            // scroll position against the wrong room).

            // Given that doing the setState here would cause a bunch of
            // unnecessary work, we just ignore the change since we know
            // that if the current room ID has changed from what we thought
            // it was, it means we're about to be unmounted.
            return;
        }
        // Only an update that goes on takes a number: one ignored above must not cancel one still waiting.
        const update = ++this.storeUpdates;
        const roomViewStore = this.roomViewStore;
        const roomId = roomViewStore.getRoomId() ?? null;
        const roomAlias = roomViewStore.getRoomAlias() ?? undefined;
        const roomLoading = roomViewStore.isRoomLoading();
        const joining = roomViewStore.isJoining();
        const replyToEvent = roomViewStore.getQuotingEvent() ?? undefined;
        const shouldPeek = this.state.matrixClientIsReady && roomViewStore.shouldPeek();
        const wasContextSwitch = roomViewStore.getWasContextSwitch();
        const promptAskToJoin = roomViewStore.promptAskToJoin();
        const room = this.context.client?.getRoom(roomId ?? undefined) ?? undefined;

        const newState: Partial<IRoomState> = {
            roomId: roomId ?? undefined,
            roomAlias: roomAlias,
            roomLoading: roomLoading,
            roomLoadError,
            joining: joining,
            replyToEvent: replyToEvent,
            // we should only peek once we have a ready client
            shouldPeek: shouldPeek,
            showReadReceipts: SettingsStore.getValue("showReadReceipts", roomId),
            showRedactions: SettingsStore.getValue("showRedactions", roomId),
            showJoinLeaves: SettingsStore.getValue("showJoinLeaves", roomId),
            showAvatarChanges: SettingsStore.getValue("showAvatarChanges", roomId),
            showDisplaynameChanges: SettingsStore.getValue("showDisplaynameChanges", roomId),
            wasContextSwitch: wasContextSwitch,
            mainSplitContentType: room ? this.getMainSplitContentType(room) : undefined,
            initialEventId: undefined, // default to clearing this, will get set later in the method if needed
            showRightPanel: roomId ? this.context.rightPanelStore.isOpenForRoom(roomId) : false,
            promptAskToJoin: promptAskToJoin,
        };

        if (
            newState.mainSplitContentType === MainSplitContentType.Timeline &&
            this.context.rightPanelStore.isOpen &&
            this.context.rightPanelStore.currentCard.phase === RightPanelPhases.Timeline &&
            this.context.rightPanelStore.roomPhaseHistory.some((card) => card.phase === RightPanelPhases.Timeline)
        ) {
            // The main split shows the main timeline, so hide the right panel timeline
            this.context.rightPanelStore.setCard({ phase: RightPanelPhases.RoomSummary });
            this.context.rightPanelStore.togglePanel(this.state.roomId ?? null);
            newState.showRightPanel = false;
        }

        // A cleared target means return to the live timeline; retaining the old ID reopens that permalink.
        const initialEventId = this.roomViewStore.getInitialEventId();
        // A newer view, such as of the latest messages, may come while the event is fetched: it stands. The first
        // update still sets the room up, without the event, then shows what the store asks for by then.
        let overtaken = false;
        if (initialEventId) {
            let initialEvent = room?.findEventById(initialEventId);
            // The event does not exist in the current sync data
            // We need to fetch it to know whether to route this request
            // to the main timeline or to a threaded one
            // In the current state, if a thread does not exist in the sync data
            // We will only display the event targeted by the `matrix.to` link
            // and the root event.
            // The rest will be lost for now, until the aggregation API on the server
            // becomes available to fetch a whole thread
            if (!initialEvent && this.context.client && roomId) {
                initialEvent = (await fetchInitialEvent(this.context.client, roomId, initialEventId)) ?? undefined;
                if (this.unmounted) return;
                // Updates while this one is the first are ignored above, so the store's target is checked as well.
                overtaken = update !== this.storeUpdates || this.roomViewStore.getInitialEventId() !== initialEventId;
                if (overtaken && !initial) return;
            }

            // If we have an initial event, we want to reset the event pixel offset to ensure it ends up visible
            newState.initialEventPixelOffset = undefined;

            const thread = initialEvent?.getThread();
            // Handle the use case of a link to a thread message
            // ie: #/room/roomId/eventId (eventId of a thread message)
            if (overtaken) {
                // Leave the target to the newer view.
            } else if (thread?.rootEvent && !initialEvent?.isThreadRoot) {
                defaultDispatcher.dispatch<ShowThreadPayload>({
                    action: Action.ShowThread,
                    rootEvent: thread.rootEvent,
                    initialEvent,
                    highlighted: this.roomViewStore.isInitialEventHighlighted(),
                    scroll_into_view: this.roomViewStore.initialEventScrollIntoView(),
                });
            } else {
                newState.initialEventId = initialEventId;
                newState.isInitialEventHighlighted = this.roomViewStore.isInitialEventHighlighted();
                newState.initialEventScrollIntoView = this.roomViewStore.initialEventScrollIntoView();
            }
        }

        // Follow the settings we just looked up for this room.
        this.watchRoomSettings(roomId);

        if (!initial && this.state.shouldPeek && !newState.shouldPeek) {
            // Stop peeking because we have joined this room now
            this.context.client?.stopPeeking();
        }

        // Temporary logging to diagnose https://github.com/vector-im/element-web/issues/4307
        logger.log(
            "RVS update:",
            newState.roomId,
            newState.roomAlias,
            "loading?",
            newState.roomLoading,
            "joining?",
            newState.joining,
            "initial?",
            initial,
            "shouldPeek?",
            newState.shouldPeek,
        );

        // NB: This does assume that the roomID will not change for the lifetime of
        // the RoomView instance
        if (initial) {
            newState.room = this.context.client!.getRoom(newState.roomId) || undefined;
            if (newState.room?.hasEncryptionStateEvent()) {
                // Encryption cannot be disabled once enabled, so an encryption state event is definitive.
                // Setting this synchronously lets the timeline and composer mount on the first render
                // instead of waiting behind the Rust crypto IndexedDB queue.
                this.checkedEncryption = true;
                newState.isRoomEncrypted = true;
                newState.showUrlPreview = this.getPreviewUrlVisibility();
                newState.e2eStatus = RoomView.e2eStatusCache.get(newState.room.roomId) ?? E2EStatus.Warning;
            } else {
                newState.isRoomEncrypted = null;
            }
            if (newState.room) {
                newState.showApps = this.shouldShowApps(newState.room);
                this.onRoomLoaded(newState.room);
            }
        }

        // The room is entered when it is first named. Under sliding sync it is named again once its subscription has
        // loaded, and that update clears the position read before unless it is read again. A later request to view the
        // room, such as one for its latest messages, is not that update.
        const enteringRoom =
            this.state.roomId === undefined ||
            (this.state.roomLoading &&
                !roomLoading &&
                this.state.roomId === newState.roomId &&
                roomViewStore.isLoadedForView());
        if (enteringRoom && newState.roomId !== undefined) {
            // Get the scroll state for the new room

            // If an event ID wasn't specified, default to the one saved for this room
            // in the scroll state store. Assume initialEventPixelOffset should be set.
            if (!newState.initialEventId && newState.roomId) {
                const roomScrollState = RoomScrollStateStore.getScrollState(newState.roomId);
                if (roomScrollState) {
                    newState.initialEventId = roomScrollState.focussedEvent;
                    newState.initialEventPixelOffset = roomScrollState.pixelOffset;
                }
            }
        }

        // Clear the search results when clicking a search result (which changes the
        // currently scrolled to event, this.state.initialEventId).
        if (
            this.state.timelineRenderingType === TimelineRenderingType.Search &&
            this.state.initialEventId !== newState.initialEventId
        ) {
            newState.timelineRenderingType = TimelineRenderingType.Room;
            this.state.search?.abortController?.abort();
            newState.search = undefined;
        }

        if (
            room &&
            this.getMainSplitContentType(room) !== MainSplitContentType.Timeline &&
            newState.initialEventId !== this.state.initialEventId
        ) {
            // Ensure the right panel timeline is open to show the linked event
            this.context.rightPanelStore.setCard({ phase: RightPanelPhases.Timeline }, true, room.roomId);
        }

        // Once the room is set up, the newer view is no longer ignored: it is shown then.
        this.setState(newState as IRoomState, overtaken ? () => void this.onRoomViewStoreUpdate() : undefined);
        // At this point, newState.roomId could be null (e.g. the alias might not
        // have been resolved yet) so anything called here must handle this case.

        // We pass the new state into this function for it to read: it needs to
        // observe the new state but we don't want to put it in the setState
        // callback because this would prevent the setStates from being batched,
        // ie. cause it to render RoomView twice rather than the once that is necessary.
        // A summary held back while sliding sync looked for the room is asked for once it stops looking.
        const summaryDue =
            this.summaryWaitingFor !== undefined && this.summaryWaitingFor === newState.roomId && !roomLoading;
        if ((initial || summaryDue) && !newState.joining) {
            this.summaryWaitingFor = undefined;
            // Only an initial update carries the room; one that sliding sync found meanwhile is known by now.
            const room = newState.room ?? this.context.client?.getRoom(newState.roomId) ?? undefined;
            await this.setupRoom(room, newState.roomId, !!newState.shouldPeek);
        }

        // We don't block the initial setup but we want to make it early to not block the timeline rendering
        const { check, encrypted } = await this.getIsRoomEncrypted(newState.roomId);
        this.showEncryption(check, encrypted, newState.roomId);
    };

    private onCallClose = (): void => {
        // Stop viewing the call
        defaultDispatcher.dispatch<ViewRoomPayload>(
            {
                action: Action.ViewRoom,
                room_id: this.state.roomId,
                view_call: false,
                metricsTrigger: undefined,
            },
            true,
        ); // Synchronous so that CallView disappears immediately
    };

    private getRoomId = (): string | undefined => {
        // According to `onRoomViewStoreUpdate`, `state.roomId` can be null
        // if we have a room alias we haven't resolved yet. To work around this,
        // first we'll try the room object if it's there, and then fallback to
        // the bare room ID. (We may want to update `state.roomId` after
        // resolving aliases, so we could always trust it.)
        return this.state.room?.roomId ?? this.state.roomId;
    };

    private getPermalinkCreatorForRoom(): RoomPermalinkCreator {
        const { room, roomId } = this.state;

        // If room is undefined, attempt to use the roomId to create and store a permalinkCreator.
        // Throw an error if we can not find a roomId in state.
        if (room === undefined) {
            if (isNotUndefined(roomId)) {
                const permalinkCreator = new RoomPermalinkCreator(null, roomId);
                this.permalinkCreators[roomId] = permalinkCreator;
                return permalinkCreator;
            } else {
                throw new Error("Cannot get a permalink creator without a roomId");
            }
        }

        if (this.permalinkCreators[room.roomId]) return this.permalinkCreators[room.roomId];

        this.permalinkCreators[room.roomId] = new RoomPermalinkCreator(room);
        if (this.state.room && room.roomId === this.state.room.roomId) {
            // We want to watch for changes in the creator for the primary room in the view, but
            // don't need to do so for search results.
            this.permalinkCreators[room.roomId].start();
        } else {
            this.permalinkCreators[room.roomId].load();
        }
        return this.permalinkCreators[room.roomId];
    }

    // The room whose summary waits for sliding sync to stop looking for it.
    private summaryWaitingFor?: string;

    private stopAllPermalinkCreators(): void {
        if (!this.permalinkCreators) return;
        for (const roomId of Object.keys(this.permalinkCreators)) {
            this.permalinkCreators[roomId].stop();
        }
    }

    private async setupRoom(room: Room | undefined, roomId: string | undefined, shouldPeek: boolean): Promise<void> {
        const client = this.context.client;
        if (!client) return;

        if (room) {
            // We already know about this room, so there is nothing to set up.
            // Stop peeking in case we were peeking into it before.
            client.stopPeeking();
            this.setState({ isPeeking: false });
            return;
        }
        // We don't have a roomId to set up a room for, so we can't do anything
        if (!roomId) return;
        if (!this.state.matrixClientIsReady && !client.clientRunning) return;
        // Sliding sync is still looking for this room, such as one it is restoring from this device. A summary is
        // only needed if it does not find it, so asking for one waits until it stops looking.
        if (this.roomViewStore.isRoomLoading()) {
            this.summaryWaitingFor = roomId;
            return;
        }

        // if this is an unknown room then we're in one of these states:
        // - We are already joined, but sync has not caught up with the room yet. (we can /peek)
        // - This is a room whose history is world readable. (we can /peek)
        // - This is a room we can publicly join or were invited to. (we can /join)
        // - This is a room we cannot join at all. (no action can help us)
        // We can't try to /join because this may implicitly accept invites (!)
        // The room summary tells us which one we are in. If we can't get it, or it says we cannot
        // peek, we present the join UI. If we can peek then great, show the preview (but we still
        // may be able to /join!).
        // Note that peeking works by room ID and room ID only, as opposed to joining
        // which must be by alias or invite wherever possible (peeking currently does
        // not work over federation).

        // NB. We only reach here when the js-sdk does not know about the room. We don't peek in the
        // historical case where we were joined but are now not joined - the early return above
        // covers it - because the js-sdk peeking API will clobber our historical room, making it
        // impossible to indicate a newly joined room.

        this.setState({ peekAndSummaryLoading: true });

        // A loaded hierarchy page already lists this room's public metadata, so its Join prompt can show
        // immediately. The summary still confirms membership and encryption, and decides whether to peek.
        const hinted = getPreparedHierarchySummary(client, roomId);
        const seeded = hinted?.join_rule === JoinRule.Public ? hinted : undefined;
        const oobRoomType = this.props.oobData?.roomType;
        if (!hinted && (oobRoomType === undefined || oobRoomType === RoomType.Space)) {
            // The overview of an unknown Space is its slowest request; start it alongside the summary.
            prepareSpaceHierarchy(client, roomId);
        }

        logger.info(`Attempting to get the room summary of ${roomId}`);
        const fetchSummary = (): Promise<RoomSummary | undefined> =>
            client.getRoomSummary(roomId, this.roomViewStore.getViaServers()).catch((err) => {
                logger.warn(`Failed to get the room summary of ${roomId}`, err);
                return undefined;
            });
        // An alias navigation already requested the summary alongside resolving the alias.
        const alias = this.roomViewStore.getRoomAlias();
        const prefetched = alias ? takeAliasSummary(client, alias, roomId) : undefined;
        const summaryRequest = prefetched ? prefetched.then((summary) => summary ?? fetchSummary()) : fetchSummary();
        if (seeded) await this.showRoomSummary(client, roomId, seeded, false);

        const roomSummary = await summaryRequest;
        // Keep the seeded prompt if the summary is unavailable.
        if (seeded && !roomSummary) return;
        await this.showRoomSummary(client, roomId, roomSummary, shouldPeek);
    }

    /** Present the join, Space overview or peek state for an unknown room's summary. */
    private async showRoomSummary(
        client: MatrixClient,
        roomId: string,
        roomSummary: RoomSummary | undefined,
        shouldPeek: boolean,
    ): Promise<void> {
        // The viewed room changed meanwhile, so ignore it. Read the store: a seeded summary is shown in the same
        // tick that the room ID is set, before React has applied that state.
        if (this.unmounted || this.context.client !== client || this.roomViewStore.getRoomId() !== roomId) return;
        // Sync published the room meanwhile; it now owns the view.
        if (client.getRoom(roomId)) return;
        // Share the summary so the room list can show the room before the user joins it.
        this.roomViewStore.setRoomSummary(roomId, roomSummary);

        if (roomSummary?.room_type === RoomType.Space && roomSummary.join_rule === JoinRule.Public) {
            const prepared = prepareSpaceHierarchy(client, roomId);
            this.setState({
                roomSummary,
                previewSpace: prepared.hierarchy.root,
                peekAndSummaryLoading: false,
                isPeeking: false,
            });
            return;
        }

        const alreadyJoined = roomSummary?.membership === KnownMembership.Join;
        if (!shouldPeek || !(roomSummary?.world_readable || alreadyJoined)) {
            this.setState({ roomSummary, peekAndSummaryLoading: false, isPeeking: false });
            return;
        }

        // Optional history must not hide Join after the public summary is available.
        // An already joined summary still waits for its room rather than offering Join again.
        this.setState({ roomSummary, peekAndSummaryLoading: alreadyJoined, isPeeking: true });

        try {
            logger.info(`Attempting to peek into room ${roomId}`);
            const peekedRoom = await client.peekInRoom(roomId);
            if (this.unmounted || this.state.roomId !== roomId) return;

            this.setState({ room: peekedRoom, peekAndSummaryLoading: false });
            this.onRoomLoaded(peekedRoom);
        } catch (err) {
            if (this.unmounted) return;
            // Stop peeking if anything went wrong and show the join UI instead.
            logger.warn(`Failed to peek into room ${roomId}`, err);
            this.setState({ peekAndSummaryLoading: false, isPeeking: false });
        }
    }

    /**
     * Whether the user can ask to join the room. This is true if the room is knockable and the feature is enabled.
     * Look first at the room object, then the room summary if the room is not available.
     */
    private get canAskToJoin(): boolean {
        if (!this.askToJoinEnabled) return false;

        const room = this.state.room;
        const joinRule = room ? room.getJoinRule() : this.state.roomSummary?.join_rule;
        return joinRule === JoinRule.Knock;
    }

    private shouldShowApps(room: Room): boolean {
        if (!BROWSER_SUPPORTS_SANDBOX || !room) return false;
        if (this.props.hideWidgets) return false;

        // Check if user has previously chosen to hide the app drawer for this
        // room. If so, do not show apps
        const hideWidgetKey = room.roomId + "_hide_widget_drawer";
        const hideWidgetDrawer = localStorage.getItem(hideWidgetKey);

        // If unset show the Tray
        // Otherwise (in case the user set hideWidgetDrawer by clicking the button) follow the parameter.
        const isManuallyShown = hideWidgetDrawer ? hideWidgetDrawer === "false" : true;

        const widgets = this.context.widgetLayoutStore.getContainerWidgets(room, "top");
        return isManuallyShown && widgets.length > 0;
    }

    public componentDidMount(): void {
        this.unmounted = false;
        markRoomSwitch("shell", this.roomViewStore.getRoomId());

        this.dispatcherRef = defaultDispatcher.register(this.onAction);
        if (this.context.client) {
            this.context.client.on(ClientEvent.Room, this.onRoom);
            this.context.client.on(RoomEvent.Timeline, this.onRoomTimeline);
            this.context.client.on(RoomEvent.TimelineReset, this.onRoomTimelineReset);
            this.context.client.on(RoomEvent.Name, this.onRoomName);
            this.context.client.on(RoomStateEvent.Events, this.onRoomStateEvents);
            this.context.client.on(RoomStateEvent.Update, this.onRoomStateUpdate);
            this.context.client.on(RoomEvent.MyMembership, this.onMyMembership);
            RoleStore.instance.on(RoleStoreEvent.Changed, this.onServerRolesChanged);
            ViewAsRoleStore.instance.on(ViewAsRoleStoreEvent.Changed, this.onServerRolesChanged);
            this.context.client.on(CryptoEvent.KeyBackupStatus, this.onKeyBackupStatus);
            this.context.client.on(CryptoEvent.UserTrustStatusChanged, this.onUserVerificationChanged);
            this.context.client.on(CryptoEvent.KeysChanged, this.onCrossSigningKeysChanged);
            this.context.client.on(MatrixEventEvent.Decrypted, this.onEventDecrypted);
        }
        // Start listening for RoomViewStore updates
        this.roomViewStore.on(UPDATE_EVENT, this.onRoomViewStoreUpdate);

        this.context.rightPanelStore.on(UPDATE_EVENT, this.onRightPanelStoreUpdate);
        DesktopMessageSearchStore.instance.on(DESKTOP_SEARCH_UPDATE, this.onDesktopSearchUpdate);

        WidgetEchoStore.on(UPDATE_EVENT, this.onWidgetEchoStoreUpdate);
        this.context.widgetStore.on(UPDATE_EVENT, this.onWidgetStoreUpdate);

        this.context.resizeNotifier.on("isResizing", this.onIsResizing);

        this.settingWatchers = [
            SettingsStore.watchSetting("layout", null, (...[, , , value]) => this.setState({ layout: value! })),
            SettingsStore.watchSetting("lowBandwidth", null, (...[, , , value]) =>
                this.setState({ lowBandwidth: value! }),
            ),
            SettingsStore.watchSetting("alwaysShowTimestamps", null, (...[, , , value]) =>
                this.setState({ alwaysShowTimestamps: value! }),
            ),
            SettingsStore.watchSetting("showTwelveHourTimestamps", null, (...[, , , value]) =>
                this.setState({ showTwelveHourTimestamps: value! }),
            ),
            SettingsStore.watchSetting(TimezoneHandler.USER_TIMEZONE_KEY, null, (...[, , , value]) =>
                this.setState({ userTimezone: value! }),
            ),
            SettingsStore.watchSetting("readMarkerInViewThresholdMs", null, (...[, , , value]) =>
                this.setState({ readMarkerInViewThresholdMs: value! }),
            ),
            SettingsStore.watchSetting("readMarkerOutOfViewThresholdMs", null, (...[, , , value]) =>
                this.setState({ readMarkerOutOfViewThresholdMs: value! }),
            ),
            SettingsStore.watchSetting("showHiddenEventsInTimeline", null, (...[, , , value]) =>
                this.setState({ showHiddenEvents: value! }),
            ),
            SettingsStore.watchSetting("urlPreviewsEnabled", null, this.onUrlPreviewsEnabledChange),
            SettingsStore.watchSetting("urlPreviewsEnabled_e2ee", null, this.onUrlPreviewsEnabledChange),
            SettingsStore.watchSetting("feature_dynamic_room_predecessors", null, (...[, , , value]) =>
                this.setState({ msc3946ProcessDynamicPredecessor: value! }),
            ),
        ];

        void this.onRoomViewStoreUpdate(true);
        // The composer comes a task after the messages at the earliest: keys typed until then are kept for it.
        const openedRoomId = this.roomViewStore.getRoomId();
        if (this.slicedSwitch && openedRoomId) composerKeyBuffer.expect(openedRoomId);

        const call = this.getCallForRoom();
        const callState = call?.state;
        this.setState({
            callState,
        });

        this.context.legacyCallHandler.on(LegacyCallHandlerEvent.CallState, this.onCallState);
        window.addEventListener("beforeunload", this.onPageUnload);
    }

    public shouldComponentUpdate(nextProps: IRoomProps, nextState: IRoomState): boolean {
        const hasPropsDiff = objectHasDiff(this.props, nextProps);

        const { upgradeRecommendation, ...state } = this.state;
        const { upgradeRecommendation: newUpgradeRecommendation, ...newState } = nextState;

        const hasStateDiff =
            newUpgradeRecommendation?.needsUpgrade !== upgradeRecommendation?.needsUpgrade ||
            objectHasDiff(state, newState);

        return hasPropsDiff || hasStateDiff;
    }

    public componentDidUpdate(): void {
        // Once it is known that this room shows no composer, such as for a room the user has not joined, nothing waits
        // for one.
        if (this.slicedSwitch && this.state.roomId && this.state.isRoomEncrypted !== null && !this.composerShown) {
            composerKeyBuffer.stopExpecting(this.state.roomId);
        }
        // Note: We check the ref here with a flag because componentDidMount, despite
        // documentation, does not define our messagePanel ref. It looks like our spinner
        // in render() prevents the ref from being set on first mount, so we try and
        // catch the messagePanel when it does mount. Because we only want the ref once,
        // we use a boolean flag to avoid duplicate work.
        if (this.messagePanel && this.state.atEndOfLiveTimeline === undefined) {
            this.setState({
                atEndOfLiveTimeline: this.messagePanel.isAtEndOfLiveTimeline(),
            });
        }
    }

    public componentWillUnmount(): void {
        // set a boolean to say we've been unmounted, which any pending
        // promises can use to throw away their results.
        //
        // (We could use isMounted, but facebook have deprecated that.)
        this.unmounted = true;
        this.cancelMemberPreparation?.();
        const leftRoomId = this.state.roomId ?? this.roomViewStore.getRoomId();
        if (this.slicedSwitch && leftRoomId) composerKeyBuffer.stopExpecting(leftRoomId);

        this.context.legacyCallHandler.removeListener(LegacyCallHandlerEvent.CallState, this.onCallState);

        // update the scroll map before we get unmounted
        if (this.state.roomId) {
            RoomScrollStateStore.setScrollState(this.state.roomId, this.getScrollState());
        }

        if (this.state.shouldPeek) {
            this.context.client?.stopPeeking();
        }

        // stop tracking room changes to format permalinks
        this.stopAllPermalinkCreators();

        defaultDispatcher.unregister(this.dispatcherRef);
        if (this.context.client) {
            this.context.client.removeListener(ClientEvent.Room, this.onRoom);
            this.context.client.removeListener(RoomEvent.Timeline, this.onRoomTimeline);
            this.context.client.removeListener(RoomEvent.TimelineReset, this.onRoomTimelineReset);
            this.context.client.removeListener(RoomEvent.Name, this.onRoomName);
            this.context.client.removeListener(RoomStateEvent.Events, this.onRoomStateEvents);
            this.context.client.removeListener(RoomEvent.MyMembership, this.onMyMembership);
            this.context.client.removeListener(RoomStateEvent.Update, this.onRoomStateUpdate);
            RoleStore.instance.off(RoleStoreEvent.Changed, this.onServerRolesChanged);
            ViewAsRoleStore.instance.off(ViewAsRoleStoreEvent.Changed, this.onServerRolesChanged);
            window.clearTimeout(this.timeoutEndTimer);
            this.context.client.removeListener(CryptoEvent.KeyBackupStatus, this.onKeyBackupStatus);
            this.context.client.removeListener(CryptoEvent.UserTrustStatusChanged, this.onUserVerificationChanged);
            this.context.client.removeListener(CryptoEvent.KeysChanged, this.onCrossSigningKeysChanged);
            this.context.client.removeListener(MatrixEventEvent.Decrypted, this.onEventDecrypted);
        }

        window.removeEventListener("beforeunload", this.onPageUnload);

        this.roomViewStore.off(UPDATE_EVENT, this.onRoomViewStoreUpdate);

        this.context.rightPanelStore.off(UPDATE_EVENT, this.onRightPanelStoreUpdate);
        DesktopMessageSearchStore.instance.off(DESKTOP_SEARCH_UPDATE, this.onDesktopSearchUpdate);
        WidgetEchoStore.removeListener(UPDATE_EVENT, this.onWidgetEchoStoreUpdate);
        this.context.widgetStore.removeListener(UPDATE_EVENT, this.onWidgetStoreUpdate);

        this.context.resizeNotifier.off("isResizing", this.onIsResizing);

        if (this.state.room) {
            this.context.widgetLayoutStore.off(
                WidgetLayoutStore.emissionForRoom(this.state.room),
                this.onWidgetLayoutChange,
            );
        }

        this.context.legacyCallHandler.off(LegacyCallHandlerEvent.CallState, this.onCallState);

        // cancel any pending calls to the throttled updated
        this.updateRoomMembers.cancel();
        // cancel any pending calls to the debounced search
        this.onSearchChange.cancel();

        for (const watcher of this.settingWatchers) {
            SettingsStore.unwatchSetting(watcher);
        }
        this.unwatchRoomSettings();

        if (this.viewsLocalRoom && this.state.room) {
            // clean up if this was a local room
            this.context.client?.store.removeRoom(this.state.room.roomId);
        }

        if (this.props.roomId) this.context.multiRoomViewStore.removeRoomViewStore(this.props.roomId);
    }

    private onRightPanelStoreUpdate = (): void => {
        const { roomId } = this.state;
        this.setState({
            showRightPanel: roomId ? this.context.rightPanelStore.isOpenForRoom(roomId) : false,
            rightPanelPhase: roomId ? this.context.rightPanelStore.currentCardForRoom(roomId).phase : null,
        });
    };

    private onPageUnload = (event: BeforeUnloadEvent): string | undefined => {
        if (ContentMessages.sharedInstance().getCurrentUploads().length > 0) {
            return (event.returnValue = _t("quit_warning|file_upload_in_progress"));
        } else if (this.getCallForRoom() && this.state.callState !== "ended") {
            return (event.returnValue = _t("quit_warning|call_in_progress"));
        }
    };

    private onReactKeyDown = (ev: React.KeyboardEvent): void => {
        let handled = false;

        const action = getKeyBindingsManager().getRoomAction(ev);
        switch (action) {
            case KeyBindingAction.DismissReadMarker:
                void this.messagePanel?.forgetReadMarker();
                this.jumpToLiveTimeline();
                handled = true;
                break;
            case KeyBindingAction.JumpToOldestUnread:
                this.jumpToReadMarker();
                handled = true;
                break;
            case KeyBindingAction.UploadFile: {
                defaultDispatcher.dispatch(
                    {
                        action: "upload_file",
                        context: TimelineRenderingType.Room,
                    },
                    true,
                );
                handled = true;
                break;
            }
        }

        if (handled) {
            ev.stopPropagation();
            ev.preventDefault();
        }
    };

    private onCallState = (roomId: string | null): void => {
        // don't filter out payloads for room IDs other than props.room because
        // we may be interested in the conf 1:1 room

        if (!roomId) return;
        const call = this.getCallForRoom();
        this.setState({ callState: call?.state });
    };

    private onAction = async (payload: ActionPayload): Promise<void> => {
        if (!this.context.client) return;
        switch (payload.action) {
            case Action.JoinRoomReady:
                if (payload.roomId === this.state.roomId && this.state.previewSpace?.client === this.context.client) {
                    this.setState({ previewSpaceJoinAcknowledged: payload.roomId });
                }
                break;
            case Action.JoinRoomError:
                if (payload.roomId === this.state.roomId) {
                    this.setState({ previewSpaceJoinAcknowledged: undefined });
                }
                break;
            case "message_sent":
                this.checkDesktopNotifications();
                break;
            case "post_sticker_message":
                this.injectSticker(
                    payload.data.content.url,
                    payload.data.content.info,
                    payload.data.description || payload.data.name,
                    payload.data.threadId,
                );
                break;
            case "picture_snapshot": {
                const roomId = this.getRoomId();
                if (isNotUndefined(roomId)) {
                    void ContentMessages.sharedInstance().sendContentListToRoom(
                        [payload.file],
                        roomId,
                        undefined,
                        this.state.replyToEvent,
                        this.context.client,
                    );
                }

                break;
            }
            case "notifier_enabled":
            case Action.UploadStarted:
            case Action.UploadFinished:
            case Action.UploadCanceled:
                this.forceUpdate();
                break;
            case "appsDrawer":
                this.setState({
                    showApps: payload.show,
                });
                break;
            case "reply_to_event":
                if (
                    !this.unmounted &&
                    this.state.search &&
                    payload.event?.getRoomId() === this.state.roomId &&
                    payload.context === TimelineRenderingType.Search
                ) {
                    void this.onCancelSearchClick();
                    // we don't need to re-dispatch as RoomViewStore knows to persist with context=Search also
                }
                break;
            case "MatrixActions.sync":
                if (!this.state.matrixClientIsReady) {
                    const isReadyNow = Boolean(this.context.client?.isInitialSyncComplete());
                    this.setState(
                        {
                            matrixClientIsReady: isReadyNow,
                        },
                        () => {
                            // send another "initial" RVS update to trigger peeking if needed
                            if (isReadyNow) void this.onRoomViewStoreUpdate(true);
                        },
                    );
                }
                break;

            case "local_room_event":
                this.onLocalRoomEvent(payload.roomId);
                break;

            case Action.EditEvent: {
                // Quit early if we're trying to edit events in wrong rendering context
                if (payload.timelineRenderingType !== this.state.timelineRenderingType) return;

                const roomId: string | undefined = payload.event?.getRoomId();

                if (payload.event && roomId !== this.state.roomId) {
                    // if the room is displayed in a module, we don't want to change the room view
                    if (roomId && this.roomViewStore.isRoomDisplayedInModule(roomId)) return;

                    // If the event is in a different room (e.g. because the event to be edited is being displayed
                    // in the results of an all-rooms search), we need to view that room first.
                    defaultDispatcher.dispatch<ViewRoomPayload>({
                        action: Action.ViewRoom,
                        room_id: payload.event.getRoomId(),
                        metricsTrigger: undefined,
                        deferred_action: payload,
                    });
                    return;
                }

                const editState = payload.event ? new EditorStateTransfer(payload.event) : undefined;
                this.setState(
                    {
                        editState,
                        // If a search is active (implying that the "edit" button has been pressed on one of the
                        // events in the search result), we need to close that search, because RoomSearchView
                        // doesn't handle editing and won't render the composer.
                        search: undefined,
                    },
                    () => {
                        if (payload.event) {
                            this.messagePanel?.scrollToEventIfNeeded(payload.event.getId());
                        }
                    },
                );
                break;
            }

            case Action.ComposerInsert: {
                const composerInsertPayload = payload as ComposerInsertPayload;
                if (composerInsertPayload.composerType) break;

                let timelineRenderingType = composerInsertPayload.timelineRenderingType;
                // ThreadView handles Action.ComposerInsert itself due to it having its own editState
                if (composerInsertPayload.timelineRenderingType === TimelineRenderingType.Thread) break;
                if (
                    this.state.timelineRenderingType === TimelineRenderingType.Search &&
                    composerInsertPayload.timelineRenderingType === TimelineRenderingType.Search
                ) {
                    // we don't have the composer rendered in this state, so bring it back first
                    await this.onCancelSearchClick();
                    timelineRenderingType = TimelineRenderingType.Room;
                }

                // re-dispatch to the correct composer
                defaultDispatcher.dispatch<ComposerInsertPayload>({
                    ...composerInsertPayload,
                    timelineRenderingType,
                    composerType: this.state.editState ? ComposerType.Edit : ComposerType.Send,
                });
                break;
            }

            case Action.FocusAComposer: {
                defaultDispatcher.dispatch<FocusComposerPayload>({
                    ...(payload as FocusComposerPayload),
                    // re-dispatch to the correct composer (the send message will still be on screen even when editing a message)
                    action: this.state.editState ? Action.FocusEditMessageComposer : Action.FocusSendMessageComposer,
                });
                break;
            }

            case "scroll_to_bottom":
                if (payload.timelineRenderingType === TimelineRenderingType.Room) {
                    this.messagePanel?.jumpToLiveTimeline();
                }
                break;
            case Action.ViewUser:
                // The desktop shell shows people in an anchored profile card instead of the right panel.
                if (payload.member && SettingsStore.getValue("feature_desktop_shell")) break;
                if (payload.member) {
                    if (payload.push) {
                        this.context.rightPanelStore.pushCard({
                            phase: RightPanelPhases.MemberInfo,
                            state: { member: payload.member },
                        });
                    } else {
                        this.context.rightPanelStore.setCards([
                            { phase: RightPanelPhases.RoomSummary },
                            { phase: RightPanelPhases.MemberList },
                            { phase: RightPanelPhases.MemberInfo, state: { member: payload.member } },
                        ]);
                    }
                } else {
                    this.context.rightPanelStore.showOrHidePhase(RightPanelPhases.MemberList);
                }
                break;
            case Action.View3pidInvite:
                onView3pidInvite(payload, this.context.rightPanelStore);
                break;
            case Action.FocusMessageSearch:
                // The desktop shell's header search box handles this action itself.
                if (SettingsStore.getValue("feature_desktop_shell")) break;
                if ((payload as FocusMessageSearchPayload).initialText) {
                    this.onSearch(payload.initialText);
                }
                break;
        }
    };

    private onDesktopSearchUpdate = (): void => {
        this.setState({ desktopSearchId: DesktopMessageSearchStore.instance.active?.id ?? null });
    };

    private onLocalRoomEvent(roomId: string): void {
        if (!this.context.client || !this.state.room || roomId !== this.state.room.roomId) return;
        void createRoomFromLocalRoom(this.context.client, this.state.room as LocalRoom);
    }

    private onRoomTimeline = (
        ev: MatrixEvent,
        room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        removed: boolean,
        data: IRoomTimelineData,
    ): void => {
        if (this.unmounted) return;

        // ignore events for other rooms or the notification timeline set
        if (!room || room.roomId !== this.state.room?.roomId) return;

        // ignore events from filtered timelines
        if (data.timeline.getTimelineSet() !== room.getUnfilteredTimelineSet()) return;

        if (ev.getType() === "org.matrix.room.preview_urls") {
            this.updatePreviewUrlVisibility();
        }

        if (ev.getType() === "m.room.encryption") {
            void this.updateE2EStatus(room);
            this.updatePreviewUrlVisibility();
        }

        // ignore anything but real-time updates at the end of the room:
        // updates from pagination will happen when the paginate completes.
        if (toStartOfTimeline || !data?.liveEvent) return;

        // no point handling anything while we're waiting for the join to finish:
        // we'll only be showing a spinner.
        if (this.state.joining) return;

        if (!ev.isBeingDecrypted() && !ev.isDecryptionFailure()) {
            this.handleEffects(ev);
        }

        if (this.context.client && ev.getSender() !== this.context.client.getSafeUserId()) {
            // update unread count when scrolled up
            if (!this.state.search && this.state.atEndOfLiveTimeline) {
                // no change
            } else if (!shouldHideEvent(ev, this.state)) {
                this.setState((state) => {
                    return { numUnreadMessages: state.numUnreadMessages + 1 };
                });
            }
        }
    };

    private onEventDecrypted = (ev: MatrixEvent): void => {
        if (!this.state.room || !this.state.matrixClientIsReady) return; // not ready at all
        if (ev.getRoomId() !== this.state.room.roomId) return; // not for us
        if (ev.isDecryptionFailure()) return;
        this.handleEffects(ev);
    };

    private handleEffects = (ev: MatrixEvent): void => {
        if (!this.state.room) return;
        const notifState = this.context.roomNotificationStateStore.getRoomState(this.state.room);
        if (!notifState.isUnread) return;

        CHAT_EFFECTS.forEach((effect) => {
            if (containsEmoji(ev.getContent(), effect.emojis) || ev.getContent().msgtype === effect.msgType) {
                // For initial threads launch, chat effects are disabled see #19731
                if (!ev.isRelation(THREAD_RELATION_TYPE.name)) {
                    defaultDispatcher.dispatch({ action: `effects.${effect.command}`, event: ev });
                }
            }
        });
    };

    private onRoomName = (room: Room): void => {
        if (this.state.room && room.roomId == this.state.room.roomId) {
            this.forceUpdate();
        }
    };

    private onKeyBackupStatus = (): void => {
        // Key backup status changes affect whether the in-room recovery
        // reminder is displayed.
        this.forceUpdate();
    };

    public canResetTimeline = (): boolean => {
        if (!this.messagePanel) {
            return true;
        }
        return this.messagePanel.canResetTimeline();
    };

    // called when state.room is first initialised (either at initial load,
    // after a successful peek, or after we join the room).
    private onRoomLoaded = (room: Room): void => {
        if (this.unmounted) return;

        // Store the inviter so that we can know who invited us to this room even if
        // the membership event changes.
        this.inviter = this.getInviterFromRoom(room);

        // Attach a widget store listener only when we get a room
        this.context.widgetLayoutStore.on(WidgetLayoutStore.emissionForRoom(room), this.onWidgetLayoutChange);

        this.calculatePeekRules(room);
        this.loadMembersIfJoined(room);
        void this.calculateRecommendedVersion(room);
        this.updatePermissions(room);
        this.checkWidgets(room);
        void this.updateRoomEncrypted(room);

        if (
            this.getMainSplitContentType(room) !== MainSplitContentType.Timeline &&
            this.context.roomNotificationStateStore.getRoomState(room).isUnread &&
            // A voice channel opens on its call alone, as on Discord: its chat is opened from the header when wanted.
            !(SettingsStore.getValue("feature_desktop_shell") && room.isCallRoom())
        ) {
            // Automatically open the chat panel to make unread messages easier to discover
            this.context.rightPanelStore.setCard({ phase: RightPanelPhases.Timeline }, true, room.roomId);
        }

        this.setState({
            tombstone: this.getRoomTombstone(room),
            liveTimeline: room.getLiveTimeline(),
        });
    };

    private onRoomTimelineReset = (room?: Room): void => {
        if (room && room.roomId === this.state.room?.roomId && room.getLiveTimeline() !== this.state.liveTimeline) {
            logger.log(`Live timeline of ${room.roomId} was reset`);
            this.setState({ liveTimeline: room.getLiveTimeline() });
        }
    };

    private getRoomTombstone(room = this.state.room): MatrixEvent | undefined {
        return room?.currentState.getStateEvents(EventType.RoomTombstone, "") ?? undefined;
    }

    /**
     * Ask whether the room is encrypted, and which check answers: only the newest check's answer is shown (see
     * {@link showEncryption}), as an older one can come back later. A check of the same room still waiting for crypto
     * answers every caller meanwhile, such as the room being set up and the room view store's update, unless `fresh`
     * asks again because the room's encryption has changed since. Without crypto the room's state answers, and for a
     * room not known the answer is `null`: not known either.
     */
    private async getIsRoomEncrypted(
        roomId = this.state.roomId,
        fresh = false,
    ): Promise<{ check: number; encrypted: boolean | null }> {
        const room = roomId ? this.context.client?.getRoom(roomId) : null;
        const crypto = this.context.client?.getCrypto();
        if (!room) return { check: ++this.encryptionChecks, encrypted: null };
        if (!crypto) return { check: ++this.encryptionChecks, encrypted: room.hasEncryptionStateEvent() };

        let pending = this.pendingEncryptionCheck;
        if (fresh || pending?.room !== room) {
            const started = { room, check: ++this.encryptionChecks, result: isRoomEncrypted(room, crypto) };
            const settled = (): void => {
                if (this.pendingEncryptionCheck === started) this.pendingEncryptionCheck = undefined;
            };
            started.result.then(settled, settled);
            this.pendingEncryptionCheck = pending = started;
        }
        return { check: pending.check, encrypted: await pending.result };
    }

    /**
     * Show whether the room is encrypted as `check` answered, unless a newer check has started since: an older answer
     * can predate the room being encrypted. URL previews follow it, and an encrypted room shows its last known trust
     * shield, or a warning, until the shield is worked out again. A room not known shows as not encrypted, while its
     * URL previews stay off.
     * @returns Whether the answer was shown.
     */
    private showEncryption(check: number, encrypted: boolean | null, roomId = this.state.roomId): boolean {
        if (this.unmounted || check !== this.encryptionChecks) return false;
        this.checkedEncryption = encrypted;
        this.setState({
            isRoomEncrypted: encrypted ?? false,
            showUrlPreview: this.getPreviewUrlVisibility(),
            ...(encrypted && roomId && { e2eStatus: RoomView.e2eStatusCache.get(roomId) ?? E2EStatus.Warning }),
        });
        return true;
    }

    private async calculateRecommendedVersion(room: Room): Promise<void> {
        const upgradeRecommendation = await room.getRecommendedVersion();
        if (this.unmounted) return;
        this.setState({ upgradeRecommendation });
    }

    private loadMembersIfJoined(room: Room): void {
        this.cancelMemberPreparation?.();
        if (room.hasEncryptionStateEvent()) {
            void this.hydrateMembersIfJoined(room);
        } else {
            this.cancelMemberPreparation = deferRoomEntryWork(this.context.client!, room.roomId, () => {
                if (!this.unmounted) void this.hydrateMembersIfJoined(room);
            });
        }
    }

    private async hydrateMembersIfJoined(room: Room): Promise<void> {
        // lazy load members if enabled
        if (this.context.client?.hasLazyLoadMembersEnabled()) {
            if (room && room.getMyMembership() === KnownMembership.Join) {
                try {
                    await this.context.memberListStore.ensureMembersLoaded(room.roomId);
                    if (!this.unmounted) {
                        this.setState({ membersLoaded: true });
                    }
                } catch (err) {
                    const errorMessage = `Fetching room members for ${room.roomId} failed. Room members will appear incomplete.`;
                    logger.error(errorMessage);
                    logger.error(err);
                }
            }
        }
    }

    private calculatePeekRules(room: Room): void {
        const historyVisibility = room.currentState.getStateEvents(EventType.RoomHistoryVisibility, "");
        this.setState({
            canPeek: historyVisibility?.getContent().history_visibility === HistoryVisibility.WorldReadable,
        });
    }

    private updatePreviewUrlVisibility(): void {
        this.setState({ showUrlPreview: this.getPreviewUrlVisibility() });
    }

    /**
     * Whether to show URL previews, which ask the homeserver about the links in messages: by the setting for encrypted
     * rooms or the one for other rooms, as last answered while this view was shown (see {@link checkedEncryption}).
     * Until then they stay off: a room whose encryption is not yet known may be encrypted.
     */
    private getPreviewUrlVisibility(): boolean {
        if (this.checkedEncryption === null) return false;
        return SettingsStore.getValue(this.checkedEncryption ? "urlPreviewsEnabled_e2ee" : "urlPreviewsEnabled");
    }

    private onRoom = (room: Room): void => {
        if (!room || room.roomId !== this.state.roomId) {
            return;
        }

        // Detach the listener if the room is changing for some reason
        if (this.state.room) {
            this.context.widgetLayoutStore.off(
                WidgetLayoutStore.emissionForRoom(this.state.room),
                this.onWidgetLayoutChange,
            );
        }

        this.setState(
            {
                room: room,
            },
            () => {
                this.onRoomLoaded(room);
            },
        );
    };

    private onUserVerificationChanged = (userId: string): void => {
        const room = this.state.room;
        if (!room || !room.currentState.getMember(userId)) {
            return;
        }
        void this.updateE2EStatus(room);
    };

    private onCrossSigningKeysChanged = (): void => {
        const room = this.state.room;
        if (room) {
            void this.updateE2EStatus(room);
        }
    };

    private async updateE2EStatus(room: Room): Promise<void> {
        if (!this.context.client || !this.state.isRoomEncrypted) return;
        const e2eStatus = await this.cacheAndGetE2EStatus(room, this.context.client);
        if (this.unmounted) return;
        this.setState({ e2eStatus });
    }

    private async cacheAndGetE2EStatus(room: Room, client: MatrixClient): Promise<E2EStatus> {
        let e2eStatus = RoomView.e2eStatusCache.get(room.roomId);
        // set the state immediately then update, so we don't scare the user into thinking the room is unencrypted
        if (e2eStatus) this.setState({ e2eStatus });

        e2eStatus = await shieldStatusForRoom(client, room);
        RoomView.e2eStatusCache.set(room.roomId, e2eStatus);
        return e2eStatus;
    }

    private onUrlPreviewsEnabledChange = (): void => {
        this.updatePreviewUrlVisibility();
    };

    private onRoomStateEvents = async (ev: MatrixEvent, state: RoomState): Promise<void> => {
        // ignore if we don't have a room yet
        if (!this.state.room || this.state.room.roomId !== state.roomId || !this.context.client) return;

        switch (ev.getType()) {
            case EventType.RoomTombstone:
                this.setState({ tombstone: this.getRoomTombstone() });
                break;
            case EventType.RoomEncryption: {
                // The room may have just been encrypted: URL previews stop at once, until crypto has answered.
                this.checkedEncryption = null;
                this.updatePreviewUrlVisibility();
                // Crypto takes in the event before the room's state does, so a check asked now has its answer.
                await this.updateRoomEncrypted(this.state.room, true);
                break;
            }
            default:
                this.updatePermissions(this.state.room);
        }
    };

    /**
     * Show whether the room is encrypted, then, for an encrypted room, work out its trust shield.
     * @param fresh - Ask crypto again rather than share a check already waiting, as the room's encryption changed.
     */
    private async updateRoomEncrypted(room = this.state.room, fresh = false): Promise<void> {
        const client = this.context.client;
        if (!room || !client) return;

        const { check, encrypted } = await this.getIsRoomEncrypted(room.roomId, fresh);
        // Shown before the shield is worked out, which can take a while: URL previews must not wait for it.
        this.showEncryption(check, encrypted, room.roomId);
        // The shield is worked out even when a newer check answers, as the room view store's do not work it out, and
        // encryption cannot be turned off again: the room stays encrypted.
        if (!encrypted) return;
        const e2eStatus = await this.cacheAndGetE2EStatus(room, client);
        // Unless a newer answer has said since that the room is not encrypted, as one without crypto can.
        if (!this.unmounted && this.checkedEncryption !== false) this.setState({ e2eStatus });
    }

    private onRoomStateUpdate = (state: RoomState): void => {
        // ignore members in other rooms
        if (state.roomId !== this.state.room?.roomId) {
            return;
        }

        this.updateRoomMembers();
    };

    private onMyMembership = (room: Room): void => {
        if (room.roomId === this.state.roomId) {
            this.forceUpdate();
            this.loadMembersIfJoined(room);
            this.updatePermissions(room);
        }
    };

    /** A timeout in the room's server takes effect, or is lifted, before the room's levels catch up. */
    private onServerRolesChanged = (): void => {
        if (this.state.room) this.updatePermissions(this.state.room);
    };

    /** Looks at the permissions again when the user's timeout ends. */
    private timeoutEndTimer?: number;

    private updatePermissions(room: Room): void {
        if (room && this.context.client) {
            const me = this.context.client.getSafeUserId();
            // A timed-out member's own app holds back at once, even before someone with the power to change the
            // room's levels has carried the timeout into them.
            const timeoutEnd = myTimeoutEnd(this.context.client, room);
            window.clearTimeout(this.timeoutEndTimer);
            if (timeoutEnd !== undefined) {
                this.timeoutEndTimer = window.setTimeout(
                    () => this.state.room && this.updatePermissions(this.state.room),
                    Math.min(timeoutEnd - Date.now() + 100, 2 ** 31 - 1),
                );
            }
            const timedOut = timeoutEnd !== undefined;
            // Viewing the server as some roles, the room also holds back what those roles may not do.
            const viewedAs = viewedAsPermissions(this.context.client, room);
            const canReact =
                !timedOut &&
                (!viewedAs || viewedAs.has("add_reactions")) &&
                room.getMyMembership() === KnownMembership.Join &&
                room.currentState.maySendEvent(EventType.Reaction, me);
            const canSendMessages = !timedOut && (!viewedAs || viewedAs.has("send_messages")) && room.maySendMessage();
            const canSelfRedact = room.currentState.maySendEvent(EventType.RoomRedaction, me);

            this.setState({
                canReact,
                canSendMessages,
                canSelfRedact,
            });
        }
    }

    // rate limited because a power level change will emit an event for every member in the room.
    private updateRoomMembers = throttle(
        () => {
            if (!this.state.room) return;
            this.updateDMState();
            void this.updateE2EStatus(this.state.room);
        },
        500,
        { leading: true, trailing: true },
    );

    private checkDesktopNotifications(): void {
        if (!this.state.room) return;
        const memberCount = this.state.room.getJoinedMemberCount() + this.state.room.getInvitedMemberCount();
        // if they are not alone prompt the user about notifications so they don't miss replies
        if (memberCount > 1 && this.context.notifier.shouldShowPrompt()) {
            showNotificationsToast(this.context.notifier, true);
        }
    }

    private updateDMState(): void {
        const room = this.state.room;
        if (room?.getMyMembership() != KnownMembership.Join) {
            return;
        }
        const dmInviter = room?.getDMInviter();
        if (dmInviter) {
            void Rooms.setDMRoom(room.client, room.roomId, dmInviter);
        }
    }

    private onJoinButtonClicked = (): void => {
        // If the user is a ROU, allow them to transition to a PWLU
        if (this.context.client?.isGuest()) {
            // Join this room once the user has registered and logged in
            // (If we failed to peek, we may not have a valid room object.)
            defaultDispatcher.dispatch<DoAfterSyncPreparedPayload<ViewRoomPayload>>({
                action: Action.DoAfterSyncPrepared,
                deferred_action: {
                    action: Action.ViewRoom,
                    room_id: this.getRoomId(),
                    metricsTrigger: undefined,
                },
            });
            defaultDispatcher.dispatch({ action: "require_registration" });
        } else {
            void Promise.resolve().then(() => {
                const signUrl = this.props.threepidInvite?.signUrl;
                const roomId = this.getRoomId();
                if (isNotUndefined(roomId)) {
                    defaultDispatcher.dispatch<JoinRoomPayload>({
                        action: Action.JoinRoom,
                        roomId,
                        opts: { inviteSignUrl: signUrl },
                        metricsTrigger:
                            this.state.room?.getMyMembership() === KnownMembership.Invite ? "Invite" : "RoomPreview",
                        canAskToJoin: this.canAskToJoin,
                    });
                }

                return Promise.resolve();
            });
        }
    };

    private onMessageListScroll = (): void => {
        if (this.messagePanel?.isAtEndOfLiveTimeline()) {
            this.setState({
                numUnreadMessages: 0,
                atEndOfLiveTimeline: true,
            });
        } else {
            this.setState({
                atEndOfLiveTimeline: false,
            });
        }
        this.updateTopUnreadMessagesBar();
    };

    private resetJumpToEvent = (eventId?: string): void => {
        if (
            this.state.initialEventId &&
            this.state.initialEventScrollIntoView &&
            this.state.initialEventId === eventId
        ) {
            debuglog("Removing scroll_into_view flag from initial event");
            defaultDispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: this.getRoomId(),
                event_id: this.state.initialEventId,
                highlighted: this.state.isInitialEventHighlighted,
                scroll_into_view: false,
                replyingToEvent: this.state.replyToEvent,
                metricsTrigger: undefined, // room doesn't change
            });
        }
    };

    private injectSticker(url: string, info: object, text: string, threadId: string | null): void {
        const roomId = this.getRoomId();
        if (!this.context.client || !roomId) return;
        if (this.context.client.isGuest()) {
            defaultDispatcher.dispatch({ action: "require_registration" });
            return;
        }

        ContentMessages.sharedInstance()
            .sendStickerContentToRoom(url, roomId, threadId, info, text, this.context.client)
            .then(undefined, (error) => {
                if (error.name === "UnknownDeviceError") {
                    // Let the staus bar handle this
                    return;
                }
            });
    }

    private onSearch = (term: string, scope = SearchScope.Room): void => {
        const roomId = scope === SearchScope.Room ? this.getRoomId() : undefined;
        debuglog("sending search request");
        const abortController = new AbortController();
        const promise = eventSearch(this.context.client!, term, roomId, abortController.signal);

        this.setState({
            timelineRenderingType: TimelineRenderingType.Search,
            search: {
                // make sure that we don't end up showing results from
                // an aborted search by keeping a unique id.
                searchId: new Date().getTime(),
                roomId,
                term,
                scope,
                promise,
                abortController,
            },
        });
    };

    private onSearchScopeChange = (scope: SearchScope): void => {
        this.onSearch(this.state.search?.term ?? "", scope);
    };

    private onSearchUpdate = (inProgress: boolean, searchResults: ISearchResults | null, error: Error | null): void => {
        this.setState({
            search: {
                ...this.state.search!,
                count: searchResults?.count,
                error: error ?? undefined,
                inProgress,
            },
        });
    };

    private onForgetClick = (): void => {
        defaultDispatcher.dispatch({
            action: "forget_room",
            room_id: this.getRoomId(),
        });
    };

    private getInviterFromRoom(room: Room): string | undefined {
        const ownUserId = this.context.client?.getSafeUserId();
        if (!ownUserId) return;

        const myMember = room.getMember(ownUserId);
        const memberEvent = myMember?.events.member;
        const senderId = memberEvent?.getSender();

        if (memberEvent?.getContent().membership === KnownMembership.Invite) return senderId;
    }

    private onDeclineAndBlockButtonClicked = async (): Promise<void> => {
        if (!this.state.room || !this.context.client) return;

        const [shouldReject, ignoreUser, reportRoom] = await Modal.createDialog(DeclineAndBlockInviteDialog, {
            roomName: this.state.room.name,
        }).finished;
        if (!shouldReject) {
            return;
        }

        this.setState({
            rejecting: true,
        });

        const actions: Promise<unknown>[] = [];

        if (ignoreUser) {
            const doIgnore = async (): Promise<void> => {
                const ownUserId = this.context.client!.getSafeUserId();
                if (!this.inviter || this.inviter === ownUserId) {
                    // This is unlikely to happen since we cache the inviter as early as possible.
                    // However, we still do this check here to be double sure.
                    throw new CannotDetermineUserError(
                        "Cannot determine which user to ignore since the member event has changed.",
                    );
                }
                const ignoredUsers = this.context.client!.getIgnoredUsers();
                ignoredUsers.push(this.inviter); // de-duped internally in the js-sdk
                await this.context.client!.setIgnoredUsers(ignoredUsers);
            };
            actions.push(doIgnore());
        }

        if (reportRoom !== false) {
            actions.push(this.context.client.reportRoom(this.state.room.roomId, reportRoom!));
        }

        actions.push(this.context.client.leave(this.state.room.roomId));
        try {
            await Promise.all(actions);
            defaultDispatcher.dispatch({ action: Action.ViewHomePage });
            this.setState({
                rejecting: false,
            });
        } catch (error) {
            logger.error(`Failed to reject invite: ${error}`);

            let msg: string = "";
            if (error instanceof CannotDetermineUserError) {
                msg = _t("room|failed_determine_user");
            } else if (error instanceof Error) {
                msg = error.message;
            } else {
                msg = JSON.stringify(error);
            }
            Modal.createDialog(ErrorDialog, {
                title: _t("room|failed_reject_invite"),
                description: msg,
            });

            this.setState({
                rejecting: false,
            });
        }
    };

    private onDeclineButtonClicked = async (): Promise<void> => {
        if (!this.state.room || !this.context.client) {
            return;
        }
        try {
            this.setState({
                rejecting: true,
            });
            await this.context.client.leave(this.state.room.roomId);
            defaultDispatcher.dispatch({ action: Action.ViewHomePage });
            this.setState({
                rejecting: false,
            });
        } catch (error) {
            logger.error(`Failed to reject invite: ${error}`);

            const msg = error instanceof Error ? error.message : JSON.stringify(error);
            Modal.createDialog(ErrorDialog, {
                title: _t("room|failed_reject_invite"),
                description: msg,
            });

            this.setState({
                rejecting: false,
            });
        }
    };

    private onRejectThreepidInviteButtonClicked = (): void => {
        // We can reject 3pid invites in the same way that we accept them,
        // using /leave rather than /join. In the short term though, we
        // just ignore them.
        // https://github.com/vector-im/vector-web/issues/1134
        defaultDispatcher.fire(Action.ViewRoomDirectory);
    };

    private onSearchChange = debounce((term: string): void => {
        this.onSearch(term);
    }, 300);

    private onCancelSearchClick = (): Promise<void> => {
        return new Promise<void>((resolve) => {
            this.setState(
                {
                    timelineRenderingType: TimelineRenderingType.Room,
                    search: undefined,
                },
                resolve,
            );
        });
    };

    // jump down to the bottom of this room, where new events are arriving
    private jumpToLiveTimeline = (): void => {
        if (this.state.initialEventId && this.state.isInitialEventHighlighted) {
            // If we were viewing a highlighted event, firing view_room without
            // an event will take care of both clearing the URL fragment and
            // jumping to the bottom
            defaultDispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: this.getRoomId(),
                metricsTrigger: undefined, // room doesn't change
            });
        } else {
            // Otherwise we have to jump manually
            this.messagePanel?.jumpToLiveTimeline();
            defaultDispatcher.fire(Action.FocusSendMessageComposer);
        }
    };

    // jump up to wherever our read marker is
    private jumpToReadMarker = (): void => {
        this.messagePanel?.jumpToReadMarker();
    };

    // update the read marker to match the read-receipt
    private forgetReadMarker = (ev: ButtonEvent): void => {
        ev.stopPropagation();
        void this.messagePanel?.forgetReadMarker();
    };

    // decide whether or not the top 'unread messages' bar should be shown
    private updateTopUnreadMessagesBar = (): void => {
        if (!this.messagePanel) {
            return;
        }

        const showBar = this.messagePanel.canJumpToReadMarker();
        if (this.state.showTopUnreadMessagesBar != showBar) {
            this.setState({ showTopUnreadMessagesBar: showBar });
        }
    };

    // get the current scroll position of the room, so that it can be
    // restored when we switch back to it.
    //
    private getScrollState(): ScrollState | null {
        const messagePanel = this.messagePanel;
        if (!messagePanel) return null;

        // if we're following the live timeline, we want to return null; that
        // means that, if we switch back, we will jump to the read-up-to mark.
        //
        // That should be more intuitive than slavishly preserving the current
        // scroll state, in the case where the room advances in the meantime
        // (particularly in the case that the user reads some stuff on another
        // device).
        //
        if (this.state.atEndOfLiveTimeline) {
            return null;
        }

        const scrollState = messagePanel.getScrollState?.();

        // getScrollState on TimelinePanel *may* return null, so guard against that
        if (!scrollState || scrollState.stuckAtBottom) {
            // we don't really expect to be in this state, but it will
            // occasionally happen when no scroll state has been set on the
            // messagePanel (ie, we didn't have an initial event (so it's
            // probably a new room), there has been no user-initiated scroll, and
            // no read-receipts have arrived to update the scroll position).
            //
            // Return null, which will cause us to scroll to last unread on
            // reload.
            return null;
        }

        return {
            focussedEvent: scrollState.trackedScrollToken,
            pixelOffset: scrollState.pixelOffset,
        };
    }

    private onStatusBarVisible = (): void => {
        if (this.unmounted || this.state.statusBarVisible) return;
        this.setState({ statusBarVisible: true });
    };

    private onStatusBarHidden = (): void => {
        // This is currently not desired as it is annoying if it keeps expanding and collapsing
        if (this.unmounted || !this.state.statusBarVisible) return;
        this.setState({ statusBarVisible: false });
    };

    /**
     * called by the parent component when PageUp/Down/etc is pressed.
     *
     * We pass it down to the scroll panel.
     */
    public handleScrollKey = (ev: React.KeyboardEvent | KeyboardEvent): void => {
        let panel: ScrollPanel | RoomMessagePanel | undefined;
        if (this.searchResultsPanel.current) {
            panel = this.searchResultsPanel.current;
        } else if (this.messagePanel) {
            panel = this.messagePanel;
        }

        panel?.handleScrollKey(ev);
    };

    /**
     * get any current call for this room
     */
    private getCallForRoom(): MatrixCall | null {
        if (!this.state.room) {
            return null;
        }
        return this.context.legacyCallHandler.getCallForRoom(this.state.room.roomId);
    }

    // this has to be a proper method rather than an unnamed function,
    // otherwise react calls it with null on each update.
    private gatherTimelinePanelRef = (r: RoomMessagePanel | null): void => {
        this.messagePanel = r;
    };

    private getOldRoom(): Room | null {
        const { roomId } = this.state.room?.findPredecessor(this.state.msc3946ProcessDynamicPredecessor) || {};
        return this.context.client?.getRoom(roomId) || null;
    }

    public getHiddenHighlightCount(): number {
        const oldRoom = this.getOldRoom();
        if (!oldRoom) return 0;
        return oldRoom.getUnreadNotificationCount(NotificationCountType.Highlight);
    }

    public onHiddenHighlightsClick = (): void => {
        const oldRoom = this.getOldRoom();
        if (!oldRoom) return;
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: oldRoom.roomId,
            metricsTrigger: "Predecessor",
        });
    };

    private get messagePanelClassNames(): string {
        return classNames("mx_RoomView_messagePanel", {
            mx_IRCLayout: this.state.layout === Layout.IRC,
        });
    }

    private onMeasurement = (narrow: boolean): void => {
        this.setState({ narrow });
    };

    private get viewsLocalRoom(): boolean {
        return isLocalRoom(this.state.room);
    }

    private get permalinkCreator(): RoomPermalinkCreator {
        return this.getPermalinkCreatorForRoom();
    }

    private renderLocalRoomView(localRoom: LocalRoom): ReactNode {
        return (
            <ScopedRoomContextProvider {...this.state} roomViewStore={this.roomViewStore}>
                <LocalRoomView
                    e2eStatus={this.state.e2eStatus}
                    localRoom={localRoom}
                    resizeNotifier={this.context.resizeNotifier}
                    permalinkCreator={this.permalinkCreator}
                    roomView={this.roomView}
                />
            </ScopedRoomContextProvider>
        );
    }

    private renderWaitingForThirdPartyRoomView(inviteEvent: MatrixEvent): ReactNode {
        return (
            <ScopedRoomContextProvider {...this.state} roomViewStore={this.roomViewStore}>
                <WaitingForThirdPartyRoomView
                    resizeNotifier={this.context.resizeNotifier}
                    roomView={this.roomView}
                    inviteEvent={inviteEvent}
                />
            </ScopedRoomContextProvider>
        );
    }

    /**
     * Handles the submission of a request to join a room.
     *
     * @param {string} reason - An optional reason for the request to join.
     * @returns {void}
     */
    private onSubmitAskToJoin = (reason?: string): void => {
        const roomId = this.getRoomId();

        if (isNotUndefined(roomId)) {
            defaultDispatcher.dispatch<SubmitAskToJoinPayload>({
                action: Action.SubmitAskToJoin,
                roomId,
                opts: { reason },
            });
        }
    };

    /**
     * Handles the cancellation of a request to join a room.
     *
     * @returns {void}
     */
    private onCancelAskToJoin = (): void => {
        const roomId = this.getRoomId();

        if (isNotUndefined(roomId)) {
            defaultDispatcher.dispatch<CancelAskToJoinPayload>({
                action: Action.CancelAskToJoin,
                roomId,
            });
        }
    };

    /**
     * Handles the focus event on the RoomView component.
     *
     * Sends read receipts and updates the read marker if the
     * disableReadReceiptsAndMarkersOnActivity prop is set.
     */
    private onFocus = (): void => {
        if (this.props.enableReadReceiptsAndMarkersOnActivity) return;

        void this.messagePanel?.sendReadReceipts();
        void this.messagePanel?.updateReadMarker();
    };

    public render(): ReactNode {
        this.composerShown = false;
        if (!this.context.client) return null;
        const { isRoomEncrypted } = this.state;
        const isRoomEncryptionLoading = isRoomEncrypted === null;

        if (this.state.room instanceof LocalRoom) {
            // While the actual room is being created this keeps showing, with the messages sent so far.
            return this.renderLocalRoomView(this.state.room);
        }

        if (this.state.room) {
            const { shouldEncrypt, inviteEvent } = shouldEncryptRoomWithSingle3rdPartyInvite(this.state.room);

            if (shouldEncrypt) {
                return this.renderWaitingForThirdPartyRoomView(inviteEvent);
            }
        }

        if (
            this.state.previewSpace &&
            this.state.previewSpace.client === this.context.client &&
            this.state.previewSpace.roomId === this.state.roomId &&
            !this.props.forceTimeline &&
            (!this.state.room ||
                !this.state.matrixClientIsReady ||
                this.state.room.getMyMembership() !== KnownMembership.Join)
        ) {
            const acknowledged = this.state.previewSpaceJoinAcknowledged === this.state.roomId;
            const joinedSummary = this.state.roomSummary?.membership === KnownMembership.Join;
            return (
                <ScopedRoomContextProvider {...this.state} roomViewStore={this.roomViewStore}>
                    <div className="mx_RoomView">
                        <ErrorBoundary>
                            <RoomPreviewBar
                                onJoinClick={acknowledged || joinedSummary ? undefined : this.onJoinButtonClicked}
                                canPreview={false}
                                error={this.state.roomLoadError}
                                roomAlias={this.state.roomAlias}
                                joining={this.state.joining || acknowledged}
                                loading={acknowledged || joinedSummary}
                                oobData={this.props.oobData}
                                roomId={this.state.roomId}
                            />
                            <main className="mx_SpaceRoomView">
                                <MainSplit analyticsRoomType="space">
                                    <div className="mx_SpaceRoomView_landing">
                                        <SpaceHierarchy space={this.state.previewSpace} showRoom={showRoom} />
                                    </div>
                                </MainSplit>
                            </main>
                        </ErrorBoundary>
                    </div>
                </ScopedRoomContextProvider>
            );
        }

        if (!this.state.room) {
            // A public summary can offer Join while account discovery continues. A joined
            // summary must keep waiting for sync rather than offer to join the room again.
            const canShowJoinPreview =
                this.context.client.clientRunning &&
                this.state.roomSummary !== undefined &&
                this.state.roomSummary.membership !== KnownMembership.Join;
            const waitingForClient = !this.state.matrixClientIsReady && !canShowJoinPreview;
            const loading = waitingForClient || this.state.roomLoading || this.state.peekAndSummaryLoading;
            if (loading) {
                // Assume preview loading if we don't have a ready client or a room ID (still resolving the alias)
                const previewLoading = waitingForClient || !this.state.roomId || this.state.peekAndSummaryLoading;
                return (
                    <div className="mx_RoomView">
                        <ErrorBoundary>
                            <RoomPreviewBar
                                canPreview={false}
                                previewLoading={previewLoading && !this.state.roomLoadError}
                                error={this.state.roomLoadError}
                                loading={loading}
                                joining={this.state.joining}
                                oobData={this.props.oobData}
                                roomId={this.state.roomId}
                            />
                        </ErrorBoundary>
                    </div>
                );
            } else {
                let inviterName: string | undefined;
                if (this.props.oobData) {
                    inviterName = this.props.oobData.inviterName;
                }
                const invitedEmail = this.props.threepidInvite?.toEmail;

                // We have no room object for this room, only the ID.
                // We've got to this room by following a link, possibly a third party invite.
                const roomAlias = this.state.roomAlias;
                return (
                    <div className="mx_RoomView">
                        <ErrorBoundary>
                            <RoomPreviewBar
                                onJoinClick={this.onJoinButtonClicked}
                                onForgetClick={this.onForgetClick}
                                onDeclineClick={this.onRejectThreepidInviteButtonClicked}
                                canPreview={false}
                                error={this.state.roomLoadError}
                                roomAlias={roomAlias}
                                joining={this.state.joining}
                                inviterName={inviterName}
                                invitedEmail={invitedEmail}
                                oobData={this.props.oobData}
                                signUrl={this.props.threepidInvite?.signUrl}
                                roomId={this.state.roomId}
                                promptAskToJoin={this.canAskToJoin || this.state.promptAskToJoin}
                                onSubmitAskToJoin={this.onSubmitAskToJoin}
                                onCancelAskToJoin={this.onCancelAskToJoin}
                            />
                        </ErrorBoundary>
                    </div>
                );
            }
        }

        if (!this.state.matrixClientIsReady) {
            return (
                <div className="mx_RoomView">
                    <RoomPreviewBar canPreview={false} previewLoading loading roomId={this.state.roomId} />
                </div>
            );
        }

        const myMembership = this.state.room.getMyMembership();
        if (isVideoRoom(this.state.room) && myMembership !== KnownMembership.Join) {
            return (
                <ErrorBoundary>
                    <div className="mx_MainSplit">
                        <RoomPreviewCard
                            room={this.state.room}
                            onJoinButtonClicked={this.onJoinButtonClicked}
                            onRejectButtonClicked={this.onDeclineButtonClicked}
                        />
                    </div>
                    ;
                </ErrorBoundary>
            );
        }

        // SpaceRoomView handles invites itself
        if (myMembership === KnownMembership.Invite && !this.state.room.isSpaceRoom()) {
            if (this.state.joining || this.state.rejecting) {
                return (
                    <ErrorBoundary>
                        <RoomPreviewBar
                            canPreview={false}
                            error={this.state.roomLoadError}
                            joining={this.state.joining}
                            rejecting={this.state.rejecting}
                            roomId={this.state.roomId}
                        />
                    </ErrorBoundary>
                );
            } else {
                const myUserId = this.context.client.getSafeUserId();
                const myMember = this.state.room.getMember(myUserId);
                const inviteEvent = myMember ? myMember.events.member : null;
                let inviterName = _t("room|inviter_unknown");
                if (inviteEvent) {
                    inviterName = inviteEvent.sender?.name ?? inviteEvent.getSender()!;
                }

                // We deliberately don't try to peek into invites, even if we have permission to peek
                // as they could be a spam vector.
                // XXX: in future we could give the option of a 'Preview' button which lets them view anyway.

                // We have a regular invite for this room.
                return (
                    <div className="mx_RoomView">
                        <ErrorBoundary>
                            <RoomPreviewBar
                                onJoinClick={this.onJoinButtonClicked}
                                onForgetClick={this.onForgetClick}
                                onDeclineClick={this.onDeclineButtonClicked}
                                onDeclineAndBlockClick={this.onDeclineAndBlockButtonClicked}
                                inviterName={inviterName}
                                canPreview={false}
                                joining={this.state.joining}
                                room={this.state.room}
                                roomId={this.state.roomId}
                            />
                        </ErrorBoundary>
                    </div>
                );
            }
        }

        if (
            this.canAskToJoin &&
            ([KnownMembership.Knock, KnownMembership.Leave] as Array<string>).includes(myMembership)
        ) {
            return (
                <div className="mx_RoomView">
                    <ErrorBoundary>
                        <RoomPreviewBar
                            onJoinClick={this.onJoinButtonClicked}
                            room={this.state.room}
                            canAskToJoinAndMembershipIsLeave={myMembership === KnownMembership.Leave}
                            promptAskToJoin={this.state.promptAskToJoin}
                            knocked={myMembership === KnownMembership.Knock}
                            onSubmitAskToJoin={this.onSubmitAskToJoin}
                            onCancelAskToJoin={this.onCancelAskToJoin}
                            onForgetClick={this.onForgetClick}
                        />
                    </ErrorBoundary>
                </div>
            );
        }

        // We have successfully loaded this room, and are not previewing.
        // Display the "normal" room view.

        let activeCall: MatrixCall | null = null;
        {
            // New block because this variable doesn't need to hang around for the rest of the function
            const call = this.getCallForRoom();
            if (call && this.state.callState !== "ended" && this.state.callState !== "ringing") {
                activeCall = call;
            }
        }

        let statusBar: JSX.Element | undefined;
        let isStatusAreaExpanded = true;

        if (ContentMessages.sharedInstance().getCurrentUploads().length > 0) {
            statusBar = <UploadBar room={this.state.room} />;
        } else if (!this.state.search) {
            isStatusAreaExpanded = this.state.statusBarVisible;
            statusBar = (
                <RoomStatusBarWrappedView
                    room={this.state.room}
                    onVisible={this.onStatusBarVisible}
                    onHidden={this.onStatusBarHidden}
                />
            );
        }

        const statusBarAreaClass = classNames("mx_RoomView_statusArea", {
            mx_RoomView_statusArea_expanded: isStatusAreaExpanded,
        });

        // if statusBar does not exist then statusBarArea is blank and takes up unnecessary space on the screen
        // show statusBarArea only if statusBar is present
        const statusBarArea = statusBar && (
            <div role="region" className={statusBarAreaClass} aria-label={_t("a11y|room_status_bar")}>
                <div className="mx_RoomView_statusAreaBox">
                    <div className="mx_RoomView_statusAreaBox_line" />
                    {statusBar}
                </div>
            </div>
        );

        const roomVersionRecommendation = this.state.upgradeRecommendation;
        const showRoomUpgradeBar =
            roomVersionRecommendation &&
            roomVersionRecommendation.needsUpgrade &&
            this.state.room.userMayUpgradeRoom(this.context.client.getSafeUserId());

        const hiddenHighlightCount = this.getHiddenHighlightCount();

        let aux: JSX.Element | undefined;
        let previewBar;
        if (this.state.timelineRenderingType === TimelineRenderingType.Search) {
            if (!isRoomEncryptionLoading) {
                aux = (
                    <RoomSearchAuxPanel
                        searchInfo={this.state.search}
                        onCancelClick={this.onCancelSearchClick}
                        onSearchScopeChange={this.onSearchScopeChange}
                        isRoomEncrypted={isRoomEncrypted}
                    />
                );
            }
        } else if (showRoomUpgradeBar) {
            aux = <RoomUpgradeWarningBar room={this.state.room} />;
        } else if (myMembership !== KnownMembership.Join) {
            // We do have a room object for this room, but we're not currently in it.
            // We may have a 3rd party invite to it.
            let inviterName: string | undefined;
            if (this.props.oobData) {
                inviterName = this.props.oobData.inviterName;
            }
            const invitedEmail = this.props.threepidInvite?.toEmail;
            previewBar = (
                <RoomPreviewBar
                    onJoinClick={this.onJoinButtonClicked}
                    onForgetClick={this.onForgetClick}
                    onDeclineClick={this.onRejectThreepidInviteButtonClicked}
                    joining={this.state.joining}
                    inviterName={inviterName}
                    invitedEmail={invitedEmail}
                    oobData={this.props.oobData}
                    canPreview={this.state.canPeek}
                    room={this.state.room}
                    roomId={this.state.roomId}
                />
            );
            if (!this.state.canPeek && !this.state.room?.isSpaceRoom()) {
                return <div className="mx_RoomView">{previewBar}</div>;
            }
        } else if (hiddenHighlightCount > 0) {
            aux = (
                <AccessibleButton
                    element="div"
                    className="mx_RoomView_auxPanel_hiddenHighlights"
                    onClick={this.onHiddenHighlightsClick}
                >
                    {_t("room|unread_notifications_predecessor", {
                        count: hiddenHighlightCount,
                    })}
                </AccessibleButton>
            );
        }

        if (this.state.room?.isSpaceRoom() && !this.props.forceTimeline) {
            return (
                <SpaceRoomView
                    space={this.state.room}
                    justCreatedOpts={this.props.justCreatedOpts}
                    resizeNotifier={this.context.resizeNotifier}
                    permalinkCreator={this.permalinkCreator}
                    onJoinButtonClicked={this.onJoinButtonClicked}
                    onRejectButtonClicked={
                        this.props.threepidInvite
                            ? this.onRejectThreepidInviteButtonClicked
                            : this.onDeclineButtonClicked
                    }
                />
            );
        }

        const auxPanel = (
            <AuxPanel
                room={this.state.room}
                userId={this.context.client.getSafeUserId()}
                showApps={this.state.showApps}
            >
                {aux}
            </AuxPanel>
        );

        // Desktop pins are available on demand through the header's pinned messages panel.
        const pinnedMessageBanner = !SettingsStore.getValue("feature_desktop_shell") &&
            !this.props.hidePinnedMessageBanner && (
                <PinnedMessageBanner room={this.state.room} permalinkCreator={this.permalinkCreator} />
            );

        let messageComposer;
        const showComposer =
            !this.props.hideComposer &&
            !isRoomEncryptionLoading &&
            // joined and not showing search results
            myMembership === KnownMembership.Join &&
            !this.state.search;
        if (showComposer) {
            messageComposer = (
                <MessageComposer
                    room={this.state.room}
                    e2eStatus={this.state.e2eStatus}
                    resizeNotifier={this.context.resizeNotifier}
                    replyToEvent={this.state.replyToEvent}
                    permalinkCreator={this.permalinkCreator}
                />
            );
            if (this.slicedSwitch) {
                messageComposer = (
                    <DeferredComposer roomId={this.state.room.roomId}>{messageComposer}</DeferredComposer>
                );
            }
        }
        this.composerShown = !!messageComposer;

        // if we have search results, we keep the messagepanel (so that it preserves its
        // scroll state), but hide it.
        let searchResultsPanel;
        let hideMessagePanel = false;

        if (this.state.search) {
            searchResultsPanel = (
                <RoomSearchView
                    key={this.state.search.searchId}
                    ref={this.searchResultsPanel}
                    term={this.state.search.term}
                    scope={this.state.search.scope}
                    promise={this.state.search.promise}
                    inProgress={!!this.state.search.inProgress}
                    className={this.messagePanelClassNames}
                    onUpdate={this.onSearchUpdate}
                />
            );
            hideMessagePanel = true;
        }

        let highlightedEventId: string | undefined;
        if (this.state.isInitialEventHighlighted) {
            highlightedEventId = this.state.initialEventId;
        }

        let messagePanel: JSX.Element | undefined;
        if (!isRoomEncryptionLoading && SettingsStore.getValue("feature_new_timeline")) {
            // The MVVM timeline manages its own scrolling, read receipts and read marker, so none of
            // TimelinePanel's plumbing is mounted. It still answers the room view's requests through
            // `messagePanel`, so shortcuts, sending and editing behave as with the old timeline.
            const timeline: ComponentProps<typeof NewTimelinePanel> = {
                panelRef: this.gatherTimelinePanelRef,
                room: this.state.room,
                hidden: hideMessagePanel,
                highlightedEventId,
                eventScrollIntoView: this.state.initialEventScrollIntoView,
                onEventScrolledIntoView: this.resetJumpToEvent,
                layout: this.state.layout,
                permalinkCreator: this.permalinkCreator,
                showUrlPreview: this.state.showUrlPreview,
                showReactions: true,
                editState: this.state.editState,
                showReadReceipts: this.state.showReadReceipts,
                sendReadReceiptOnLoad:
                    !this.state.wasContextSwitch && this.props.enableReadReceiptsAndMarkersOnActivity,
                enableReadReceiptsAndMarkersOnActivity: this.props.enableReadReceiptsAndMarkersOnActivity,
                primaryRoomEntry: this.props.primaryTimelineHost,
            };
            // The main room view lends its timeline's place to the room timeline host, with that lab on.
            const hosted = this.props.primaryTimelineHost && SettingsStore.getValue("feature_retained_room_timeline");
            messagePanel = (
                <EventPresentationContextProvider layout={this.state.layout}>
                    {hosted ? (
                        <RoomTimelineSlot
                            key={this.state.room.roomId}
                            {...timeline}
                            panelRef={this.gatherTimelinePanelRef}
                            onKeyDown={this.onReactKeyDown}
                            onFocus={this.onFocus}
                        />
                    ) : (
                        <NewTimelinePanel key={this.state.room.roomId} {...timeline} />
                    )}
                </EventPresentationContextProvider>
            );
        } else if (!isRoomEncryptionLoading) {
            messagePanel = (
                <EventPresentationContextProvider layout={this.state.layout}>
                    <TimelinePanel
                        ref={this.gatherTimelinePanelRef}
                        timelineSet={this.state.room.getUnfilteredTimelineSet()}
                        showReadReceipts={this.state.showReadReceipts}
                        manageReadReceipts={!this.state.isPeeking}
                        sendReadReceiptOnLoad={
                            !this.state.wasContextSwitch && this.props.enableReadReceiptsAndMarkersOnActivity
                        }
                        manageReadMarkers={!this.state.isPeeking}
                        hidden={hideMessagePanel}
                        highlightedEventId={highlightedEventId}
                        eventId={this.state.initialEventId}
                        eventScrollIntoView={this.state.initialEventScrollIntoView}
                        eventPixelOffset={this.state.initialEventPixelOffset}
                        onScroll={this.onMessageListScroll}
                        onEventScrolledIntoView={this.resetJumpToEvent}
                        onReadMarkerUpdated={this.updateTopUnreadMessagesBar}
                        showUrlPreview={this.state.showUrlPreview}
                        className={this.messagePanelClassNames}
                        membersLoaded={this.state.membersLoaded}
                        permalinkCreator={this.permalinkCreator}
                        showReactions={true}
                        layout={this.state.layout}
                        editState={this.state.editState}
                        enableReadReceiptsAndMarkersOnActivity={this.props.enableReadReceiptsAndMarkersOnActivity}
                        primaryRoomEntry={this.props.primaryTimelineHost}
                    />
                </EventPresentationContextProvider>
            );
        }

        // The MVVM timeline draws its own jump-to-unread and jump-to-latest buttons.
        const timelineHasOwnOverlays = SettingsStore.getValue("feature_new_timeline");
        let topUnreadMessagesBar: JSX.Element | undefined;
        // Do not show TopUnreadMessagesBar if we have search results showing, it makes no sense
        if (!timelineHasOwnOverlays && this.state.showTopUnreadMessagesBar && !this.state.search) {
            topUnreadMessagesBar = (
                <TopUnreadMessagesBar onScrollUpClick={this.jumpToReadMarker} onCloseClick={this.forgetReadMarker} />
            );
        }
        let jumpToBottom;
        // Do not show JumpToBottomButton if we have search results showing, it makes no sense
        if (!timelineHasOwnOverlays && this.state.atEndOfLiveTimeline === false && !this.state.search) {
            jumpToBottom = (
                <JumpToBottomButton
                    highlight={this.state.room.getUnreadNotificationCount(NotificationCountType.Highlight) > 0}
                    numUnreadMessages={this.state.numUnreadMessages}
                    onScrollToBottomClick={this.jumpToLiveTimeline}
                />
            );
        }

        const showRightPanel =
            !this.props.hideRightPanel && !isRoomEncryptionLoading && this.state.room && this.state.showRightPanel;

        // The desktop shell shows its message search results in the right column, replacing the panel until closed.
        const desktopShell = SettingsStore.getValue("feature_desktop_shell");
        const desktopSearch = desktopShell ? DesktopMessageSearchStore.instance.active : null;

        const rightPanel = desktopSearch ? (
            <DesktopSearchResultsHost />
        ) : showRightPanel ? (
            <RightPanel
                room={this.state.room}
                resizeNotifier={this.context.resizeNotifier}
                permalinkCreator={this.permalinkCreator}
                e2eStatus={this.state.e2eStatus}
                onSearchChange={this.onSearchChange}
                onSearchCancel={this.onCancelSearchClick}
                searchTerm={this.state.search?.term ?? ""}
            />
        ) : undefined;

        const timelineClasses = classNames("mx_RoomView_timeline", {
            mx_RoomView_timeline_rr_enabled: this.state.showReadReceipts,
        });

        let { mainSplitContentType } = this.state;
        if (this.state.search) {
            // When in the middle of a search force the main split content type to timeline
            mainSplitContentType = MainSplitContentType.Timeline;
        }

        const conversationCall =
            desktopShell && !isVideoRoom(this.state.room) && mainSplitContentType === MainSplitContentType.Call;

        const mainClasses = classNames("mx_RoomView", {
            mx_RoomView_inCall: Boolean(activeCall),
            mx_RoomView_immersive: mainSplitContentType !== MainSplitContentType.Timeline && !conversationCall,
        });

        const showChatEffects = SettingsStore.getValue("showChatEffects");

        let mainSplitBody: JSX.Element | undefined;
        let mainSplitContentClassName: string | undefined;
        // A conversation's call that goes on without the user is shown above its messages, ready to join.
        const ongoingCall =
            desktopShell &&
            mainSplitContentType === MainSplitContentType.Timeline &&
            !isVideoRoom(this.state.room) &&
            DMRoomMap.shared()?.getUserIdForRoomId(this.state.room.roomId) ? (
                <DesktopDmOngoingCall key={this.state.room.roomId} room={this.state.room} />
            ) : null;
        const timelineBody = (
            <RoomUploadContextProvider>
                <Measured sensor={this.roomViewBody} onMeasurement={this.onMeasurement} />
                {ongoingCall}
                {auxPanel}
                {pinnedMessageBanner}
                {/* The room's id says which room this main timeline belongs to, such as to tell it from a timeline in
                    the right panel, and is kept in production builds, unlike the test id. */}
                <main className={timelineClasses} data-testid="timeline" data-room-id={this.state.room.roomId}>
                    <FileDropTarget parent={this.roomView.current} />
                    {topUnreadMessagesBar}
                    {jumpToBottom}
                    {messagePanel}
                    {searchResultsPanel}
                </main>
                {statusBarArea}
                {previewBar}
                {messageComposer}
            </RoomUploadContextProvider>
        );
        // Decide what to show in the main split
        switch (mainSplitContentType) {
            case MainSplitContentType.Timeline:
                mainSplitContentClassName = "mx_MainSplit_timeline";
                mainSplitBody = timelineBody;
                break;
            case MainSplitContentType.MaximisedWidget:
                mainSplitContentClassName = "mx_MainSplit_maximisedWidget";
                mainSplitBody = (
                    <>
                        <AppsDrawer
                            room={this.state.room}
                            userId={this.context.client.getSafeUserId()}
                            showApps={true}
                            role="main"
                        />
                        {previewBar}
                    </>
                );
                break;
            case MainSplitContentType.Call: {
                mainSplitContentClassName = conversationCall
                    ? "mx_MainSplit_timeline mx_RoomView_conversationCall"
                    : "mx_MainSplit_call";
                // A conversation call sits above the timeline, which is the page's main content: the call is then a
                // region of its own, as a page has one main landmark.
                const callView = (
                    <CallView
                        room={this.state.room}
                        resizing={this.state.resizing}
                        role={conversationCall ? "region" : "main"}
                        label={conversationCall ? _t("voip|call_area") : undefined}
                        onClose={this.onCallClose}
                    />
                );
                mainSplitBody = (
                    <>
                        {conversationCall ? (
                            <Resizable
                                ref={this.conversationCallStage}
                                className="mx_RoomView_conversationCallStage"
                                size={{
                                    width: "100%",
                                    height: this.state.conversationCallHeight ?? `${CONVERSATION_CALL_HEIGHT_VH}vh`,
                                }}
                                minHeight={248}
                                maxHeight="80%"
                                enable={{
                                    top: false,
                                    right: false,
                                    bottom: true,
                                    left: false,
                                    topRight: false,
                                    bottomRight: false,
                                    bottomLeft: false,
                                    topLeft: false,
                                }}
                                handleClasses={{ bottom: "mx_RoomView_callResizeHandle" }}
                                // Over the stage's lower edge, half on each side, so its line is that edge.
                                handleStyles={{ bottom: { height: "8px", bottom: "-4px" } }}
                                handleComponent={{
                                    bottom: (
                                        <div
                                            role="separator"
                                            tabIndex={0}
                                            aria-label={_t("voip|resize_call")}
                                            aria-orientation="horizontal"
                                            aria-valuemin={248}
                                            aria-valuenow={Math.round(
                                                this.state.conversationCallHeight ??
                                                    Math.max(
                                                        248,
                                                        (UIStore.instance.windowHeight * CONVERSATION_CALL_HEIGHT_VH) /
                                                            100,
                                                    ),
                                            )}
                                            onKeyDown={this.onConversationCallResizeKeyDown}
                                            onDoubleClick={() => this.setState({ conversationCallHeight: undefined })}
                                        />
                                    ),
                                }}
                                onResizeStart={() => this.context.resizeNotifier.startResizing()}
                                onResize={() => this.context.resizeNotifier.notifyTimelineHeightChanged()}
                                onResizeStop={(_event, _direction, element) => {
                                    this.setState({ conversationCallHeight: element.getBoundingClientRect().height });
                                    this.context.resizeNotifier.stopResizing();
                                }}
                            >
                                {callView}
                            </Resizable>
                        ) : (
                            callView
                        )}
                        {conversationCall ? timelineBody : previewBar}
                    </>
                );
            }
        }
        const mainSplitContentClasses = classNames("mx_RoomView_body", mainSplitContentClassName);

        let sizeKey: string | undefined;
        let defaultSize: number | undefined;
        let analyticsRoomType: ComponentProps<typeof MainSplit>["analyticsRoomType"] = "other_room";
        if (this.state.mainSplitContentType !== MainSplitContentType.Timeline) {
            // Override defaults for video rooms where more space is needed for the chat timeline
            sizeKey = "wide";
            defaultSize = 420;
            analyticsRoomType =
                this.state.mainSplitContentType === MainSplitContentType.Call ? "video_room" : "maximised_widget";
        }

        let minSize: number | undefined;
        if (
            SettingsStore.getValue("feature_desktop_shell") &&
            this.context.rightPanelStore.currentCardForRoom(this.state.room.roomId).phase ===
                RightPanelPhases.MemberList
        ) {
            sizeKey = "desktop_members";
            defaultSize = 240;
            minSize = 240;
        }

        if (
            SettingsStore.getValue("feature_desktop_shell") &&
            this.context.rightPanelStore.currentCardForRoom(this.state.room.roomId).phase ===
                RightPanelPhases.ThreadView
        ) {
            sizeKey = "desktop_thread";
            defaultSize = 420;
            minSize = 320;
        }

        if (desktopSearch) {
            sizeKey = "desktop_search";
            defaultSize = 420;
            minSize = 320;
        }

        const extraButtons: JSX.Element[] = [];
        for (const cb of ModuleApi.instance.extras.roomHeaderButtonsCallbacks) {
            const b = cb(this.state.room.roomId);
            if (b) extraButtons.push(b);
        }
        // None at all when no module adds one, so the header is not drawn again for every change to this view.
        const headerButtons = extraButtons.length > 0 ? <>{extraButtons}</> : undefined;

        return (
            <ScopedRoomContextProvider {...this.state} roomViewStore={this.roomViewStore}>
                <div
                    className={mainClasses}
                    ref={this.roomView}
                    onKeyDown={this.onReactKeyDown}
                    onFocus={this.onFocus}
                    tabIndex={-1}
                >
                    {showChatEffects && this.roomView.current && <EffectsOverlay room={this.roomView.current} />}
                    <ErrorBoundary>
                        {desktopShell && !this.props.hideHeader && (
                            <RoomHeader room={this.state.room} extraButtons={headerButtons} />
                        )}
                        <MainSplit
                            panel={rightPanel}
                            sizeKey={sizeKey}
                            defaultSize={defaultSize}
                            minSize={minSize}
                            analyticsRoomType={analyticsRoomType}
                        >
                            <div
                                className={mainSplitContentClasses}
                                ref={this.roomViewBody}
                                data-layout={this.state.layout}
                            >
                                {!desktopShell && !this.props.hideHeader && (
                                    <RoomHeader room={this.state.room} extraButtons={headerButtons} />
                                )}
                                {mainSplitBody}
                            </div>
                        </MainSplit>
                    </ErrorBoundary>
                </div>
            </ScopedRoomContextProvider>
        );
    }
}

class CannotDetermineUserError extends Error {
    public name = "CannotDetermineUserError";
}
