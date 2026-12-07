/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useRef, useState } from "react";
import { Button, Form, Menu, MenuItem, Search, Text } from "@vector-im/compound-web";
import {
    CheckIcon,
    ChevronDownIcon,
    ExploreIcon,
    RestartIcon,
    SearchIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { DiscoverCard } from "./DiscoverCard";
import styles from "./DiscoverView.module.css";

/** Which kind of public community the Discover page lists. */
export type DiscoverSection = "spaces" | "rooms";

/** Topic groups shown as tabs. `home` lists everything. */
export type DiscoverCategory = "home" | "gaming" | "music" | "entertainment" | "tech" | "education";

/** Every category, in tab order. */
export const DISCOVER_CATEGORIES: readonly DiscoverCategory[] = [
    "home",
    "gaming",
    "music",
    "entertainment",
    "tech",
    "education",
];

/** One public Space or room from a Matrix room directory. */
export interface DiscoverEntry {
    roomId: string;
    name: string;
    /** Plain-text topic with Markdown links reduced to their text. */
    topic?: string;
    /** HTTP URL of a square avatar thumbnail. */
    avatarUrl?: string;
    memberCount: number;
    /** The user is already a member, so opening it goes straight in. */
    joined: boolean;
    /** The homeserver its address lives on, such as `matrix.org`. */
    origin?: string;
    /** ISO 639-1 code of its language, when known. */
    language?: string;
}

/** Where Discover finds communities. */
export type DiscoverSourceKind = "home" | "directory" | "crawler";

/** A directory Discover reads, which the user can turn off. */
export interface DiscoverSource {
    /** Server name; also how the source is shown. */
    id: string;
    kind: DiscoverSourceKind;
    enabled: boolean;
}

/** A ban list Discover can follow. Its rules apply once the user has joined it. */
export interface DiscoverBanList {
    alias: string;
    inUse: boolean;
}

/** Loading state of the current listing. */
export type DiscoverStatus = "loading" | "ready" | "error";

/** Everything the Discover page and its sidebar display. */
export interface DiscoverViewSnapshot {
    section: DiscoverSection;
    category: DiscoverCategory;
    query: string;
    /** ISO 639-1 code to search in, or an empty string for every language. */
    language: string;
    /** Language codes offered in the language menu. */
    languages: string[];
    sources: DiscoverSource[];
    banLists: DiscoverBanList[];
    /** Hand-picked communities for the current section and tab. Empty while searching. */
    featured: DiscoverEntry[];
    entries: DiscoverEntry[];
    status: DiscoverStatus;
    loadingMore: boolean;
    hasMore: boolean;
}

/** Actions the Discover page and its sidebar can take. */
export interface DiscoverViewActions {
    setSection: (section: DiscoverSection) => void;
    setCategory: (category: DiscoverCategory) => void;
    setQuery: (query: string) => void;
    setLanguage: (language: string) => void;
    /** Turn one directory on or off. */
    toggleSource: (id: string) => void;
    /** Ask the user for another server's directory and add it to the sources. */
    addServer: () => void;
    /** Join a ban list so its rules apply. */
    followBanList: (alias: string) => void;
    loadMore: () => void;
    retry: () => void;
    /** Preview the community, or go straight in when already joined. */
    open: (roomId: string) => void;
}

/** Model shared by the Discover page and its sidebar. */
export type DiscoverViewModel = ViewModel<DiscoverViewSnapshot, DiscoverViewActions>;

const SKELETON_CARDS = 8;

/** Discord-style browser for public Matrix Spaces and rooms. */
export function DiscoverView({ vm }: { vm: DiscoverViewModel }): JSX.Element {
    const snapshot = useViewModel(vm);
    const { section, category, query, language: searchLanguage, languages, sources, featured, entries } = snapshot;
    const { status, loadingMore, hasMore } = snapshot;
    const { translate: _t, language } = useI18n();
    const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
    const enabledSources = sources.filter((source) => source.enabled).length;
    const languageNames = new Intl.DisplayNames([language], { type: "language" });
    const languageName = (code: string): string => languageNames.of(code) ?? code;
    const sentinel = useRef<HTMLDivElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const canLoadMore = status === "ready" && hasMore && !loadingMore;

    // Load the next page as the user nears the end of the grid.
    useEffect(() => {
        const target = sentinel.current;
        if (!target || !canLoadMore || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (records) => {
                if (records.some((record) => record.isIntersecting)) vm.loadMore();
            },
            { root: scroller.current, rootMargin: "400px" },
        );
        observer.observe(target);
        return () => observer.disconnect();
    }, [canLoadMore, vm]);

    // A new listing starts at the top.
    useEffect(() => {
        scroller.current?.scrollTo?.({ top: 0 });
    }, [section, category, searchLanguage]);

    const categoryLabels: Record<DiscoverCategory, string> = {
        home: _t("desktop|discover|category_home"),
        gaming: _t("desktop|discover|category_gaming"),
        music: _t("desktop|discover|category_music"),
        entertainment: _t("desktop|discover|category_entertainment"),
        tech: _t("desktop|discover|category_tech"),
        education: _t("desktop|discover|category_education"),
    };
    const trimmedQuery = query.trim();
    let heading: string;
    if (trimmedQuery) heading = _t("desktop|discover|results_heading", { query: trimmedQuery });
    else if (category !== "home") heading = categoryLabels[category];
    else if (section === "spaces") heading = _t("desktop|discover|popular_spaces");
    else heading = _t("desktop|discover|popular_rooms");

    const searchLabel =
        section === "spaces" ? _t("desktop|discover|search_spaces") : _t("desktop|discover|search_rooms");

    return (
        <main className={styles.page} data-desktop-discover>
            <header className={styles.header}>
                <ExploreIcon className={styles.headerIcon} aria-hidden />
                <nav className={styles.tabs} aria-label={_t("desktop|discover|categories")}>
                    {DISCOVER_CATEGORIES.map((id) => (
                        <button
                            key={id}
                            type="button"
                            aria-current={category === id ? "page" : undefined}
                            onClick={() => vm.setCategory(id)}
                        >
                            {categoryLabels[id]}
                        </button>
                    ))}
                </nav>
            </header>
            <div className={styles.scroller} ref={scroller}>
                <section className={styles.hero} data-section={section}>
                    <div className={styles.heroContent}>
                        <Text as="h1" className={styles.heroTitle}>
                            {section === "spaces"
                                ? _t("desktop|discover|hero_spaces_title")
                                : _t("desktop|discover|hero_rooms_title")}
                        </Text>
                        <Text className={styles.heroSubtitle}>
                            {section === "spaces"
                                ? _t("desktop|discover|hero_spaces_subtitle")
                                : _t("desktop|discover|hero_rooms_subtitle")}
                        </Text>
                        <div className={styles.heroControls}>
                            <Form.Root className={styles.heroSearch} onSubmit={(event) => event.preventDefault()}>
                                <Search
                                    className={styles.search}
                                    name="discoverSearch"
                                    placeholder={searchLabel}
                                    aria-label={searchLabel}
                                    value={query}
                                    onChange={(event) => vm.setQuery(event.target.value)}
                                />
                            </Form.Root>
                            <Menu
                                open={languageMenuOpen}
                                onOpenChange={setLanguageMenuOpen}
                                title={_t("desktop|discover|language")}
                                showTitle={false}
                                align="end"
                                trigger={
                                    <button
                                        type="button"
                                        className={styles.languageButton}
                                        aria-label={_t("desktop|discover|language_label", {
                                            language: searchLanguage
                                                ? languageName(searchLanguage)
                                                : _t("desktop|discover|all_languages"),
                                        })}
                                    >
                                        <span>
                                            {searchLanguage
                                                ? languageName(searchLanguage)
                                                : _t("desktop|discover|all_languages")}
                                        </span>
                                        <ChevronDownIcon aria-hidden />
                                    </button>
                                }
                            >
                                {["", ...languages].map((code) => (
                                    <MenuItem
                                        key={code || "all"}
                                        Icon={code === searchLanguage ? CheckIcon : undefined}
                                        label={code ? languageName(code) : _t("desktop|discover|all_languages")}
                                        onSelect={() => vm.setLanguage(code)}
                                        hideChevron
                                    />
                                ))}
                            </Menu>
                        </div>
                    </div>
                </section>
                {featured.length > 0 && (
                    <section className={styles.results} aria-labelledby="mx_DiscoverView_featured">
                        <div className={styles.resultsHeader}>
                            <Text as="h2" size="lg" weight="semibold" id="mx_DiscoverView_featured">
                                {_t("desktop|discover|featured")}
                            </Text>
                            <Text size="sm" className={styles.directoryNote}>
                                {_t("desktop|discover|featured_note")}
                            </Text>
                        </div>
                        <ul className={styles.grid}>
                            {featured.map((entry) => (
                                <li key={entry.roomId}>
                                    <DiscoverCard entry={entry} language={language} onOpen={vm.open} />
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
                <section
                    className={styles.results}
                    aria-labelledby="mx_DiscoverView_heading"
                    aria-busy={status === "loading"}
                >
                    <div className={styles.resultsHeader}>
                        <Text as="h2" size="lg" weight="semibold" id="mx_DiscoverView_heading">
                            {heading}
                        </Text>
                        <Text size="sm" className={styles.directoryNote}>
                            {_t("desktop|discover|sources_note", { count: enabledSources })}
                        </Text>
                    </div>
                    {status === "error" ? (
                        <div className={styles.state} role="alert">
                            <Text weight="semibold" className={styles.stateTitle}>
                                {_t("desktop|discover|error_title")}
                            </Text>
                            <Text size="sm">{_t("desktop|discover|error_description")}</Text>
                            <Button kind="secondary" size="md" Icon={RestartIcon} onClick={vm.retry}>
                                {_t("desktop|discover|retry")}
                            </Button>
                        </div>
                    ) : status === "ready" && entries.length === 0 ? (
                        <div className={styles.state}>
                            <SearchIcon />
                            <Text weight="semibold" className={styles.stateTitle}>
                                {trimmedQuery
                                    ? _t("desktop|discover|empty_query_title", { query: trimmedQuery })
                                    : _t("desktop|discover|empty_title")}
                            </Text>
                            <Text size="sm">{_t("desktop|discover|empty_description")}</Text>
                        </div>
                    ) : (
                        <ul className={styles.grid}>
                            {entries.map((entry) => (
                                <li key={entry.roomId}>
                                    <DiscoverCard entry={entry} language={language} onOpen={vm.open} />
                                </li>
                            ))}
                            {(status === "loading" || loadingMore) &&
                                Array.from({ length: SKELETON_CARDS }, (_, index) => (
                                    <li key={`skeleton-${index}`} aria-hidden>
                                        <div className={styles.skeleton} />
                                    </li>
                                ))}
                        </ul>
                    )}
                    {canLoadMore && (
                        <div className={styles.more} ref={sentinel}>
                            <Button kind="secondary" size="md" onClick={vm.loadMore}>
                                {_t("desktop|discover|load_more")}
                            </Button>
                        </div>
                    )}
                </section>
            </div>
        </main>
    );
}
