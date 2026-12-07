/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useId, useState } from "react";
import { Text } from "@vector-im/compound-web";

import { useI18n } from "../../core/i18n/i18nContext";
import { GameCover } from "../../activities/ProfileGamesView/ProfileGamesView";
import {
    MAX_GAME_COMMENT_LENGTH,
    PROFILE_GAME_TAG_GROUPS,
    PROFILE_GAME_TAG_GROUP_LABELS,
    PROFILE_GAME_TAG_LABELS,
    type ProfileGameTag,
} from "../../activities/ProfileGamesView/profileGameTags";
import styles from "./ProfileGamesEditor.module.css";

/** A game on the profile being edited. */
export interface DesktopProfileEditorGame {
    /** Game-list id when picked from the list; absent for a name typed by hand. */
    id?: string;
    name: string;
    /** Cover art to show while editing: the stored cover, or one just fetched for a newly picked game. */
    coverUrl?: string;
    /** The game's Steam app id, from the game list, used to fetch its cover. */
    steamAppId?: string;
}

/** A game shown with what the person says about it: the favourite game, or one in rotation. */
export interface DesktopProfileEditorGameEntry extends DesktopProfileEditorGame {
    comment: string;
    tags: ProfileGameTag[];
}

/** The game lists on a profile. */
export type DesktopProfileEditorGameList = "favourite" | "rotation" | "liked" | "want";

/** The game parts of the editor's draft. */
export interface DesktopProfileEditorGames {
    favouriteGame?: DesktopProfileEditorGameEntry;
    rotation: DesktopProfileEditorGameEntry[];
    /** Games they like. */
    games: DesktopProfileEditorGame[];
    wantToPlay: DesktopProfileEditorGame[];
}

/** What the game editor can ask for. */
export interface ProfileGamesEditorActions {
    /** Search the game list for one picker (results arrive in {@link ProfileGamesEditorProps.results}). */
    searchGames(this: void, query: string, list?: DesktopProfileEditorGameList): void;
    addGame(this: void, game: DesktopProfileEditorGame, list?: DesktopProfileEditorGameList): void;
    removeGame(this: void, index: number, list?: DesktopProfileEditorGameList): void;
    setGameComment(this: void, list: "favourite" | "rotation", index: number, comment: string): void;
    toggleGameTag(this: void, list: "favourite" | "rotation", index: number, tag: ProfileGameTag): void;
}

interface ProfileGamesEditorProps {
    vm: ProfileGamesEditorActions;
    draft: DesktopProfileEditorGames;
    /** Matches for the picker that searched last. */
    results: DesktopProfileEditorGame[];
    /** Which picker the results belong to. */
    resultsFor?: DesktopProfileEditorGameList;
    max: { rotation: number; liked: number; want: number };
}

const keyOf = (game: { id?: string; name: string }): string => (game.id ?? game.name).toLowerCase();

/** Search the game list (or type any name) and pick one. */
function GamePicker({
    vm,
    list,
    chosen,
    results,
    label,
}: {
    vm: ProfileGamesEditorActions;
    list: DesktopProfileEditorGameList;
    chosen: Set<string>;
    results: DesktopProfileEditorGame[];
    label: string;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const [query, setQuery] = useState("");
    const typed = query.trim();
    const offers = results.filter((g) => !chosen.has(keyOf(g))).slice(0, 8);
    const add = (game: DesktopProfileEditorGame): void => {
        vm.addGame(game, list);
        setQuery("");
        vm.searchGames("", list);
    };
    return (
        <div className={styles.picker}>
            <input
                className={styles.search}
                value={query}
                maxLength={80}
                placeholder={_t("desktop|profile_editor|games_search")}
                aria-label={label}
                onChange={(event) => {
                    setQuery(event.target.value);
                    vm.searchGames(event.target.value, list);
                }}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && typed) {
                        event.preventDefault();
                        add(offers[0] ?? { name: typed });
                    }
                }}
            />
            {typed && (
                <ul className={styles.results} role="listbox" aria-label={label}>
                    {offers.map((game) => (
                        <li key={game.id ?? game.name} role="option" aria-selected={false}>
                            <button type="button" onClick={() => add(game)}>
                                {game.name}
                            </button>
                        </li>
                    ))}
                    {!offers.some((g) => g.name.toLowerCase() === typed.toLowerCase()) && (
                        <li role="option" aria-selected={false}>
                            <button type="button" onClick={() => add({ name: typed })}>
                                {_t("desktop|profile_editor|games_add_typed", { name: typed })}
                            </button>
                        </li>
                    )}
                </ul>
            )}
        </div>
    );
}

function RemoveButton({ name, onClick }: { name: string; onClick: () => void }): JSX.Element {
    const { translate: _t } = useI18n();
    return (
        <button
            type="button"
            className={styles.remove}
            aria-label={_t("desktop|profile_editor|games_remove", { name })}
            onClick={onClick}
        >
            ×
        </button>
    );
}

/** A favourite game or one in rotation: cover, name, a comment and tags in their groups. */
function EntryEditor({
    vm,
    list,
    index,
    game,
}: {
    vm: ProfileGamesEditorActions;
    list: "favourite" | "rotation";
    index: number;
    game: DesktopProfileEditorGameEntry;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const commentId = useId();
    return (
        <div className={styles.entry}>
            <GameCover game={game} size={list === "favourite" ? "lg" : "md"} />
            <div className={styles.entryFields}>
                <div className={styles.entryHeading}>
                    <Text as="span" size="md" weight="semibold">
                        {game.name}
                    </Text>
                    <RemoveButton name={game.name} onClick={() => vm.removeGame(index, list)} />
                </div>
                <label className={styles.visuallyHidden} htmlFor={commentId}>
                    {_t("desktop|profile_editor|games_comment", { name: game.name })}
                </label>
                <textarea
                    id={commentId}
                    className={styles.comment}
                    value={game.comment}
                    rows={2}
                    maxLength={MAX_GAME_COMMENT_LENGTH}
                    placeholder={_t("desktop|profile_editor|games_comment_placeholder")}
                    onChange={(event) => vm.setGameComment(list, index, event.target.value)}
                />
                {PROFILE_GAME_TAG_GROUPS.map((group) => (
                    <fieldset key={group.id} className={styles.tagGroup}>
                        <legend className={styles.tagGroupLabel}>{_t(PROFILE_GAME_TAG_GROUP_LABELS[group.id])}</legend>
                        {group.tags.map((tag) => (
                            <button
                                key={tag}
                                type="button"
                                className={styles.tagToggle}
                                aria-pressed={game.tags.includes(tag)}
                                onClick={() => vm.toggleGameTag(list, index, tag)}
                            >
                                {_t(PROFILE_GAME_TAG_LABELS[tag])}
                            </button>
                        ))}
                    </fieldset>
                ))}
            </div>
        </div>
    );
}

/** A list of covers with a remove button each. */
function CoverList({
    vm,
    list,
    games,
}: {
    vm: ProfileGamesEditorActions;
    list: "liked" | "want";
    games: DesktopProfileEditorGame[];
}): JSX.Element | null {
    if (!games.length) return null;
    return (
        <ul className={styles.covers}>
            {games.map((game, index) => (
                <li key={keyOf(game)} className={styles.coverItem} title={game.name}>
                    <GameCover game={game} size="md" named />
                    <RemoveButton name={game.name} onClick={() => vm.removeGame(index, list)} />
                </li>
            ))}
        </ul>
    );
}

function Block({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }): JSX.Element {
    return (
        <div className={styles.block}>
            <Text as="h4" size="sm" weight="semibold" className={styles.blockTitle}>
                {title}
            </Text>
            <Text as="p" size="xs" className={styles.hint}>
                {hint}
            </Text>
            {children}
        </div>
    );
}

/**
 * The games on the profile, as Discord's game widgets: a favourite game with a comment and tags, games in rotation,
 * games they like and games they want to play. Covers come from the game list where it knows the game.
 */
export function ProfileGamesEditor({ vm, draft, results, resultsFor, max }: ProfileGamesEditorProps): JSX.Element {
    const { translate: _t } = useI18n();
    const resultsOf = (list: DesktopProfileEditorGameList): DesktopProfileEditorGame[] =>
        resultsFor === list ? results : [];
    const chosen = (games: { id?: string; name: string }[]): Set<string> => new Set(games.map(keyOf));
    return (
        <div className={styles.editor}>
            <Block
                title={_t("desktop|profile_editor|games_favourite")}
                hint={_t("desktop|profile_editor|games_favourite_hint")}
            >
                {draft.favouriteGame ? (
                    <EntryEditor vm={vm} list="favourite" index={0} game={draft.favouriteGame} />
                ) : (
                    <GamePicker
                        vm={vm}
                        list="favourite"
                        chosen={new Set()}
                        results={resultsOf("favourite")}
                        label={_t("desktop|profile_editor|games_favourite")}
                    />
                )}
            </Block>
            <Block
                title={_t("desktop|profile_editor|games_rotation")}
                hint={_t("desktop|profile_editor|games_rotation_hint", { max: max.rotation })}
            >
                {draft.rotation.map((game, index) => (
                    <EntryEditor key={keyOf(game)} vm={vm} list="rotation" index={index} game={game} />
                ))}
                {draft.rotation.length < max.rotation && (
                    <GamePicker
                        vm={vm}
                        list="rotation"
                        chosen={chosen(draft.rotation)}
                        results={resultsOf("rotation")}
                        label={_t("desktop|profile_editor|games_rotation")}
                    />
                )}
            </Block>
            <Block
                title={_t("desktop|profile_editor|games_liked")}
                hint={_t("desktop|profile_editor|games_liked_hint", { max: max.liked })}
            >
                <CoverList vm={vm} list="liked" games={draft.games} />
                {draft.games.length < max.liked && (
                    <GamePicker
                        vm={vm}
                        list="liked"
                        chosen={chosen(draft.games)}
                        results={resultsOf("liked")}
                        label={_t("desktop|profile_editor|games_liked")}
                    />
                )}
            </Block>
            <Block
                title={_t("desktop|profile_editor|games_want")}
                hint={_t("desktop|profile_editor|games_want_hint", { max: max.want })}
            >
                <CoverList vm={vm} list="want" games={draft.wantToPlay} />
                {draft.wantToPlay.length < max.want && (
                    <GamePicker
                        vm={vm}
                        list="want"
                        chosen={chosen(draft.wantToPlay)}
                        results={resultsOf("want")}
                        label={_t("desktop|profile_editor|games_want")}
                    />
                )}
            </Block>
        </div>
    );
}
