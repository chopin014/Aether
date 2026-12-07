/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type FormEvent, type JSX, useId, useState } from "react";
import { Button, Form, H3, IconButton, Menu, MenuItem, Search, Text, ToggleInput } from "@vector-im/compound-web";
import OverflowHorizontalIcon from "@vector-im/compound-design-tokens/assets/web/icons/overflow-horizontal";
import InfoSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/info-solid";
import ErrorSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/error-solid";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { ActivityArt, formatActivityAgo, useActivityNow } from "../ActivityCard";
import styles from "./RegisteredGamesView.module.css";

/** A game on this computer, as the page lists it. */
export interface RegisteredGameRow {
    id: string;
    name: string;
    detectedName: string;
    /** Where it runs from, in words: "Steam", "Proton", "Heroic"… */
    platformLabel: string;
    iconUrl?: string;
    sharing: boolean;
    hideFromHistory: boolean;
    addedByUser: boolean;
    /** Milliseconds since the epoch. */
    lastPlayedAt?: number;
    playing: boolean;
}

/** A running program that might be a game. */
export interface GameCandidateRow {
    pid: number;
    name: string;
    exePath: string;
    platformLabel: string;
}

/** Everything the registered games page shows. */
export interface RegisteredGamesViewSnapshot {
    /** Games are detected on this computer. */
    detection: boolean;
    /** A Wayland session, where the focused window cannot be read. */
    wayland: boolean;
    /** The game being played now, if any. */
    current?: RegisteredGameRow;
    /** Every known game, most recently played first. */
    games: RegisteredGameRow[];
    candidates: GameCandidateRow[];
    /** Changes could not be saved to the account yet; they apply on this device and saving is retried. */
    saveFailed?: boolean;
}

/** Actions on the registered games page. */
export interface RegisteredGamesViewActions {
    setSharing(this: void, id: string, sharing: boolean): void;
    rename(this: void, id: string, name: string): void;
    setHideFromHistory(this: void, id: string, hide: boolean): void;
    remove(this: void, id: string): void;
    report(this: void, id: string): void;
    addCandidate(this: void, pid: number, name?: string): void;
    openPrivacySettings(this: void): void;
}

/** Contract for the registered games page. */
export type RegisteredGamesViewModel = ViewModel<RegisteredGamesViewSnapshot, RegisteredGamesViewActions>;

type Filter = "all" | "sharing" | "hidden";

function GameMenu({
    game,
    onRename,
    vm,
}: {
    game: RegisteredGameRow;
    onRename: () => void;
    vm: RegisteredGamesViewModel;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const [open, setOpen] = useState(false);
    return (
        <Menu
            open={open}
            onOpenChange={setOpen}
            title={_t("activities|more")}
            showTitle={false}
            align="end"
            trigger={
                <IconButton size="28px" tooltip={_t("activities|games|more", { name: game.name })}>
                    <OverflowHorizontalIcon />
                </IconButton>
            }
        >
            <MenuItem label={_t("activities|games|rename")} onSelect={onRename} />
            <MenuItem
                label={
                    game.hideFromHistory
                        ? _t("activities|games|show_in_history")
                        : _t("activities|games|hide_from_history")
                }
                onSelect={() => vm.setHideFromHistory(game.id, !game.hideFromHistory)}
            />
            {!game.addedByUser && (
                <MenuItem label={_t("activities|report_detection")} onSelect={() => vm.report(game.id)} />
            )}
            <MenuItem kind="critical" label={_t("activities|games|remove")} onSelect={() => vm.remove(game.id)} />
        </Menu>
    );
}

function GameRow({
    game,
    vm,
    now,
}: {
    game: RegisteredGameRow;
    vm: RegisteredGamesViewModel;
    now: number;
}): JSX.Element {
    const i18n = useI18n();
    const _t = i18n.translate;
    const id = useId();
    const [renaming, setRenaming] = useState(false);
    const [name, setName] = useState(game.name);
    const save = (event: FormEvent): void => {
        event.preventDefault();
        const trimmed = name.trim();
        if (trimmed && trimmed !== game.name) vm.rename(game.id, trimmed);
        setRenaming(false);
    };
    return (
        <li className={styles.game} data-playing={game.playing || undefined}>
            <ActivityArt activity={{ kind: "playing", name: game.name, imageUrl: game.iconUrl }} size="sm" />
            <div className={styles.gameText}>
                {renaming ? (
                    <form onSubmit={save} className={styles.renameForm}>
                        <label className={styles.visuallyHidden} htmlFor={`${id}-name`}>
                            {_t("activities|games|rename_label", { name: game.detectedName })}
                        </label>
                        <input
                            id={`${id}-name`}
                            className={styles.input}
                            value={name}
                            maxLength={128}
                            autoFocus
                            onChange={(event) => setName(event.target.value)}
                            onBlur={save}
                            onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                    setName(game.name);
                                    setRenaming(false);
                                }
                            }}
                        />
                    </form>
                ) : (
                    <label className={styles.gameName} htmlFor={`${id}-share`} title={game.detectedName}>
                        {game.name}
                    </label>
                )}
                <Text as="p" size="xs" className={styles.gameMeta}>
                    <span className={styles.platform}>{game.platformLabel}</span>
                    {game.playing ? (
                        <span className={styles.playing}>{_t("activities|games|playing_now")}</span>
                    ) : (
                        game.lastPlayedAt !== undefined && (
                            <span>
                                {_t("activities|games|last_played", {
                                    when: formatActivityAgo(i18n, game.lastPlayedAt, now),
                                })}
                            </span>
                        )
                    )}
                    {game.hideFromHistory && <span>{_t("activities|games|not_in_history")}</span>}
                </Text>
            </div>
            <span className={styles.shareState} aria-hidden="true">
                {game.sharing ? _t("activities|games|sharing") : _t("activities|games|not_sharing")}
            </span>
            <ToggleInput
                id={`${id}-share`}
                checked={game.sharing}
                aria-label={_t("activities|games|share_toggle", { name: game.name })}
                onChange={(event) => vm.setSharing(game.id, event.target.checked)}
            />
            <GameMenu
                game={game}
                vm={vm}
                onRename={() => {
                    setName(game.name);
                    setRenaming(true);
                }}
            />
        </li>
    );
}

function AddGame({ candidates, vm }: { candidates: GameCandidateRow[]; vm: RegisteredGamesViewModel }): JSX.Element {
    const { translate: _t } = useI18n();
    const id = useId();
    const [open, setOpen] = useState(false);
    const [pid, setPid] = useState<number | undefined>(candidates[0]?.pid);
    const [name, setName] = useState("");
    if (!open) {
        return (
            <Text as="p" size="sm" className={styles.description}>
                {_t("activities|games|not_seeing")}{" "}
                <button type="button" className={styles.link} onClick={() => setOpen(true)}>
                    {_t("activities|games|add_it")}
                </button>
            </Text>
        );
    }
    if (!candidates.length) {
        return (
            <Text as="p" size="sm" className={styles.description} role="status">
                {_t("activities|games|no_candidates")}
            </Text>
        );
    }
    const selected = candidates.find((candidate) => candidate.pid === pid) ?? candidates[0];
    return (
        <form
            className={styles.addForm}
            onSubmit={(event) => {
                event.preventDefault();
                vm.addCandidate(selected.pid, name.trim() || undefined);
                setOpen(false);
                setName("");
            }}
        >
            <label className={styles.rowLabel} htmlFor={`${id}-program`}>
                {_t("activities|games|program")}
            </label>
            <select
                id={`${id}-program`}
                className={styles.input}
                value={selected.pid}
                onChange={(event) => setPid(Number(event.target.value))}
            >
                {candidates.map((candidate) => (
                    <option key={candidate.pid} value={candidate.pid}>
                        {candidate.name} · {candidate.platformLabel}
                    </option>
                ))}
            </select>
            <Text as="p" size="xs" className={styles.description}>
                {selected.exePath}
            </Text>
            <label className={styles.rowLabel} htmlFor={`${id}-name`}>
                {_t("activities|games|display_name")}
            </label>
            <input
                id={`${id}-name`}
                className={styles.input}
                value={name}
                maxLength={128}
                placeholder={selected.name}
                onChange={(event) => setName(event.target.value)}
            />
            <div className={styles.buttons}>
                <Button size="md" kind="primary" type="submit">
                    {_t("activities|games|add")}
                </Button>
                <Button size="md" kind="secondary" type="button" onClick={() => setOpen(false)}>
                    {_t("action|cancel")}
                </Button>
            </div>
        </form>
    );
}

/**
 * The games Aether recognises on this computer, like Discord's "Registered Games": what is playing now, every game
 * with its launcher (Steam, Proton, Heroic, Lutris…), a share switch per game, renaming, and adding a program the
 * detector missed.
 *
 * @example
 * ```tsx
 * <RegisteredGamesView vm={registeredGamesViewModel} />
 * ```
 */
export function RegisteredGamesView({
    vm,
    now: frozen,
}: {
    vm: RegisteredGamesViewModel;
    /** Freeze the clock, for screenshots and tests. */
    now?: number;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const { detection, wayland, current, games, candidates, saveFailed } = useViewModel(vm);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<Filter>("all");
    const now = useActivityNow(false, frozen);
    const base = useId();
    const shown = games.filter(
        (game) =>
            (filter === "all" || (filter === "sharing" ? game.sharing : !game.sharing)) &&
            (!query || game.name.toLowerCase().includes(query.toLowerCase())),
    );
    const filters: [Filter, string][] = [
        ["all", _t("activities|games|filter_all")],
        ["sharing", _t("activities|games|filter_sharing")],
        ["hidden", _t("activities|games|filter_hidden")],
    ];

    return (
        <div className={styles.root} data-testid="registeredGamesPanel">
            {saveFailed && (
                <div className={`${styles.notice} ${styles.saveFailed}`} role="alert">
                    <ErrorSolidIcon aria-hidden="true" />
                    <Text as="p" size="sm">
                        {_t("activities|save_failed")}
                    </Text>
                </div>
            )}
            {!detection && (
                <div className={styles.notice} role="note">
                    <InfoSolidIcon aria-hidden="true" />
                    <Text as="p" size="sm">
                        {_t("activities|games|desktop_only")}
                    </Text>
                </div>
            )}
            {detection && wayland && (
                <div className={styles.notice} role="note">
                    <InfoSolidIcon aria-hidden="true" />
                    <Text as="p" size="sm">
                        {_t("activities|games|wayland")}
                    </Text>
                </div>
            )}

            {detection && (
                <section className={styles.section} aria-labelledby={`${base}-current`}>
                    <H3 id={`${base}-current`} className={styles.heading}>
                        {_t("activities|games|now_playing")}
                    </H3>
                    {current ? (
                        <ul className={styles.list}>
                            <GameRow game={current} vm={vm} now={now} />
                        </ul>
                    ) : (
                        <Text as="p" size="sm" weight="medium" className={styles.empty}>
                            {_t("activities|games|no_game")}
                        </Text>
                    )}
                    <AddGame candidates={candidates} vm={vm} />
                </section>
            )}

            <section className={styles.section} aria-labelledby={`${base}-games`}>
                <div className={styles.sectionHeader}>
                    <H3 id={`${base}-games`} className={styles.heading}>
                        {_t("activities|games|your_games")}
                    </H3>
                    <button type="button" className={styles.link} onClick={vm.openPrivacySettings}>
                        {_t("activities|games|who_sees")}
                    </button>
                </div>
                {games.length > 0 && (
                    <div className={styles.tools}>
                        <Form.Root onSubmit={(event) => event.preventDefault()}>
                            <Search
                                name={`${base}-search`}
                                placeholder={_t("activities|games|search")}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </Form.Root>
                        <div className={styles.filters} role="radiogroup" aria-label={_t("activities|games|filter")}>
                            {filters.map(([value, label]) => (
                                <button
                                    key={value}
                                    type="button"
                                    role="radio"
                                    aria-checked={filter === value}
                                    className={styles.filter}
                                    onClick={() => setFilter(value)}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
                {shown.length ? (
                    <ul className={styles.list}>
                        {shown.map((game) => (
                            <GameRow key={game.id} game={game} vm={vm} now={now} />
                        ))}
                    </ul>
                ) : (
                    <Text as="p" size="sm" className={styles.empty}>
                        {games.length ? _t("activities|games|no_matches") : _t("activities|games|empty")}
                    </Text>
                )}
            </section>
        </div>
    );
}
