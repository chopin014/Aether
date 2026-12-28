/*
Copyright 2024 New Vector Ltd.
Copyright 2021-2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, {
    type JSX,
    type MouseEvent,
    type ComponentProps,
    type ComponentType,
    createRef,
    type InputHTMLAttributes,
    type LegacyRef,
    type RefObject,
    type PointerEvent,
    type PointerEventHandler,
    useContext,
    useRef,
} from "react";
import classNames from "classnames";
import { type Room, RoomEvent } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { type DraggableProvidedDragHandleProps } from "react-beautiful-dnd";
import { ServerVoiceActivity } from "@element-hq/web-shared-components";
import {
    ChevronDownIcon,
    ChevronRightIcon,
    OverflowHorizontalIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import RoomAvatar from "../avatars/RoomAvatar";
import { avatarUrlForRoom } from "../../../Avatar";
import { type SpaceKey } from "../../../stores/spaces";
import SpaceTreeLevelLayoutStore from "../../../stores/spaces/SpaceTreeLevelLayoutStore";
import { NotificationBadge } from "../rooms/NotificationBadge/NotificationBadge";
import { _t } from "../../../languageHandler";
import defaultDispatcher from "../../../dispatcher/dispatcher";
import { Action } from "../../../dispatcher/actions";
import { ContextMenuTooltipButton } from "../../../accessibility/context_menu/ContextMenuTooltipButton";
import { toRightOf, useContextMenu } from "../../structures/ContextMenu";
import AccessibleButton, {
    type ButtonEvent,
    type ButtonProps as AccessibleButtonProps,
} from "../elements/AccessibleButton";
import { StaticNotificationState } from "../../../stores/notifications/StaticNotificationState";
import { NotificationLevel } from "../../../stores/notifications/NotificationLevel";
import { getKeyBindingsManager } from "../../../KeyBindingsManager";
import { type NotificationState } from "../../../stores/notifications/NotificationState";
import SpaceContextMenu from "../context_menus/SpaceContextMenu";
import { DesktopServerContextMenu } from "./DesktopServerContextMenu";
import { useRovingTabIndex } from "../../../accessibility/RovingTabIndex";
import { KeyBindingAction } from "../../../accessibility/KeyboardShortcuts";
import { SDKContext } from "../../../contexts/SDKContext.ts";
import { useSettingValue } from "../../../hooks/useSettings";
import SettingsStore from "../../../settings/SettingsStore";
import { useSpaceVoiceActivity } from "../../../hooks/useSpaceVoiceActivity";
import { PageTypeContext } from "../../../contexts/PageTypeContext";
import PageType from "../../../PageTypes";

type ButtonProps<T extends keyof HTMLElementTagNameMap> = Omit<
    AccessibleButtonProps<T>,
    "title" | "onClick" | "size" | "element" | "ref"
> & {
    space?: Room;
    spaceKey?: SpaceKey;
    className?: string;
    selected?: boolean;
    label: string;
    icon?: JSX.Element;
    /** Shown in place of the space's avatar for a server not joined yet, which has no room to draw it from. */
    placeholderAvatar?: JSX.Element;
    contextMenuTooltip?: string;
    notificationState?: NotificationState;
    isNarrow?: boolean;
    size: string;
    innerRef?: RefObject<HTMLDivElement | null>;
    ContextMenuComponent?: ComponentType<ComponentProps<typeof SpaceContextMenu>>;
    onClick?(ev?: ButtonEvent): void;
};

export const SpaceButton = <T extends keyof HTMLElementTagNameMap>({
    space,
    spaceKey: _spaceKey,
    className,
    icon,
    placeholderAvatar,
    selected,
    label,
    contextMenuTooltip,
    notificationState,
    size,
    isNarrow,
    children,
    innerRef,
    ContextMenuComponent,
    ...props
}: ButtonProps<T>): JSX.Element => {
    const sdkContext = useContext(SDKContext);
    const onDiscover = useContext(PageTypeContext) === PageType.Discover;
    const desktopShell = useSettingValue("feature_desktop_shell");
    // The desktop rail's tooltip also shows who is talking in the server's voice channels.
    const voiceActivity = useSpaceVoiceActivity(sdkContext, desktopShell && isNarrow ? space : undefined);
    const [menuDisplayed, handle, openMenu, closeMenu] = useContextMenu<HTMLDivElement>(innerRef);
    const [onFocus, isActive, ref] = useRovingTabIndex<HTMLDivElement>(handle);
    const tabIndex = isActive ? 0 : -1;

    const spaceKey = _spaceKey ?? space?.roomId;

    let avatar = (
        <div className="mx_SpaceButton_avatarPlaceholder">
            <div className="mx_SpaceButton_icon">{icon}</div>
        </div>
    );
    if (space) {
        avatar = <RoomAvatar size={size} room={space} type="square" />;
    } else if (placeholderAvatar) {
        avatar = placeholderAvatar;
    }

    let notifBadge;
    if (spaceKey && notificationState) {
        let ariaLabel = _t("a11y_jump_first_unread_room");
        if (space?.getMyMembership() === KnownMembership.Invite) {
            ariaLabel = _t("a11y|jump_first_invite");
        }

        const jumpToNotification = (ev: MouseEvent): void => {
            ev.stopPropagation();
            ev.preventDefault();
            sdkContext.spaceStore.setActiveRoomInSpace(spaceKey);
        };

        notifBadge = (
            <div className="mx_SpacePanel_badgeContainer">
                <NotificationBadge
                    onClick={jumpToNotification}
                    notification={notificationState}
                    className="mx_SpacePanel_notificationBadge"
                    ariaLabel={ariaLabel}
                    tabIndex={tabIndex}
                    showUnsentTooltip={true}
                />
            </div>
        );
    }

    let contextMenu: JSX.Element | undefined;
    if (menuDisplayed && handle.current && ContextMenuComponent) {
        contextMenu = (
            <ContextMenuComponent
                {...toRightOf(handle.current.getBoundingClientRect(), 0)}
                space={space}
                onFinished={closeMenu}
            />
        );
    }

    const viewSpaceHome = (): void =>
        // space is set here because of the assignment condition of onClick
        defaultDispatcher.dispatch({ action: Action.ViewRoom, room_id: space!.roomId });
    const activateSpace = (): void => {
        // From Discover, the active Space is not on screen, so pressing it must still go back to it.
        if (!spaceKey) return;
        if (onDiscover) sdkContext.spaceStore.setActiveSpace(spaceKey, true, true);
        else sdkContext.spaceStore.setActiveSpace(spaceKey);
    };
    const onClick = props.onClick ?? (selected && space ? viewSpaceHome : activateSpace);

    // A server or the Home button opens as the primary mouse button goes down, as channels do, saving the time the
    // button is held. Buttons with an action of their own (such as creating a server, which opens a dialog under the
    // pointer) still wait for the click.
    const opensOnPress = useSettingValue("feature_open_on_press") && !props.onClick;
    // Set when a press already opened it, so the click that ends the same press does not open it again.
    const openedOnPress = useRef(false);
    const onPointerDown = (ev: PointerEvent<HTMLElement>): void => {
        // A wrapping menu, such as the desktop server menu, passes its own handler for its touch long-press. The
        // generic element type makes the prop a union of handlers, which no single event fits until narrowed here.
        const wrapperPointerDown: PointerEventHandler<HTMLElement> | undefined = props.onPointerDown;
        wrapperPointerDown?.(ev);
        openedOnPress.current = false;
        if (ev.defaultPrevented || !opensOnPress || ev.pointerType !== "mouse" || ev.button !== 0) return;
        if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
        // Not a press on one of its own buttons, such as the badge, the menu or the collapse toggle.
        if ((ev.target as Element).closest('[role="button"], button') !== ev.currentTarget) return;
        openedOnPress.current = true;
        onClick();
    };
    const onButtonClick = (ev: ButtonEvent): void => {
        // A click from the keyboard (detail 0) always opens: a press dragged off the button leaves no click to clear
        // the mark, and must not swallow the next Enter.
        const pressed = openedOnPress.current && "detail" in ev && ev.detail > 0;
        openedOnPress.current = false;
        if (!pressed) void onClick(ev);
    };

    return (
        <AccessibleButton
            {...props}
            className={classNames("mx_SpaceButton", className, {
                mx_SpaceButton_active: selected,
                mx_SpaceButton_hasMenuOpen: menuDisplayed,
                mx_SpaceButton_narrow: isNarrow,
                mx_SpaceButton_withIcon: Boolean(icon),
            })}
            aria-label={label}
            title={!isNarrow || menuDisplayed ? undefined : label}
            caption={
                space && voiceActivity.length > 0 ? (
                    <ServerVoiceActivity
                        server={{
                            id: space.roomId,
                            name: label,
                            avatarUrl: avatarUrlForRoom(space, 48, 48, "crop") ?? undefined,
                        }}
                        channels={voiceActivity}
                    />
                ) : undefined
            }
            onClick={onButtonClick}
            onPointerDown={onPointerDown}
            onPointerEnter={(ev: PointerEvent<HTMLElement>) => {
                const wrapperPointerEnter: PointerEventHandler<HTMLElement> | undefined = props.onPointerEnter;
                wrapperPointerEnter?.(ev);
                if (spaceKey && !props.onClick) sdkContext.spaceStore.noteIntentToSwitch(spaceKey);
            }}
            // Without a menu of its own, a wrapping menu such as the desktop server menu handles right-clicks.
            onContextMenu={ContextMenuComponent ? openMenu : props.onContextMenu}
            ref={ref}
            tabIndex={tabIndex}
            onFocus={onFocus}
        >
            {children}
            <div className="mx_SpaceButton_selectionWrapper">
                <div className="mx_SpaceButton_avatarWrapper">
                    {avatar}
                    {notifBadge}
                </div>
                {!isNarrow && <span className="mx_SpaceButton_name">{label}</span>}

                {ContextMenuComponent && (
                    <ContextMenuTooltipButton
                        className="mx_SpaceButton_menuButton"
                        onClick={openMenu}
                        title={contextMenuTooltip}
                        isExpanded={menuDisplayed}
                    >
                        <OverflowHorizontalIcon />
                    </ContextMenuTooltipButton>
                )}

                {contextMenu}
            </div>
        </AccessibleButton>
    );
};

interface IItemProps extends InputHTMLAttributes<HTMLLIElement> {
    space: Room;
    activeSpaces: SpaceKey[];
    isNested?: boolean;
    isPanelCollapsed?: boolean;
    onExpand?: () => void;
    parents?: Set<string>;
    innerRef?: LegacyRef<HTMLLIElement>;
    dragHandleProps?: DraggableProvidedDragHandleProps | null;
}

interface IItemState {
    name: string;
    collapsed: boolean;
    childSpaces: Room[];
}

export class SpaceItem extends React.PureComponent<IItemProps, IItemState> {
    public static contextType = SDKContext;
    declare public context: React.ContextType<typeof SDKContext>;

    private buttonRef = createRef<HTMLDivElement>();

    public constructor(props: IItemProps, context: React.ContextType<typeof SDKContext>) {
        super(props, context);

        const collapsed = SpaceTreeLevelLayoutStore.instance.getSpaceCollapsedState(
            props.space.roomId,
            this.props.parents,
            !props.isNested, // default to collapsed for root items
        );

        this.state = {
            name: this.props.space.name,
            collapsed,
            childSpaces: this.childSpaces,
        };
    }

    public componentDidMount(): void {
        this.context.spaceStore.on(this.props.space.roomId, this.onSpaceUpdate);
        this.props.space.on(RoomEvent.Name, this.onRoomNameChange);
    }

    public componentWillUnmount(): void {
        this.context.spaceStore.off(this.props.space.roomId, this.onSpaceUpdate);
        this.props.space.off(RoomEvent.Name, this.onRoomNameChange);
    }

    private onSpaceUpdate = (): void => {
        this.setState({
            childSpaces: this.childSpaces,
        });
    };

    private onRoomNameChange = (): void => {
        this.setState({
            name: this.props.space.name,
        });
    };

    private get childSpaces(): Room[] {
        // The desktop rail is flat, one icon per server: a subspace's rooms show in its parent's channel list, and
        // nesting would add an expander that pushes the icon out of line with the rest of the rail.
        if (SettingsStore.getValue("feature_desktop_shell")) return [];
        return this.context.spaceStore
            .getChildSpaces(this.props.space.roomId)
            .filter((s) => !this.props.parents?.has(s.roomId));
    }

    private get isCollapsed(): boolean {
        return this.state.collapsed || !!this.props.isPanelCollapsed;
    }

    private toggleCollapse = (evt: ButtonEvent): void => {
        if (this.props.onExpand && this.isCollapsed) {
            this.props.onExpand();
        }
        const newCollapsedState = !this.isCollapsed;

        SpaceTreeLevelLayoutStore.instance.setSpaceCollapsedState(
            this.props.space.roomId,
            this.props.parents,
            newCollapsedState,
        );
        this.setState({ collapsed: newCollapsedState });
        // don't bubble up so encapsulating button for space
        // doesn't get triggered
        evt.stopPropagation();
    };

    private onKeyDown = (ev: React.KeyboardEvent): void => {
        let handled = true;
        const action = getKeyBindingsManager().getRoomListAction(ev);
        const hasChildren = this.state.childSpaces?.length;
        switch (action) {
            case KeyBindingAction.CollapseRoomListSection:
                if (hasChildren && !this.isCollapsed) {
                    this.toggleCollapse(ev);
                } else {
                    const parentItem = this.buttonRef?.current?.parentElement?.parentElement;
                    const parentButton = parentItem?.previousElementSibling as HTMLElement;
                    parentButton?.focus();
                }
                break;

            case KeyBindingAction.ExpandRoomListSection:
                if (hasChildren) {
                    if (this.isCollapsed) {
                        this.toggleCollapse(ev);
                    } else {
                        const childLevel = this.buttonRef?.current?.nextElementSibling;
                        const firstSpaceItemChild = childLevel?.querySelector<HTMLLIElement>(".mx_SpaceItem");
                        firstSpaceItemChild?.querySelector<HTMLDivElement>(".mx_SpaceButton")?.focus();
                    }
                }
                break;

            default:
                handled = false;
        }

        if (handled) {
            ev.stopPropagation();
            ev.preventDefault();
        }
    };

    public render(): React.ReactNode {
        const {
            space,
            activeSpaces,
            isNested,
            isPanelCollapsed,
            onExpand,
            parents,
            innerRef,
            dragHandleProps,
            ...otherProps
        } = this.props;

        const collapsed = this.isCollapsed;

        const itemClasses = classNames(this.props.className, {
            mx_SpaceItem: true,
            mx_SpaceItem_narrow: isPanelCollapsed,
            collapsed: collapsed,
            hasSubSpaces: this.state.childSpaces?.length,
        });

        const isInvite = space.getMyMembership() === KnownMembership.Invite;

        const notificationState = isInvite
            ? StaticNotificationState.forSymbol("!", NotificationLevel.Highlight)
            : this.context.spaceStore.getNotificationState(space.roomId);

        const hasChildren = this.state.childSpaces?.length;

        let childItems;
        if (hasChildren && !collapsed) {
            childItems = (
                <SpaceTreeLevel
                    spaces={this.state.childSpaces}
                    activeSpaces={activeSpaces}
                    isNested={true}
                    parents={new Set(parents).add(space.roomId)}
                />
            );
        }

        const toggleCollapseButton = hasChildren ? (
            <AccessibleButton
                className="mx_SpaceButton_toggleCollapse"
                onClick={this.toggleCollapse}
                tabIndex={-1}
                aria-label={collapsed ? _t("action|expand") : _t("action|collapse")}
            >
                {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
            </AccessibleButton>
        ) : null;

        const { tabIndex, ...restDragHandleProps } = dragHandleProps || {};
        const selected = activeSpaces.includes(space.roomId);
        const isJoined = this.props.space.getMyMembership() === KnownMembership.Join;
        // The desktop rail's servers open a Discord-style menu; elsewhere, Element's space menu.
        const desktopServerMenu = isJoined && !isNested && SettingsStore.getValue("feature_desktop_shell");

        const button = (
            <SpaceButton
                {...restDragHandleProps}
                space={space}
                className={isInvite ? "mx_SpaceButton_invite" : undefined}
                selected={selected}
                label={this.state.name}
                contextMenuTooltip={_t("space|context_menu|options")}
                notificationState={notificationState}
                isNarrow={isPanelCollapsed}
                size={isNested ? "24px" : "32px"}
                onKeyDown={this.onKeyDown}
                ContextMenuComponent={isJoined && !desktopServerMenu ? SpaceContextMenu : undefined}
            >
                {toggleCollapseButton}
            </SpaceButton>
        );

        return (
            <li
                {...otherProps}
                className={itemClasses}
                ref={innerRef}
                aria-expanded={hasChildren ? !collapsed : undefined}
                aria-selected={selected}
                role="treeitem"
            >
                {desktopServerMenu ? (
                    <DesktopServerContextMenu space={space}>{button}</DesktopServerContextMenu>
                ) : (
                    button
                )}

                {childItems}
            </li>
        );
    }
}

interface ITreeLevelProps {
    spaces: Room[];
    activeSpaces: SpaceKey[];
    isNested?: boolean;
    parents: Set<string>;
}

const SpaceTreeLevel: React.FC<ITreeLevelProps> = ({ spaces, activeSpaces, isNested, parents }) => {
    return (
        <ul className="mx_SpaceTreeLevel" role="group">
            {spaces.map((s) => {
                return (
                    <SpaceItem
                        key={s.roomId}
                        activeSpaces={activeSpaces}
                        space={s}
                        isNested={isNested}
                        parents={parents}
                    />
                );
            })}
        </ul>
    );
};
