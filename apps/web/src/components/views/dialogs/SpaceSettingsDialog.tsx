/*
Copyright 2024 New Vector Ltd.
Copyright 2021 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useEffect, useMemo } from "react";
import { type Room, type MatrixClient, JoinRule } from "matrix-js-sdk/src/matrix";
import {
    AdminIcon,
    AdvancedSettingsIcon,
    ExploreIcon,
    SettingsSolidIcon,
    ShieldIcon,
    VisibilityOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t, _td } from "../../../languageHandler";
import BaseDialog from "./BaseDialog";
import defaultDispatcher from "../../../dispatcher/dispatcher";
import { useDispatcher } from "../../../hooks/useDispatcher";
import TabbedView, { Tab } from "../../structures/TabbedView";
import SpaceSettingsGeneralTab from "../spaces/SpaceSettingsGeneralTab";
import SpaceSettingsVisibilityTab from "../spaces/SpaceSettingsVisibilityTab";
import { SpaceSettingsDiscoveryTab } from "../spaces/SpaceSettingsDiscoveryTab";
import SettingsStore from "../../../settings/SettingsStore";
import { UIFeature } from "../../../settings/UIFeature";
import AdvancedRoomSettingsTab from "../settings/tabs/room/AdvancedRoomSettingsTab";
import RolesRoomSettingsTab from "../settings/tabs/room/RolesRoomSettingsTab";
import { ServerRolesTab } from "../spaces/ServerRolesTab";
import { Action } from "../../../dispatcher/actions";
import { type NonEmptyArray } from "../../../@types/common";
import { SlidingSyncManager } from "../../../SlidingSyncManager";
import { useRoomState } from "../../../hooks/useRoomState";
import { canManageServerDiscovery } from "../../../viewmodels/desktop/ServerDiscoverySettingsViewModel";

export enum SpaceSettingsTab {
    General = "SPACE_GENERAL_TAB",
    Visibility = "SPACE_VISIBILITY_TAB",
    Discovery = "SPACE_DISCOVERY_TAB",
    ServerRoles = "SPACE_SERVER_ROLES_TAB",
    Roles = "SPACE_ROLES_TAB",
    Advanced = "SPACE_ADVANCED_TAB",
}

interface IProps {
    matrixClient: MatrixClient;
    space: Room;
    /** The tab to open on, the General tab by default. */
    initialTabId?: SpaceSettingsTab;
    onFinished(this: void): void;
}

const SpaceSettingsDialog: React.FC<IProps> = ({ matrixClient: cli, space, initialTabId, onFinished }) => {
    // Under sliding sync, a Space someone has not looked at has only the state the server rail needs. It stays
    // subscribed while its settings are mounted, so their tabs fill in. Unmounting releases it, however the dialog
    // closes.
    useEffect(() => SlidingSyncManager.instance.holdRoom(space.roomId), [space.roomId]);

    useDispatcher(defaultDispatcher, (payload) => {
        if (payload.action === Action.AfterLeaveRoom && payload.room_id === space.roomId) {
            onFinished();
        }
    });

    const [activeTabId, setActiveTabId] = React.useState(initialTabId ?? SpaceSettingsTab.General);

    // Discovery only applies to public servers, and only people who may list the server can change it.
    const showDiscovery = useRoomState(
        space,
        (state) => state.getJoinRule() === JoinRule.Public && canManageServerDiscovery(space, cli),
    );

    const tabs = useMemo(() => {
        return [
            new Tab(
                SpaceSettingsTab.General,
                _td("common|general"),
                <SettingsSolidIcon key={SpaceSettingsTab.General} />,
                <SpaceSettingsGeneralTab key={SpaceSettingsTab.General} matrixClient={cli} space={space} />,
            ),
            new Tab(
                SpaceSettingsTab.ServerRoles,
                _td("roles|tab_title"),
                <ShieldIcon key={SpaceSettingsTab.ServerRoles} />,
                <ServerRolesTab
                    key={SpaceSettingsTab.ServerRoles}
                    client={cli}
                    space={space}
                    closeSettings={onFinished}
                />,
            ),
            new Tab(
                SpaceSettingsTab.Visibility,
                _td("room_settings|visibility|title"),
                <VisibilityOnIcon key={SpaceSettingsTab.Visibility} />,
                <SpaceSettingsVisibilityTab
                    key={SpaceSettingsTab.Visibility}
                    matrixClient={cli}
                    space={space}
                    closeSettingsFn={onFinished}
                />,
            ),
            showDiscovery
                ? new Tab(
                      SpaceSettingsTab.Discovery,
                      _td("space_settings|discovery"),
                      <ExploreIcon key={SpaceSettingsTab.Discovery} />,
                      <SpaceSettingsDiscoveryTab
                          key={SpaceSettingsTab.Discovery}
                          matrixClient={cli}
                          space={space}
                          onEditProfile={() => setActiveTabId(SpaceSettingsTab.General)}
                      />,
                  )
                : null,
            new Tab(
                SpaceSettingsTab.Roles,
                // Matrix's own levels, kept for what roles don't cover and for servers without roles.
                _td("roles|tab_power_levels"),
                <AdminIcon key={SpaceSettingsTab.Roles} />,
                <RolesRoomSettingsTab key={SpaceSettingsTab.Roles} room={space} />,
            ),
            SettingsStore.getValue(UIFeature.AdvancedSettings)
                ? new Tab(
                      SpaceSettingsTab.Advanced,
                      _td("common|advanced"),
                      <AdvancedSettingsIcon key={SpaceSettingsTab.Advanced} />,
                      <AdvancedRoomSettingsTab
                          key={SpaceSettingsTab.Advanced}
                          room={space}
                          closeSettingsFn={onFinished}
                      />,
                  )
                : null,
        ].filter(Boolean) as NonEmptyArray<Tab<SpaceSettingsTab>>;
    }, [cli, space, onFinished, showDiscovery]);

    // A tab can disappear while open, for example Discovery when the server stops being public.
    const shownTabId = tabs.some((tab) => tab.id === activeTabId) ? activeTabId : SpaceSettingsTab.General;

    return (
        <BaseDialog
            title={_t("space_settings|title", { spaceName: space.name || _t("common|unnamed_space") })}
            className="mx_SpaceSettingsDialog"
            contentId="mx_SpaceSettingsDialog"
            onFinished={onFinished}
            fixedWidth={false}
        >
            <div className="mx_SpaceSettingsDialog_content" id="mx_SpaceSettingsDialog">
                <TabbedView tabs={tabs} activeTabId={shownTabId} onChange={setActiveTabId} />
            </div>
        </BaseDialog>
    );
};

export default SpaceSettingsDialog;
