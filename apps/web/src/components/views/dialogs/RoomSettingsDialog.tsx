/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.
Copyright 2019 New Vector Ltd
Copyright 2019 Michael Telatynski <7t3chguy@gmail.com>

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React from "react";
import { RoomEvent, type Room, RoomStateEvent, type MatrixEvent, EventType } from "matrix-js-sdk/src/matrix";
import {
    AdminIcon,
    GroupIcon,
    LockIcon,
    PollsIcon,
    SettingsIcon,
    VoiceCallIcon,
    NotificationsIcon,
    AdvancedSettingsIcon,
    TreeIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import TabbedView, { Tab } from "../../structures/TabbedView";
import { _t, _td } from "../../../languageHandler";
import AdvancedRoomSettingsTab from "../settings/tabs/room/AdvancedRoomSettingsTab";
import RolesRoomSettingsTab from "../settings/tabs/room/RolesRoomSettingsTab";
import { ChannelPermissionsTab } from "../settings/tabs/room/ChannelPermissionsTab";
import { RoleStore } from "../../../roles/RoleStore";
import GeneralRoomSettingsTab from "../settings/tabs/room/GeneralRoomSettingsTab";
import SecurityRoomSettingsTab from "../settings/tabs/room/SecurityRoomSettingsTab";
import NotificationSettingsTab from "../settings/tabs/room/NotificationSettingsTab";
import BridgeSettingsTab from "../settings/tabs/room/BridgeSettingsTab";
import { MatrixClientPeg } from "../../../MatrixClientPeg";
import dis from "../../../dispatcher/dispatcher";
import SettingsStore from "../../../settings/SettingsStore";
import { UIFeature } from "../../../settings/UIFeature";
import BaseDialog from "./BaseDialog";
import { Action } from "../../../dispatcher/actions";
import { VoipRoomSettingsTab } from "../settings/tabs/room/VoipRoomSettingsTab";
import { type ActionPayload } from "../../../dispatcher/payloads";
import { type NonEmptyArray } from "../../../@types/common";
import { PollHistoryTab } from "../settings/tabs/room/PollHistoryTab";
import ErrorBoundary from "../elements/ErrorBoundary";
import { PeopleRoomSettingsTab } from "../settings/tabs/room/PeopleRoomSettingsTab";
import { SDKContext } from "../../../contexts/SDKContext";
import { type SDKContextClass } from "../../../contexts/SDKContextClass";
import { RoomSettingsTab } from "./RoomSettingsDialog-tab.ts";
import SdkConfig from "../../../SdkConfig";
import { PosthogScreenTracker } from "../../../PosthogTrackers";
import { DesktopRoomSettingsView } from "@element-hq/web-shared-components";
import {
    DesktopRoomSettingsViewModel,
    type DesktopRoomSettingsViewModelProps,
    desktopRoomSettingsTabLabel,
} from "../../../viewmodels/desktop/DesktopRoomSettingsViewModel";
import { SlidingSyncManager } from "../../../SlidingSyncManager";

interface IProps {
    roomId: string;
    onFinished: (success?: boolean) => void;
    initialTabId?: RoomSettingsTab;
    sdkContext: SDKContextClass;
}

interface IState {
    room: Room;
    activeTabId: RoomSettingsTab;
}

class RoomSettingsDialog extends React.Component<IProps, IState> {
    private dispatcherRef?: string;
    private desktopSettingsViewModel?: DesktopRoomSettingsViewModel;
    // Under sliding sync, a room someone has not opened has only the state the room list needs. It stays subscribed
    // while its settings are mounted, so their tabs fill in. Unmounting releases it, however the dialog closes.
    private releaseRoomHold?: () => void;

    public constructor(props: IProps) {
        super(props);

        const room = this.getRoom();
        this.state = { room, activeTabId: props.initialTabId || RoomSettingsTab.General };
    }

    public componentDidMount(): void {
        this.releaseRoomHold = SlidingSyncManager.instance.holdRoom(this.props.roomId);
        this.dispatcherRef = dis.register(this.onAction);
        MatrixClientPeg.safeGet().on(RoomEvent.Name, this.onRoomName);
        MatrixClientPeg.safeGet().on(RoomStateEvent.Events, this.onStateEvent);
        if (SettingsStore.getValue("feature_desktop_shell")) {
            this.desktopSettingsViewModel = new DesktopRoomSettingsViewModel(this.getDesktopSettingsViewModelProps());
        }
        this.onRoomName();
    }

    public componentDidUpdate(prevProps: IProps): void {
        if (prevProps.roomId !== this.props.roomId) {
            const previous = this.releaseRoomHold;
            this.releaseRoomHold = SlidingSyncManager.instance.holdRoom(this.props.roomId);
            previous?.();
        }
        if (this.props.roomId !== this.state.room.roomId) {
            const room = this.getRoom();
            this.setState({ room });
            return;
        }
        this.desktopSettingsViewModel?.setProps(this.getDesktopSettingsViewModelProps());
    }

    public componentWillUnmount(): void {
        this.releaseRoomHold?.();
        this.releaseRoomHold = undefined;
        dis.unregister(this.dispatcherRef);
        this.desktopSettingsViewModel?.dispose();

        MatrixClientPeg.get()?.removeListener(RoomEvent.Name, this.onRoomName);
        MatrixClientPeg.get()?.removeListener(RoomStateEvent.Events, this.onStateEvent);
    }

    /**
     * Get room from client
     * @returns Room
     * @throws when room is not found
     */
    private getRoom(): Room {
        const room = MatrixClientPeg.safeGet().getRoom(this.props.roomId)!;

        // something is really wrong if we encounter this
        if (!room) {
            throw new Error(`Cannot find room ${this.props.roomId}`);
        }
        return room;
    }

    private onAction = (payload: ActionPayload): void => {
        // When view changes below us, close the room settings
        // whilst the modal is open this can only be triggered when someone hits Leave Room
        if (payload.action === Action.ViewHomePage) {
            this.props.onFinished(true);
        }
    };

    private onRoomName = (): void => {
        // rerender when the room name changes
        this.forceUpdate();
    };

    private onStateEvent = (event: MatrixEvent): void => {
        if (event.getType() === EventType.RoomJoinRules) this.forceUpdate();
    };

    private onTabChange = (tabId: RoomSettingsTab): void => {
        this.setState({ activeTabId: tabId });
    };

    private getDesktopSettingsViewModelProps(): DesktopRoomSettingsViewModelProps {
        return {
            roomName: this.state.room.name,
            tabs: this.getTabs(),
            activeTabId: this.state.activeTabId,
            onTabChange: this.onTabChange,
        };
    }

    private renderDesktopSettings(activeTab: Tab<RoomSettingsTab>): React.ReactNode {
        if (!this.desktopSettingsViewModel) return null;
        return (
            <>
                <PosthogScreenTracker screenName={activeTab.screenName ?? "RoomSettings"} />
                <DesktopRoomSettingsView vm={this.desktopSettingsViewModel} />
            </>
        );
    }

    /**
     * A channel of a server that uses roles gets Discord's channel permissions; any other room keeps Matrix's power
     * level editor.
     */
    private renderPermissionsTab(): React.JSX.Element {
        const room = this.state.room;
        if (SettingsStore.getValue("feature_desktop_shell") && !room.isSpaceRoom()) {
            const server = RoleStore.instance.rolesForRoom(MatrixClientPeg.safeGet(), room);
            if (server?.roles.isSetUp) return <ChannelPermissionsTab room={room} space={server.space} />;
        }
        return <RolesRoomSettingsTab room={room} />;
    }

    private getTabs(): NonEmptyArray<Tab<RoomSettingsTab>> {
        const tabs: Tab<RoomSettingsTab>[] = [];

        tabs.push(
            new Tab(
                RoomSettingsTab.General,
                _td("common|general"),
                <SettingsIcon />,
                <GeneralRoomSettingsTab room={this.state.room} />,
                "RoomSettingsGeneral",
            ),
        );
        if (SettingsStore.getValue("feature_ask_to_join") && this.state.room.getJoinRule() === "knock") {
            tabs.push(
                new Tab(
                    RoomSettingsTab.People,
                    _td("common|people"),
                    <GroupIcon />,
                    <PeopleRoomSettingsTab room={this.state.room} />,
                ),
            );
        }
        if (!SdkConfig.get("element_call").disable) {
            tabs.push(
                new Tab(
                    RoomSettingsTab.Voip,
                    _td("settings|voip|title"),
                    <VoiceCallIcon />,
                    <VoipRoomSettingsTab room={this.state.room} />,
                ),
            );
        }
        tabs.push(
            new Tab(
                RoomSettingsTab.Security,
                _td("room_settings|security|title"),
                <LockIcon />,
                <SecurityRoomSettingsTab room={this.state.room} closeSettingsFn={() => this.props.onFinished(true)} />,
                "RoomSettingsSecurityPrivacy",
            ),
        );
        tabs.push(
            new Tab(
                RoomSettingsTab.Roles,
                _td("room_settings|permissions|title"),
                <AdminIcon />,
                this.renderPermissionsTab(),
                "RoomSettingsRolesPermissions",
            ),
        );
        tabs.push(
            new Tab(
                RoomSettingsTab.Notifications,
                _td("notifications|enable_prompt_toast_title"),
                <NotificationsIcon />,
                <NotificationSettingsTab
                    roomId={this.state.room.roomId}
                    closeSettingsFn={() => this.props.onFinished(true)}
                />,
                "RoomSettingsNotifications",
            ),
        );

        if (SettingsStore.getValue("feature_bridge_state")) {
            tabs.push(
                new Tab(
                    RoomSettingsTab.Bridges,
                    _td("room_settings|bridges|title"),
                    <TreeIcon />,
                    <BridgeSettingsTab room={this.state.room} />,
                    "RoomSettingsBridges",
                ),
            );
        }

        tabs.push(
            new Tab(
                RoomSettingsTab.PollHistory,
                _td("right_panel|polls_button"),
                <PollsIcon />,
                <PollHistoryTab room={this.state.room} onFinished={() => this.props.onFinished(true)} />,
            ),
        );

        if (SettingsStore.getValue(UIFeature.AdvancedSettings)) {
            tabs.push(
                new Tab(
                    RoomSettingsTab.Advanced,
                    _td("common|advanced"),
                    <AdvancedSettingsIcon />,
                    <AdvancedRoomSettingsTab
                        room={this.state.room}
                        closeSettingsFn={() => this.props.onFinished(true)}
                    />,
                    "RoomSettingsAdvanced",
                ),
            );
        }

        return tabs as NonEmptyArray<Tab<RoomSettingsTab>>;
    }

    public render(): React.ReactNode {
        const roomName = this.state.room.name;
        const desktopShell = SettingsStore.getValue("feature_desktop_shell");
        const tabs = this.getTabs();
        const activeTab = tabs.find((tab) => tab.id === this.state.activeTabId) ?? tabs[0];
        return (
            <SDKContext.Provider value={this.props.sdkContext}>
                <BaseDialog
                    className={
                        desktopShell ? "mx_RoomSettingsDialog mx_RoomSettingsDialog_desktop" : "mx_RoomSettingsDialog"
                    }
                    hasCancel={true}
                    onFinished={this.props.onFinished}
                    title={
                        desktopShell
                            ? _t(desktopRoomSettingsTabLabel(activeTab))
                            : _t("room_settings|title", { roomName })
                    }
                    aria-label={desktopShell ? _t("desktop|channel_settings|aria_label", { roomName }) : undefined}
                    top={
                        desktopShell ? (
                            <div className="mx_RoomSettingsDialog_desktopIdentity">
                                <span className="mx_RoomSettingsDialog_desktopIdentity_icon" aria-hidden="true">
                                    #
                                </span>
                                <span className="mx_RoomSettingsDialog_desktopIdentity_name">{roomName}</span>
                                <span className="mx_RoomSettingsDialog_desktopIdentity_type">
                                    {_t("desktop|channel_settings|title")}
                                </span>
                            </div>
                        ) : undefined
                    }
                >
                    {desktopShell ? (
                        this.renderDesktopSettings(activeTab)
                    ) : (
                        <div className="mx_SettingsDialog_content">
                            <TabbedView
                                tabs={tabs}
                                activeTabId={this.state.activeTabId}
                                screenName="RoomSettings"
                                onChange={this.onTabChange}
                            />
                        </div>
                    )}
                </BaseDialog>
            </SDKContext.Provider>
        );
    }
}

const WrappedRoomSettingsDialog: React.FC<IProps> = (props) => (
    <ErrorBoundary>
        <RoomSettingsDialog {...props} />
    </ErrorBoundary>
);

export default WrappedRoomSettingsDialog;
