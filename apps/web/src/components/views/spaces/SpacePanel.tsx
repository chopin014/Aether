/*
Copyright 2026 Element Creations Ltd.
Copyright 2024 New Vector Ltd.
Copyright 2021, 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, {
    type ComponentProps,
    type Dispatch,
    type ReactNode,
    type RefCallback,
    type SetStateAction,
    type JSX,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useContext,
} from "react";
import { DragDropContext, Draggable, Droppable, type DroppableProvidedProps } from "react-beautiful-dnd";
import classNames from "classnames";
import { type Room, RoomEvent } from "matrix-js-sdk/src/matrix";
import {
    HomeSolidIcon,
    RoomIcon,
    VideoCallSolidIcon,
    PlusIcon,
    ChevronRightIcon,
    ExploreIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import { UnreadConversationsView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { _t } from "../../../languageHandler";
import { useContextMenu } from "../../structures/ContextMenu";
import SpaceCreateMenu from "./SpaceCreateMenu";
import { CreateServerDialog } from "../dialogs/CreateServerDialog";
import Modal from "../../../Modal";
import { SpaceButton, SpaceItem } from "./SpaceTreeLevel";
import { useEventEmitter, useEventEmitterState } from "../../../hooks/useEventEmitter";
import {
    getMetaSpaceName,
    MetaSpace,
    type SpaceKey,
    UPDATE_HOME_BEHAVIOUR,
    UPDATE_INVITED_SPACES,
    UPDATE_SELECTED_SPACE,
    UPDATE_TOP_LEVEL_SPACES,
} from "../../../stores/spaces";
import { RovingTabIndexProvider } from "../../../accessibility/RovingTabIndex";
import { UPDATE_STATUS_INDICATOR } from "../../../stores/notifications/RoomNotificationStateStore";
import type SpaceContextMenu from "../context_menus/SpaceContextMenu";
import IconizedContextMenu, {
    IconizedContextMenuCheckbox,
    IconizedContextMenuOptionList,
} from "../context_menus/IconizedContextMenu";
import SettingsStore from "../../../settings/SettingsStore";
import { SettingLevel } from "../../../settings/SettingLevel";
import UIStore from "../../../stores/UIStore";
import QuickSettingsButton from "./QuickSettingsButton";
import { useSettingValue } from "../../../hooks/useSettings";
import IndicatorScrollbar from "../../structures/IndicatorScrollbar";
import { useDispatcher } from "../../../hooks/useDispatcher";
import defaultDispatcher from "../../../dispatcher/dispatcher";
import { type ActionPayload } from "../../../dispatcher/payloads";
import { Action } from "../../../dispatcher/actions";
import { type NotificationState } from "../../../stores/notifications/NotificationState";
import { StaticNotificationState } from "../../../stores/notifications/StaticNotificationState";
import { NotificationLevel } from "../../../stores/notifications/NotificationLevel";
import { countConversationInvites } from "../../../utils/conversationInvites";
import { KeyBindingAction } from "../../../accessibility/KeyboardShortcuts";
import { getKeyBindingsManager } from "../../../KeyBindingsManager";
import { shouldShowComponent } from "../../../customisations/helpers/UIComponents";
import { UIComponent } from "../../../settings/UIFeature";
import { ThreadsActivityCentre } from "./threads-activity-centre/";
import AccessibleButton from "../elements/AccessibleButton";
import { Landmark, LandmarkNavigation } from "../../../accessibility/LandmarkNavigation";
import { KeyboardShortcut } from "../settings/KeyboardShortcut";
import { ModuleApi } from "../../../modules/Api.ts";
import { useModuleSpacePanelItems } from "../../../modules/ExtrasApi.ts";
import { UserMenuContainer } from "../menus/UserMenuContainer.tsx";
import { RoomListCollapsedContext } from "../../../contexts/RoomListCollapsedContext";
import { PageTypeContext } from "../../../contexts/PageTypeContext";
import PageType from "../../../PageTypes";
import { SDKContext } from "../../../contexts/SDKContext.ts";
import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";
import { type SDKContextClass } from "../../../contexts/SDKContextClass.ts";
import AetherSymbolIcon from "../../../../res/img/aether/symbol-mono.svg?react";
import { UnreadConversationsViewModel } from "../../../viewmodels/desktop/UnreadConversationsViewModel";
import {
    type PendingServer,
    PendingServersStore,
    PendingServersStoreEvent,
} from "../../../stores/spaces/PendingServersStore";
import { UPDATE_EVENT } from "../../../stores/AsyncStore";
import { PendingServerItem } from "./PendingServerItem";

const useSpaces = (): [Room[], MetaSpace[], Room[], SpaceKey] => {
    const sdkContext = useContext(SDKContext);
    const invites = useEventEmitterState<Room[]>(sdkContext.spaceStore, UPDATE_INVITED_SPACES, () => {
        return sdkContext.spaceStore.invitedSpaces;
    });
    const [metaSpaces, actualSpaces] = useEventEmitterState<[MetaSpace[], Room[]]>(
        sdkContext.spaceStore,
        UPDATE_TOP_LEVEL_SPACES,
        () => [sdkContext.spaceStore.enabledMetaSpaces, sdkContext.spaceStore.spacePanelSpaces],
    );
    const activeSpace = useEventEmitterState<SpaceKey>(sdkContext.spaceStore, UPDATE_SELECTED_SPACE, () => {
        return sdkContext.spaceStore.activeSpace;
    });
    return [invites, metaSpaces, actualSpaces, activeSpace];
};

/**
 * The servers being joined that the rail does not list yet. One that has arrived is left to its own item, even before
 * the join flow notices, so it is never listed twice.
 */
const usePendingServers = (spaces: Room[], invites: Room[]): readonly PendingServer[] => {
    const pending = useEventEmitterState(PendingServersStore.instance, PendingServersStoreEvent.Changed, () => {
        return PendingServersStore.instance.servers;
    });
    return useMemo(() => {
        if (pending.length === 0) return pending;
        const listed = new Set([...spaces, ...invites].map((room) => room.roomId));
        return pending.filter((server) => !listed.has(server.roomId));
    }, [pending, spaces, invites]);
};

export const HomeButtonContextMenu: React.FC<ComponentProps<typeof SpaceContextMenu>> = ({
    onFinished,
    hideHeader,
    ...props
}) => {
    const allRoomsInHome = useSettingValue("Spaces.allRoomsInHome");

    return (
        <IconizedContextMenu {...props} onFinished={onFinished} className="mx_SpacePanel_contextMenu" compact>
            {!hideHeader && <div className="mx_SpacePanel_contextMenu_header">{_t("common|home")}</div>}
            <IconizedContextMenuOptionList first>
                <IconizedContextMenuCheckbox
                    label={_t("settings|sidebar|metaspaces_home_all_rooms")}
                    active={allRoomsInHome}
                    onClick={() => {
                        onFinished();
                        void SettingsStore.setValue(
                            "Spaces.allRoomsInHome",
                            null,
                            SettingLevel.ACCOUNT,
                            !allRoomsInHome,
                        );
                    }}
                />
            </IconizedContextMenuOptionList>
        </IconizedContextMenu>
    );
};

interface IMetaSpaceButtonProps extends ComponentProps<typeof SpaceButton> {
    selected: boolean;
    isPanelCollapsed: boolean;
    icon: JSX.Element;
}

type MetaSpaceButtonProps = Pick<IMetaSpaceButtonProps, "selected" | "isPanelCollapsed">;

const MetaSpaceButton: React.FC<IMetaSpaceButtonProps> = ({ selected, isPanelCollapsed, size = "32px", ...props }) => {
    return (
        <li
            // mx_SpaceItem_meta lets the desktop shell divide Home from the user's Spaces
            className={classNames("mx_SpaceItem mx_SpaceItem_meta", {
                collapsed: isPanelCollapsed,
            })}
            role="treeitem"
            aria-selected={selected}
        >
            <SpaceButton {...props} selected={selected} isNarrow={isPanelCollapsed} size={size} />
        </li>
    );
};

const getHomeNotificationState = (sdkContext: SDKContextClass): NotificationState | undefined => {
    if (SettingsStore.getValue("feature_desktop_shell")) {
        // As Discord counts friend requests on Home, the desktop shell counts invitations to conversations there.
        // Unread conversations show beneath Home instead, each with its own count.
        const invites = sdkContext.client ? countConversationInvites(sdkContext.client, sdkContext.spaceStore) : 0;
        return invites > 0 ? StaticNotificationState.forCount(invites, NotificationLevel.Highlight) : undefined;
    }
    return sdkContext.spaceStore.allRoomsInHome
        ? sdkContext.roomNotificationStateStore.globalState
        : sdkContext.spaceStore.getNotificationState(MetaSpace.Home);
};

const HomeButton: React.FC<MetaSpaceButtonProps> = ({ selected, isPanelCollapsed }) => {
    const sdkContext = useContext(SDKContext);
    const allRoomsInHome = useEventEmitterState(sdkContext.spaceStore, UPDATE_HOME_BEHAVIOUR, () => {
        return sdkContext.spaceStore.allRoomsInHome;
    });
    const [notificationState, setNotificationState] = useState(getHomeNotificationState(sdkContext));
    const updateNotificationState = useCallback(() => {
        setNotificationState(getHomeNotificationState(sdkContext));
    }, [sdkContext]);
    const updateOnceRoomsApplied = useCallback(() => {
        sdkContext.spaceStore.whenRoomsApplied(updateNotificationState);
    }, [sdkContext, updateNotificationState]);
    useEffect(updateNotificationState, [updateNotificationState, allRoomsInHome]);
    useEventEmitter(sdkContext.roomNotificationStateStore, UPDATE_STATUS_INDICATOR, updateNotificationState);
    // Invitations arriving, answered or moving between Home and a server.
    useEventEmitter(sdkContext.spaceStore, MetaSpace.Home, updateNotificationState);
    useEventEmitter(sdkContext.client, RoomEvent.MyMembership, updateOnceRoomsApplied);
    // In the desktop shell, Home is where friends and direct messages live, so it carries the Aether mark
    const desktopShellEnabled = useSettingValue("feature_desktop_shell");

    return (
        <MetaSpaceButton
            spaceKey={MetaSpace.Home}
            selected={selected}
            isPanelCollapsed={isPanelCollapsed}
            label={getMetaSpaceName(MetaSpace.Home, allRoomsInHome)}
            notificationState={notificationState}
            // In the desktop shell, Home holds only conversations outside servers, so it has no "all rooms" choice.
            ContextMenuComponent={desktopShellEnabled ? undefined : HomeButtonContextMenu}
            contextMenuTooltip={_t("common|options")}
            size="32px"
            icon={
                desktopShellEnabled ? (
                    <AetherSymbolIcon className="mx_DesktopShell_homeSymbol" aria-hidden />
                ) : (
                    <HomeSolidIcon />
                )
            }
        />
    );
};

/** The conversations outside any server waiting to be read, under Home on the desktop rail, as in Discord. */
const UnreadConversations: React.FC = () => {
    const sdkContext = useContext(SDKContext);
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(
        () => new UnreadConversationsViewModel({ client, spaceStore: sdkContext.spaceStore }),
    );
    return <UnreadConversationsView vm={vm} className="mx_DesktopShell_unreadConversations" />;
};

const OrphansButton: React.FC<MetaSpaceButtonProps> = ({ selected, isPanelCollapsed }) => {
    const sdkContext = useContext(SDKContext);
    return (
        <MetaSpaceButton
            spaceKey={MetaSpace.Orphans}
            selected={selected}
            isPanelCollapsed={isPanelCollapsed}
            label={getMetaSpaceName(MetaSpace.Orphans)}
            notificationState={sdkContext.spaceStore.getNotificationState(MetaSpace.Orphans)}
            size="32px"
            icon={<RoomIcon />}
        />
    );
};

const VideoRoomsButton: React.FC<MetaSpaceButtonProps> = ({ selected, isPanelCollapsed }) => {
    const sdkContext = useContext(SDKContext);
    return (
        <MetaSpaceButton
            spaceKey={MetaSpace.VideoRooms}
            selected={selected}
            isPanelCollapsed={isPanelCollapsed}
            label={getMetaSpaceName(MetaSpace.VideoRooms)}
            notificationState={sdkContext.spaceStore.getNotificationState(MetaSpace.VideoRooms)}
            size="32px"
            icon={<VideoCallSolidIcon />}
        />
    );
};

const CreateSpaceButton: React.FC<Pick<IInnerSpacePanelProps, "isPanelCollapsed" | "setPanelCollapsed">> = ({
    isPanelCollapsed,
    setPanelCollapsed,
}) => {
    const [menuDisplayed, handle, openMenu, closeMenu] = useContextMenu<HTMLDivElement>();
    const desktopShellEnabled = useSettingValue("feature_desktop_shell");

    useEffect(() => {
        if (!isPanelCollapsed && menuDisplayed) {
            closeMenu();
        }
    }, [isPanelCollapsed]); // eslint-disable-line react-hooks/exhaustive-deps

    let contextMenu: JSX.Element | undefined;
    if (menuDisplayed) {
        contextMenu = <SpaceCreateMenu onFinished={closeMenu} />;
    }

    const onNewClick = desktopShellEnabled
        ? // The desktop shell creates or joins servers in a Discord-style dialog.
          () => Modal.createDialog(CreateServerDialog)
        : menuDisplayed
          ? closeMenu
          : () => {
                if (!isPanelCollapsed) setPanelCollapsed(true);
                openMenu();
            };

    return (
        <li
            className={classNames("mx_SpaceItem mx_SpaceItem_new", {
                collapsed: isPanelCollapsed,
            })}
            role="treeitem"
            aria-selected={false}
        >
            <SpaceButton
                data-testid="create-space-button"
                className={classNames("mx_SpaceButton_new", {
                    mx_SpaceButton_newCancel: menuDisplayed,
                })}
                label={menuDisplayed ? _t("action|cancel") : _t("create_space|label")}
                onClick={onNewClick}
                isNarrow={isPanelCollapsed}
                innerRef={handle}
                size="32px"
                icon={<PlusIcon />}
            />

            {contextMenu}
        </li>
    );
};

const DiscoverSpacesButton: React.FC<{ selected: boolean }> = ({ selected }) => {
    const onDiscoverClick = (): void => {
        defaultDispatcher.fire(Action.ViewDiscover);
    };

    return (
        <li className="mx_SpaceItem mx_SpaceItem_discover collapsed" role="treeitem" aria-selected={selected}>
            <SpaceButton
                className="mx_SpaceButton_discover"
                label={_t("space|discover_public_spaces")}
                onClick={onDiscoverClick}
                selected={selected}
                isNarrow
                size="32px"
                icon={<ExploreIcon />}
            />
        </li>
    );
};

const metaSpaceComponentMap: Record<MetaSpace, typeof HomeButton> = {
    [MetaSpace.Home]: HomeButton,
    [MetaSpace.Orphans]: OrphansButton,
    [MetaSpace.VideoRooms]: VideoRoomsButton,
};

interface IInnerSpacePanelProps extends DroppableProvidedProps {
    children?: ReactNode;
    isPanelCollapsed: boolean;
    setPanelCollapsed: Dispatch<SetStateAction<boolean>>;
    isDraggingOver: boolean;
    innerRef: RefCallback<HTMLElement>;
}

// Optimisation based on https://github.com/atlassian/react-beautiful-dnd/blob/master/docs/api/droppable.md#recommended-droppable--performance-optimisation
const InnerSpacePanel = React.memo<IInnerSpacePanelProps>(
    ({ children, isPanelCollapsed, setPanelCollapsed, isDraggingOver, innerRef, ...props }) => {
        const sdkContext = useContext(SDKContext);
        const desktopShellEnabled = useSettingValue("feature_desktop_shell");
        const [invites, metaSpaces, actualSpaces, spaceInStore] = useSpaces();
        // While Discover is open, it is the selected item rather than the Space it was opened from.
        const onDiscover = useContext(PageTypeContext) === PageType.Discover;
        const pendingServers = usePendingServers(actualSpaces, invites);
        const viewedRoomId = useEventEmitterState(sdkContext.roomViewStore, UPDATE_EVENT, () =>
            sdkContext.roomViewStore.getRoomId(),
        );
        // A server being joined that the user is looking at is the selected item, until it arrives and is active.
        const viewingPending = !onDiscover && pendingServers.some((server) => server.roomId === viewedRoomId);
        const activeSpace = onDiscover || viewingPending ? undefined : spaceInStore;
        // A server opened from a folder of another lights up the top-level server it is in, as the desktop rail only
        // lists top-level servers.
        const activeSpaces = activeSpace
            ? desktopShellEnabled && activeSpace.startsWith("!")
                ? [activeSpace, ...sdkContext.spaceStore.getKnownParents(activeSpace, true)]
                : [activeSpace]
            : [];

        const moduleSpaceItems = useModuleSpacePanelItems(ModuleApi.instance.extras);

        const metaSpacesSection = metaSpaces
            .filter((key) => !(key === MetaSpace.VideoRooms && !SettingsStore.getValue("feature_video_rooms")))
            .flatMap((key) => {
                const Component = metaSpaceComponentMap[key];
                const button = (
                    <Component key={key} selected={activeSpace === key} isPanelCollapsed={isPanelCollapsed} />
                );
                // The desktop rail lists unread conversations right under Home, as Discord does.
                return key === MetaSpace.Home && desktopShellEnabled
                    ? [button, <UnreadConversations key="unread-conversations" />]
                    : [button];
            });

        return (
            <IndicatorScrollbar
                {...props}
                wrappedRef={innerRef}
                className="mx_SpaceTreeLevel"
                style={
                    isDraggingOver
                        ? {
                              pointerEvents: "none",
                          }
                        : undefined
                }
                as="ul"
                role="tree"
                aria-label={_t("common|spaces")}
            >
                {metaSpacesSection}
                {invites.map((s) => (
                    <SpaceItem
                        key={s.roomId}
                        space={s}
                        activeSpaces={activeSpaces}
                        isPanelCollapsed={isPanelCollapsed}
                        onExpand={() => setPanelCollapsed(false)}
                    />
                ))}
                {actualSpaces.map((s, i) => (
                    <Draggable key={s.roomId} draggableId={s.roomId} index={i}>
                        {(provided, snapshot) => (
                            <SpaceItem
                                {...provided.draggableProps}
                                dragHandleProps={provided.dragHandleProps}
                                key={s.roomId}
                                innerRef={provided.innerRef}
                                className={snapshot.isDragging ? "mx_SpaceItem_dragging" : undefined}
                                space={s}
                                activeSpaces={activeSpaces}
                                isPanelCollapsed={isPanelCollapsed}
                                onExpand={() => setPanelCollapsed(false)}
                            />
                        )}
                    </Draggable>
                ))}
                {pendingServers.map((server) => (
                    <PendingServerItem
                        key={server.roomId}
                        server={server}
                        selected={viewingPending && viewedRoomId === server.roomId}
                        isPanelCollapsed={isPanelCollapsed}
                    />
                ))}
                {children}
                {moduleSpaceItems.map((item) => (
                    <li
                        key={item.spaceKey}
                        className={classNames("mx_SpaceItem", {
                            collapsed: isPanelCollapsed,
                        })}
                        role="treeitem"
                        aria-selected={false} // TODO
                    >
                        <SpaceButton
                            {...item}
                            isNarrow={isPanelCollapsed}
                            size="32px"
                            selected={activeSpace === item.spaceKey}
                            onClick={() => {
                                sdkContext.spaceStore.setActiveSpace(item.spaceKey);
                                item.onSelected?.();
                            }}
                        />
                    </li>
                ))}
                {shouldShowComponent(UIComponent.CreateSpaces) && (
                    <CreateSpaceButton isPanelCollapsed={isPanelCollapsed} setPanelCollapsed={setPanelCollapsed} />
                )}
                {desktopShellEnabled && shouldShowComponent(UIComponent.ExploreRooms) && (
                    <DiscoverSpacesButton selected={onDiscover} />
                )}
            </IndicatorScrollbar>
        );
    },
);

const SpacePanel: React.FC = () => {
    const sdkContext = useContext(SDKContext);
    const desktopShellEnabled = useSettingValue("feature_desktop_shell");
    const isRoomListCollapsed = useContext(RoomListCollapsedContext);
    const [dragging, setDragging] = useState(false);
    const [panelCollapsed, setPanelCollapsed] = useState(true);
    const isPanelCollapsed = desktopShellEnabled || panelCollapsed;
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (ref.current) UIStore.instance.trackElementDimensions("SpacePanel", ref.current);
        return () => UIStore.instance.stopTrackingElementDimensions("SpacePanel");
    }, []);

    useDispatcher(defaultDispatcher, (payload: ActionPayload) => {
        if (payload.action === Action.ToggleSpacePanel && !desktopShellEnabled) {
            setPanelCollapsed(!isPanelCollapsed);
        }
    });

    return (
        <RovingTabIndexProvider handleHomeEnd handleUpDown={!dragging}>
            {({ onKeyDownHandler, onDragEndHandler }) => (
                <DragDropContext
                    onDragStart={() => {
                        setDragging(true);
                    }}
                    onDragEnd={(result) => {
                        setDragging(false);
                        if (!result.destination) return; // dropped outside the list
                        sdkContext.spaceStore.moveRootSpace(result.source.index, result.destination.index);
                        onDragEndHandler();
                    }}
                >
                    <nav
                        className={classNames("mx_SpacePanel", {
                            collapsed: isPanelCollapsed,
                        })}
                        onKeyDown={(ev) => {
                            const navAction = getKeyBindingsManager().getNavigationAction(ev);
                            if (
                                navAction === KeyBindingAction.NextLandmark ||
                                navAction === KeyBindingAction.PreviousLandmark
                            ) {
                                LandmarkNavigation.findAndFocusNextLandmark(
                                    Landmark.ACTIVE_SPACE_BUTTON,
                                    navAction === KeyBindingAction.PreviousLandmark,
                                );
                                ev.stopPropagation();
                                ev.preventDefault();
                                return;
                            }
                            onKeyDownHandler(ev);
                        }}
                        ref={ref}
                        aria-label={_t("common|spaces")}
                    >
                        {(!desktopShellEnabled || isRoomListCollapsed) && (
                            <UserMenuContainer isPanelCollapsed={isPanelCollapsed} />
                        )}
                        {!desktopShellEnabled && (
                            <AccessibleButton
                                className={classNames("mx_SpacePanel_toggleCollapse", {
                                    expanded: !isPanelCollapsed,
                                })}
                                onClick={() => setPanelCollapsed(!isPanelCollapsed)}
                                title={isPanelCollapsed ? _t("action|expand") : _t("action|collapse")}
                                caption={
                                    <KeyboardShortcut
                                        value={{ ctrlOrCmdKey: true, shiftKey: true, key: "d" }}
                                        className="mx_SpacePanel_Tooltip_KeyboardShortcut"
                                    />
                                }
                            >
                                <ChevronRightIcon />
                            </AccessibleButton>
                        )}
                        <Droppable droppableId="top-level-spaces">
                            {(provided, snapshot) => (
                                <InnerSpacePanel
                                    {...provided.droppableProps}
                                    isPanelCollapsed={isPanelCollapsed}
                                    setPanelCollapsed={setPanelCollapsed}
                                    isDraggingOver={snapshot.isDraggingOver}
                                    innerRef={provided.innerRef}
                                >
                                    {provided.placeholder}
                                </InnerSpacePanel>
                            )}
                        </Droppable>

                        {!desktopShellEnabled && <ThreadsActivityCentre displayButtonLabel={!isPanelCollapsed} />}

                        {(!desktopShellEnabled || isRoomListCollapsed) && (
                            <QuickSettingsButton isPanelCollapsed={isPanelCollapsed} />
                        )}
                    </nav>
                </DragDropContext>
            )}
        </RovingTabIndexProvider>
    );
};

export default SpacePanel;
