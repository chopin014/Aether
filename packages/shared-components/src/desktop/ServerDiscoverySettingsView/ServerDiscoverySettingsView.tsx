/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, type ReactNode } from "react";
import { Button, H2, H3, InlineSpinner, Link, Text, ToggleInput } from "@vector-im/compound-web";
import {
    CheckCircleSolidIcon,
    ErrorSolidIcon,
    ExploreIcon,
    InfoSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { Flex } from "../../core/utils/Flex";
import styles from "./ServerDiscoverySettingsView.module.css";

/**
 * Whether the server is in its homeserver's public directory.
 * - `checking`: still asking the homeserver.
 * - `listed`: it is in the directory.
 * - `not_listed`: it is not, and nobody has tried to list it from here yet.
 * - `refused`: the homeserver does not let this account list servers.
 * - `unknown`: the homeserver could not be asked.
 */
export type ServerDirectoryListing = "checking" | "listed" | "not_listed" | "refused" | "unknown";

/** A change the page is busy making, so its control can wait. */
export type ServerDiscoveryTask = "address" | "listing" | "noindex";

/** A change that failed, so the page can say which one. */
export type ServerDiscoveryError = "address" | "listing" | "noindex";

/** The state of the last request to the crawler made from this page. */
export type ServerCrawlRequest = "idle" | "sending" | "sent" | "failed";

/** What the Discovery settings page shows about a public server. */
export interface ServerDiscoverySettingsViewSnapshot {
    /** The homeserver whose directory lists the server, such as `matrix.org`. */
    homeserver: string;
    /** Whether the server is in that directory. */
    listing: ServerDirectoryListing;
    /** Where to ask the homeserver's admins to list the server, when they offer a form. */
    directoryApplicationUrl?: string;
    /** Whether the person may change the server's address, listing and description. */
    canEdit: boolean;
    /** The server's main address, such as `#garden:matrix.org`. */
    address?: string;
    hasIcon: boolean;
    hasDescription: boolean;
    /** Whether anyone may join without an invite. */
    isPublic: boolean;
    /** Whether the description asks crawlers to leave the server out. */
    hiddenFromCrawlers: boolean;
    busy?: ServerDiscoveryTask;
    error?: ServerDiscoveryError;
    crawlRequest: ServerCrawlRequest;
    /** Whether the crawler was asked too recently to ask again. */
    crawlCoolingDown: boolean;
}

/** Changes the Discovery settings page can make. */
export interface ServerDiscoverySettingsViewActions {
    /** Gives the server an address made from its name. */
    createAddress: () => void;
    /** Lists the server in, or removes it from, the homeserver's directory. */
    setListed: (listed: boolean) => void;
    /** Adds or removes the crawler opt-out in the description. */
    setHiddenFromCrawlers: (hidden: boolean) => void;
    /** Asks the crawler to read the homeserver's directory again. */
    askCrawler: () => void;
    /** Opens the page where the icon and description are edited. */
    editProfile: () => void;
    /** Asks the homeserver again whether the server is listed. */
    refresh: () => void;
}

/** View model contract for the Discovery settings page. */
export type ServerDiscoverySettingsViewModel = ViewModel<
    ServerDiscoverySettingsViewSnapshot,
    ServerDiscoverySettingsViewActions
>;

interface Props {
    /** The model that provides the server's discovery state and actions. */
    vm: ServerDiscoverySettingsViewModel;
}

interface CheckProps {
    done: boolean;
    label: string;
    detail: string;
    action?: ReactNode;
}

/** One requirement for being found, with whether it is met and a way to meet it. */
function Check({ done, label, detail, action }: CheckProps): JSX.Element {
    const { translate: _t } = useI18n();
    return (
        <li className={styles.check}>
            <span
                className={classNames(styles.checkIcon, done ? styles.done : styles.missing)}
                role="img"
                aria-label={
                    done ? _t("desktop|server_discovery|check_done") : _t("desktop|server_discovery|check_missing")
                }
            >
                {done ? <CheckCircleSolidIcon /> : <ErrorSolidIcon />}
            </span>
            <div className={styles.checkText}>
                <Text weight="semibold">{label}</Text>
                <Text size="sm" className={styles.description}>
                    {detail}
                </Text>
            </div>
            {action}
        </li>
    );
}

/** Shows whether people can find a public server, what they need, and fixes for what is missing. */
export function ServerDiscoverySettingsView({ vm }: Props): JSX.Element {
    const { translate: _t } = useI18n();
    const snapshot = useViewModel(vm);
    const { homeserver, listing, canEdit, busy, error } = snapshot;
    const listed = listing === "listed";

    let statusTitle: string;
    let statusDescription: string;
    let statusIcon: JSX.Element;
    let statusClass: string | undefined;
    switch (listing) {
        case "checking":
            statusTitle = _t("desktop|server_discovery|status_checking");
            statusDescription = _t("desktop|server_discovery|status_checking_description", { homeserver });
            statusIcon = <InlineSpinner />;
            break;
        case "listed":
            statusTitle = _t("desktop|server_discovery|status_listed", { homeserver });
            statusDescription = _t("desktop|server_discovery|status_listed_description", { homeserver });
            statusIcon = <CheckCircleSolidIcon />;
            statusClass = styles.done;
            break;
        case "not_listed":
            statusTitle = _t("desktop|server_discovery|status_not_listed");
            statusDescription = _t("desktop|server_discovery|status_not_listed_description", { homeserver });
            statusIcon = <InfoSolidIcon />;
            break;
        case "refused":
            statusTitle = _t("desktop|server_discovery|status_refused", { homeserver });
            statusDescription = _t("desktop|server_discovery|status_refused_description", { homeserver });
            statusIcon = <ErrorSolidIcon />;
            statusClass = styles.missing;
            break;
        case "unknown":
            statusTitle = _t("desktop|server_discovery|status_unknown");
            statusDescription = _t("desktop|server_discovery|status_unknown_description", { homeserver });
            statusIcon = <ErrorSolidIcon />;
            statusClass = styles.missing;
            break;
    }

    let listingAction: ReactNode;
    if (listing === "listed") {
        listingAction = (
            <Button size="md" kind="secondary" disabled={!canEdit || !!busy} onClick={() => vm.setListed(false)}>
                {_t("desktop|server_discovery|unlist")}
            </Button>
        );
    } else if (listing === "not_listed" || listing === "refused") {
        listingAction = (
            <Button
                size="md"
                kind={listing === "not_listed" ? "primary" : "secondary"}
                disabled={!canEdit || !!busy}
                onClick={() => vm.setListed(true)}
            >
                {listing === "not_listed"
                    ? _t("desktop|server_discovery|list")
                    : _t("desktop|server_discovery|try_again")}
            </Button>
        );
    }

    let errorText: string | undefined;
    switch (error) {
        case "address":
            errorText = _t("desktop|server_discovery|error_address");
            break;
        case "listing":
            errorText = _t("desktop|server_discovery|error_listing", { homeserver });
            break;
        case "noindex":
            errorText = _t("desktop|server_discovery|error_noindex");
            break;
    }

    let crawlStatus: string | undefined;
    if (snapshot.crawlRequest === "sending") crawlStatus = _t("desktop|server_discovery|crawl_sending");
    else if (snapshot.crawlRequest === "sent") crawlStatus = _t("desktop|server_discovery|crawl_sent");
    else if (snapshot.crawlRequest === "failed") crawlStatus = _t("desktop|server_discovery|crawl_failed");
    else if (snapshot.crawlCoolingDown) crawlStatus = _t("desktop|server_discovery|crawl_cooldown");

    return (
        <Flex
            as="section"
            className={styles.view}
            direction="column"
            align="stretch"
            gap="var(--cpd-space-6x)"
            aria-labelledby="server-discovery-title"
        >
            <header className={styles.header}>
                <Flex align="center" gap="var(--cpd-space-3x)">
                    <span className={styles.icon} aria-hidden="true">
                        <ExploreIcon />
                    </span>
                    <H2 id="server-discovery-title" size="lg">
                        {_t("desktop|server_discovery|title")}
                    </H2>
                </Flex>
                <Text className={styles.description}>{_t("desktop|server_discovery|description")}</Text>
            </header>

            <Flex as="article" className={styles.card} align="start" gap="var(--cpd-space-3x)" role="status">
                <span className={classNames(styles.statusIcon, statusClass)} aria-hidden="true">
                    {statusIcon}
                </span>
                <Flex className={styles.cardText} direction="column" gap="var(--cpd-space-2x)">
                    <Text weight="semibold">{statusTitle}</Text>
                    <Text size="sm" className={styles.description}>
                        {statusDescription}
                    </Text>
                    {listing === "refused" && snapshot.directoryApplicationUrl ? (
                        <Link href={snapshot.directoryApplicationUrl} target="_blank">
                            {_t("desktop|server_discovery|apply_link", { homeserver })}
                        </Link>
                    ) : null}
                    {listing === "unknown" ? (
                        <Flex>
                            <Button size="md" kind="secondary" onClick={vm.refresh}>
                                {_t("desktop|server_discovery|try_again")}
                            </Button>
                        </Flex>
                    ) : null}
                </Flex>
            </Flex>

            {errorText ? (
                <Text role="alert" className={styles.error}>
                    {errorText}
                </Text>
            ) : null}

            <Flex
                as="article"
                className={styles.card}
                direction="column"
                align="stretch"
                gap="var(--cpd-space-2x)"
                aria-labelledby="server-discovery-checklist"
            >
                <H3 id="server-discovery-checklist" size="sm">
                    {_t("desktop|server_discovery|checklist_title")}
                </H3>
                <ul className={styles.checklist}>
                    <Check
                        done={!!snapshot.address}
                        label={_t("desktop|server_discovery|check_address")}
                        detail={snapshot.address ?? _t("desktop|server_discovery|check_address_missing")}
                        action={
                            snapshot.address ? undefined : (
                                <Button
                                    size="md"
                                    kind="primary"
                                    disabled={!canEdit || !!busy}
                                    onClick={vm.createAddress}
                                >
                                    {_t("desktop|server_discovery|create_address")}
                                </Button>
                            )
                        }
                    />
                    <Check
                        done={snapshot.hasIcon}
                        label={_t("desktop|server_discovery|check_icon")}
                        detail={
                            snapshot.hasIcon
                                ? _t("desktop|server_discovery|check_icon_done")
                                : _t("desktop|server_discovery|check_icon_missing")
                        }
                        action={
                            snapshot.hasIcon ? undefined : (
                                <Button size="md" kind="secondary" disabled={!canEdit} onClick={vm.editProfile}>
                                    {_t("desktop|server_discovery|add_icon")}
                                </Button>
                            )
                        }
                    />
                    <Check
                        done={snapshot.hasDescription}
                        label={_t("desktop|server_discovery|check_description")}
                        detail={
                            snapshot.hasDescription
                                ? _t("desktop|server_discovery|check_description_done")
                                : _t("desktop|server_discovery|check_description_missing")
                        }
                        action={
                            snapshot.hasDescription ? undefined : (
                                <Button size="md" kind="secondary" disabled={!canEdit} onClick={vm.editProfile}>
                                    {_t("desktop|server_discovery|add_description")}
                                </Button>
                            )
                        }
                    />
                    <Check
                        done={snapshot.isPublic}
                        label={_t("desktop|server_discovery|check_public")}
                        detail={
                            snapshot.isPublic
                                ? _t("desktop|server_discovery|check_public_done")
                                : _t("desktop|server_discovery|check_public_missing")
                        }
                    />
                    <Check
                        done={listed}
                        label={_t("desktop|server_discovery|check_listed", { homeserver })}
                        detail={
                            listed
                                ? _t("desktop|server_discovery|check_listed_done")
                                : _t("desktop|server_discovery|check_listed_missing")
                        }
                        action={listingAction}
                    />
                    <Check
                        done={!snapshot.hiddenFromCrawlers}
                        label={_t("desktop|server_discovery|check_crawlers")}
                        detail={
                            snapshot.hiddenFromCrawlers
                                ? _t("desktop|server_discovery|check_crawlers_missing")
                                : _t("desktop|server_discovery|check_crawlers_done")
                        }
                        action={
                            snapshot.hiddenFromCrawlers ? (
                                <Button
                                    size="md"
                                    kind="secondary"
                                    disabled={!canEdit || !!busy}
                                    onClick={() => vm.setHiddenFromCrawlers(false)}
                                >
                                    {_t("desktop|server_discovery|allow_crawlers")}
                                </Button>
                            ) : undefined
                        }
                    />
                </ul>
            </Flex>

            <Flex
                as="article"
                className={styles.card}
                direction="column"
                align="stretch"
                gap="var(--cpd-space-4x)"
                aria-labelledby="server-discovery-crawler"
            >
                <Flex direction="column" gap="var(--cpd-space-1x)">
                    <H3 id="server-discovery-crawler" size="sm">
                        {_t("desktop|server_discovery|crawler_title")}
                    </H3>
                    <Text size="sm" className={styles.description}>
                        {_t("desktop|server_discovery|crawler_description")}
                    </Text>
                </Flex>
                <Flex align="center" gap="var(--cpd-space-3x)" wrap="wrap">
                    <Button
                        size="md"
                        kind="secondary"
                        disabled={snapshot.crawlRequest === "sending" || snapshot.crawlCoolingDown}
                        onClick={vm.askCrawler}
                    >
                        {_t("desktop|server_discovery|crawl")}
                    </Button>
                    {crawlStatus ? (
                        <Text
                            size="sm"
                            role="status"
                            className={snapshot.crawlRequest === "failed" ? styles.error : styles.description}
                        >
                            {crawlStatus}
                        </Text>
                    ) : null}
                </Flex>
                <div className={styles.row}>
                    <div className={styles.rowText}>
                        <label className={styles.rowLabel} htmlFor="server-discovery-noindex">
                            {_t("desktop|server_discovery|hide_from_crawlers")}
                        </label>
                        <Text size="sm" className={styles.description} id="server-discovery-noindex-description">
                            {_t("desktop|server_discovery|hide_from_crawlers_description")}
                        </Text>
                    </div>
                    <ToggleInput
                        id="server-discovery-noindex"
                        checked={snapshot.hiddenFromCrawlers}
                        disabled={!canEdit || !!busy}
                        aria-describedby="server-discovery-noindex-description"
                        onChange={(event) => vm.setHiddenFromCrawlers(event.target.checked)}
                    />
                </div>
            </Flex>
        </Flex>
    );
}
