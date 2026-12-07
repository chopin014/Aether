/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { CheckboxMenuItem, Menu, MenuItem, MenuTitle, Separator, Text } from "@vector-im/compound-web";
import {
    ChevronDownIcon,
    PlusIcon,
    PublicIcon,
    RoomIcon,
    SpaceIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import type { DiscoverSection, DiscoverSourceKind, DiscoverViewModel } from "./DiscoverView";
import styles from "./DiscoverView.module.css";

/** Sidebar of the Discover page: Spaces or rooms, the directories to read, and the ban lists to follow. */
export function DiscoverNavigationView({ vm }: { vm: DiscoverViewModel }): JSX.Element {
    const { section, sources, banLists } = useViewModel(vm);
    const { translate: _t } = useI18n();
    const enabled = sources.filter((source) => source.enabled).length;
    const sourceLabel = (kind: DiscoverSourceKind): string | undefined => {
        if (kind === "home") return _t("desktop|discover|your_server");
        if (kind === "crawler") return _t("desktop|discover|crawler");
        return undefined;
    };
    const [menuOpen, setMenuOpen] = useState(false);
    const sections: { id: DiscoverSection; label: string; description: string; icon: JSX.Element }[] = [
        {
            id: "spaces",
            label: _t("desktop|discover|section_spaces"),
            description: _t("desktop|discover|section_spaces_description"),
            icon: <SpaceIcon />,
        },
        {
            id: "rooms",
            label: _t("desktop|discover|section_rooms"),
            description: _t("desktop|discover|section_rooms_description"),
            icon: <RoomIcon />,
        },
    ];

    return (
        <nav className={styles.navigation} aria-label={_t("desktop|discover|title")}>
            <header className={styles.navigationHeader}>
                <Text as="h2" size="lg" weight="semibold">
                    {_t("desktop|discover|title")}
                </Text>
            </header>
            <ul className={styles.sections}>
                {sections.map(({ id, label, description, icon }) => (
                    <li key={id}>
                        <button
                            type="button"
                            className={styles.sectionButton}
                            aria-current={section === id ? "page" : undefined}
                            onClick={() => vm.setSection(id)}
                        >
                            {icon}
                            <span className={styles.sectionText}>
                                <Text as="span" weight="medium">
                                    {label}
                                </Text>
                                <Text as="span" size="xs" className={styles.sectionDescription}>
                                    {description}
                                </Text>
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
            <div className={styles.directory}>
                <Text as="h3" size="xs" weight="semibold" className={styles.directoryLabel}>
                    {_t("desktop|discover|sources")}
                </Text>
                <Menu
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    title={_t("desktop|discover|sources")}
                    showTitle={false}
                    side="top"
                    align="start"
                    trigger={
                        <button
                            type="button"
                            className={styles.serverButton}
                            aria-label={_t("desktop|discover|change_sources", { count: enabled })}
                        >
                            <PublicIcon />
                            <Text as="span" weight="medium" className={styles.serverName}>
                                {_t("desktop|discover|sources_count", { count: enabled, total: sources.length })}
                            </Text>
                            <ChevronDownIcon />
                        </button>
                    }
                >
                    <MenuTitle title={_t("desktop|discover|sources")} />
                    {sources.map((source) => (
                        <CheckboxMenuItem
                            key={source.id}
                            label={sourceLabel(source.kind) ? `${source.id} · ${sourceLabel(source.kind)}` : source.id}
                            checked={source.enabled}
                            onSelect={(event) => {
                                // Keep the menu open so several directories can be turned on or off.
                                event.preventDefault();
                                vm.toggleSource(source.id);
                            }}
                        />
                    ))}
                    <MenuItem
                        Icon={PlusIcon}
                        label={_t("desktop|discover|add_server")}
                        onSelect={vm.addServer}
                        hideChevron
                    />
                    {banLists.length > 0 && (
                        <>
                            <Separator />
                            <MenuTitle title={_t("desktop|discover|ban_lists")} />
                            {banLists.map((list) => (
                                <CheckboxMenuItem
                                    key={list.alias}
                                    label={list.alias}
                                    checked={list.inUse}
                                    disabled={list.inUse}
                                    onSelect={(event) => {
                                        event.preventDefault();
                                        if (!list.inUse) vm.followBanList(list.alias);
                                    }}
                                />
                            ))}
                        </>
                    )}
                </Menu>
                <Text size="xs" className={styles.directoryHint}>
                    {_t("desktop|discover|sources_hint")}
                </Text>
            </div>
        </nav>
    );
}
