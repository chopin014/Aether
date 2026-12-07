/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    PROFILE_NAME_EFFECTS,
    PROFILE_NAME_FONTS,
    type DesktopProfileAppearance,
    type DesktopProfileEditorDraft,
    type DesktopProfileEditorGame,
    type DesktopProfileEditorGameEntry,
    type DesktopProfileEditorGameList,
    type DesktopProfileEditorViewActions,
    MAX_GAME_COMMENT_LENGTH,
    type ProfileGameTag,
    toggleProfileGameTag,
    type DesktopProfileEditorViewSnapshot,
    type DesktopProfileIdentitySnapshot,
    type ProfileImageFrame,
} from "@element-hq/web-shared-components";
import { MatrixError, type Capabilities, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t, getCurrentLanguage } from "../../languageHandler";
import { mediaFromMxc } from "../../customisations/Media";
import {
    buildProfileWrites,
    EMPTY_RICH_PROFILE,
    MAX_BOARD_ITEMS,
    MAX_FAVOURITE_GAMES,
    MAX_GAME_NAME_LENGTH,
    MAX_LINKS,
    MAX_ROTATION_GAMES,
    MAX_WANT_TO_PLAY_GAMES,
    MAX_RICH_FIELD_BYTES,
    parseProfileUrl,
    parseRichProfile,
    richFieldBytes,
    RICH_PROFILE_FIELD,
    type RichBoardItem,
    type RichGame,
    type RichGameEntry,
    type RichNameplate,
    type RichProfile,
} from "../../profile/richProfile";
import { RichProfileStore } from "../../profile/RichProfileStore";
import { coverImageUrl } from "../activities/ProfileGamesViewModel";
import { nameStyleFromRichProfile } from "../../profile/richProfileView";
import { spaceTagOptions } from "../../profile/spaceTag";
import { clearAllUserStatus, setUserStatus } from "../../utils/userStatus";
import { editImage, frameImage } from "../../components/views/dialogs/ImageCropDialog";
import { isAnimatedImage } from "../../utils/image/imageCrop";

/** Images a profile can use. Animated formats are shown from the original file, not a still thumbnail. */
const ANIMATED_TYPES = new Set(["image/gif", "image/webp", "image/apng"]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** How long to wait for a rate limit to lift before giving the person the error instead. */
const MAX_RETRY_WAIT_MS = 10 * 1000;

/** Decides whether a profile field may be changed. */
type FieldPermission = (key: string) => boolean;

/** Read the homeserver's rules for changing profile fields. */
function fieldPermission(
    capability: { enabled?: boolean; allowed?: string[]; disallowed?: string[] } | undefined,
): FieldPermission {
    return (key) => {
        if (!capability) return true;
        if (capability.enabled === false) return false;
        if (capability.allowed) return capability.allowed.includes(key);
        return !capability.disallowed?.includes(key);
    };
}

/** An image picked in the editor and not uploaded yet. */
interface PendingImage {
    file: File;
    previewUrl: string;
    /** The file moves. */
    animated?: boolean;
}

/** A board tile in the editor, whose image may not be uploaded yet. */
interface EditorBoardItem {
    id: string;
    title: string;
    caption: string;
    mxc?: string;
    pending?: PendingImage;
}

/** Matrix dependencies for the profile editor. */
export interface DesktopProfileEditorViewModelProps {
    client: MatrixClient;
    /** Search the game list for profile games; absent where there is no list (the web). */
    searchGames?: (query: string) => Promise<{ id: string; name: string; steamAppId?: string }[]>;
    /** An icon already uploaded for a game the person plays, by game-list id. */
    gameIcon?: (id: string) => string | undefined;
    /** A game's portrait cover as a data URL, fetched on this computer; null when there is none. */
    gameCover?: (game: { steamAppId: string }) => Promise<string | null>;
}

/** A game's cover in this session: on the homeserver already, or fetched and waiting to be uploaded on save. */
type GameCoverState = { mxc: string } | { dataUrl: string };

/** What identifies a game across the lists: its game-list id, else its name. */
function gameKey(game: { id?: string; name: string }): string {
    return (game.id ?? `name:${game.name.trim()}`).toLowerCase();
}

/** The draft key holding each list. */
const GAME_LIST_KEYS = {
    rotation: "rotation",
    liked: "games",
    want: "wantToPlay",
} as const satisfies Record<Exclude<DesktopProfileEditorGameList, "favourite">, keyof DesktopProfileEditorDraft>;

/** JSON with every object's keys sorted, so the same values always give the same text. */
function sortedJson(value: unknown): string {
    return JSON.stringify(value, (_key, entry: unknown) =>
        entry && typeof entry === "object" && !Array.isArray(entry)
            ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
            : entry,
    );
}

/** Decode a `data:` URL into a file for upload. */
function dataUrlToBlob(dataUrl: string): Blob {
    const [header, data] = dataUrl.split(",", 2);
    const type = /^data:([^;,]+)/.exec(header)?.[1] ?? "image/jpeg";
    const bytes = header.endsWith(";base64")
        ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        : new TextEncoder().encode(decodeURIComponent(data));
    return new Blob([bytes], { type });
}

/**
 * Backs the profile editor: holds the draft, shows it live in the preview, and writes only what changed when the
 * person presses Save. A failed save keeps the draft and what already went through, so trying again finishes the rest.
 */
export class DesktopProfileEditorViewModel
    extends BaseViewModel<DesktopProfileEditorViewSnapshot, DesktopProfileEditorViewModelProps>
    implements DesktopProfileEditorViewActions
{
    private store: RichProfileStore;
    private raw: Record<string, unknown> = {};
    private baseline: RichProfile = EMPTY_RICH_PROFILE;
    private baselineName = "";
    private baselineAvatarMxc?: string;

    private avatarMxc?: string;
    private pendingAvatar?: PendingImage;
    private bannerMxc?: string;
    private bannerAnimated?: boolean;
    /** The part of an animated banner to show; a still banner is cropped into its file instead. */
    private bannerFrame?: ProfileImageFrame;
    private pendingBanner?: PendingImage;
    private nameplateMxc?: string;
    private nameplateAnimated?: boolean;
    /**
     * Bumped whenever the banner or nameplate image changes by other means (another pick, removal, reset, closing),
     * so a pick still being examined gives up rather than overwrite what came after it.
     */
    private bannerPick = 0;
    private nameplatePick = 0;
    private pendingNameplate?: PendingImage;
    private board: EditorBoardItem[] = [];
    private nextId = 0;
    private canWrite: FieldPermission = () => true;
    /** Resolves once the baseline matches the server, or with false if it could not be read. */
    private fresh: Promise<boolean>;

    public constructor(props: DesktopProfileEditorViewModelProps) {
        const userId = props.client.getSafeUserId();
        super(props, {
            state: "loading",
            draft: {
                displayName: "",
                pronouns: "",
                bio: "",
                statusEmoji: "",
                statusText: "",
                hasNameplateImage: false,
                nameStyle: { font: "default", effect: "none" },
                links: [],
                boardTitle: "",
                board: [],
                games: [],
                rotation: [],
                wantToPlay: [],
            },
            preview: { userId, displayName: userId, roles: [] },
            hasBanner: false,
            hasAvatar: false,
            canSetDisplayName: false,
            canSetAvatar: false,
            tagOptions: [],
            dirty: false,
            saving: false,
            saved: false,
            tooLarge: false,
            maxLinks: MAX_LINKS,
            maxBoardItems: MAX_BOARD_ITEMS,
            maxGames: MAX_FAVOURITE_GAMES,
            maxRotation: MAX_ROTATION_GAMES,
            maxWantToPlay: MAX_WANT_TO_PLAY_GAMES,
            gameResults: [],
        });
        this.store = RichProfileStore.forClient(props.client);
        this.disposables.track(() => this.revokePreviews());
        // Show the last known profile at once; the fresh read below replaces anything not edited meanwhile.
        const cached = this.store.getRaw(userId);
        if (cached) this.showCached(cached);
        this.fresh = this.load();
    }

    /** Read the server's rules from what the client already knows, without waiting for a request. */
    private applyCapabilities(capabilities: Capabilities): boolean {
        const capability = capabilities["m.profile_fields"] ?? capabilities["uk.tcpip.msc4133.profile_fields"];
        this.canWrite = fieldPermission(capability);
        if (!this.canWrite(RICH_PROFILE_FIELD)) {
            if (!this.isDisposed) this.snapshot.merge({ state: "read_only" });
            return false;
        }
        this.snapshot.merge({
            canSetDisplayName: this.canWrite("displayname") && capabilities["m.set_displayname"]?.enabled !== false,
            canSetAvatar: this.canWrite("avatar_url") && capabilities["m.set_avatar_url"]?.enabled !== false,
        });
        return true;
    }

    private showCached(raw: Record<string, unknown>): void {
        if (!this.applyCapabilities(this.props.client.getCachedCapabilities() ?? {})) return;
        this.setBaseline(raw);
        this.adoptBaseline();
        this.snapshot.merge({ state: "ready", tagOptions: spaceTagOptions(this.props.client) });
    }

    private setBaseline(raw: Record<string, unknown>): void {
        this.raw = raw;
        this.baseline = parseRichProfile(raw);
        this.baselineName = typeof raw.displayname === "string" ? raw.displayname : "";
        this.baselineAvatarMxc = typeof raw.avatar_url === "string" ? raw.avatar_url : undefined;
    }

    private load = async (): Promise<boolean> => {
        const { client } = this.props;
        const userId = client.getSafeUserId();
        const showingCache = this.snapshot.current.state === "ready";
        try {
            if (!(await client.doesServerSupportExtendedProfiles())) {
                if (!this.isDisposed) this.snapshot.merge({ state: "unsupported" });
                return false;
            }
            if (!this.applyCapabilities((await client.getCapabilities()) ?? {})) return false;
            // Fresh rather than cached: saving against stale values could overwrite a change from another device.
            const raw = await client.getExtendedProfile(userId);
            if (this.isDisposed) return false;
            this.store.set(userId, raw);
            if (showingCache) {
                this.mergeFresh(raw);
            } else {
                this.setBaseline(raw);
                this.adoptBaseline();
            }
            this.snapshot.merge({ state: "ready", tagOptions: spaceTagOptions(client) });
            void this.backfillCovers();
            return true;
        } catch (error) {
            if (error instanceof MatrixError && error.errcode === "M_NOT_FOUND") {
                if (showingCache) this.mergeFresh({});
                else this.adoptBaseline();
                if (!this.isDisposed) {
                    this.snapshot.merge({ state: "ready", canSetDisplayName: true, canSetAvatar: true });
                }
                return true;
            }
            logger.warn("Could not load the profile to edit", error);
            // A cached draft stays usable; saving reads the profile again first.
            if (!this.isDisposed && !showingCache) this.snapshot.merge({ state: "unsupported" });
            return false;
        }
    };

    /**
     * Take in the profile just read from the server while a cached copy is on screen. Anything the person has not
     * touched follows the server; anything they changed keeps their edit.
     */
    private mergeFresh(raw: Record<string, unknown>): void {
        const { draft: current } = this.snapshot.current;
        if (!this.isDirty(current)) {
            this.setBaseline(raw);
            this.adoptBaseline();
            return;
        }
        const before = {
            draft: this.baselineDraft(),
            avatarMxc: this.baselineAvatarMxc,
            bannerMxc: this.baseline.bannerMxc,
            bannerAnimated: this.baseline.bannerAnimated,
            nameplateMxc: nameplateMxcOf(this.baseline),
            board: this.baseline.board,
        };
        this.setBaseline(raw);
        const after = this.baselineDraft();
        const merged: DesktopProfileEditorDraft = { ...current };
        const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
        for (const key of DRAFT_SCALAR_KEYS) {
            if (same(current[key], before.draft[key])) (merged as unknown as Record<string, unknown>)[key] = after[key];
        }
        // The nameplate's preset, image mode, image and pending upload only make sense together.
        const nameplateTouched =
            !!this.pendingNameplate ||
            this.nameplateMxc !== before.nameplateMxc ||
            current.nameplate !== before.draft.nameplate ||
            current.hasNameplateImage !== before.draft.hasNameplateImage;
        if (!nameplateTouched) {
            merged.nameplate = after.nameplate;
            merged.hasNameplateImage = after.hasNameplateImage;
            this.nameplateMxc = nameplateMxcOf(this.baseline);
            this.nameplateAnimated = nameplateAnimatedOf(this.baseline);
        }
        merged.links = mergeEdits(
            before.draft.links,
            current.links,
            after.links,
            (link) => link.url,
            (a, b) => a.label === b.label && a.url === b.url,
        );
        if (!this.pendingAvatar && this.avatarMxc === before.avatarMxc) this.avatarMxc = this.baselineAvatarMxc;
        if (!this.pendingBanner && this.bannerMxc === before.bannerMxc) {
            this.bannerMxc = this.baseline.bannerMxc;
            this.bannerAnimated = this.baseline.bannerAnimated;
            this.bannerFrame = this.baseline.bannerFrame;
        }
        // Board tiles are told apart by their image; a tile still being uploaded is always one of ours.
        this.board = mergeEdits<EditorBoardItem>(
            before.board.map((item) => ({ id: "", title: item.title, caption: item.caption ?? "", mxc: item.mxc })),
            this.board,
            this.boardFromBaseline(),
            (item) => item.mxc ?? item.id,
            (a, b) => a.title === b.title && a.caption === b.caption && !a.pending && !b.pending,
        );
        this.publish(merged, {});
    }

    private boardFromBaseline(): EditorBoardItem[] {
        return this.baseline.board.map((item) => ({
            id: this.newId(),
            title: item.title,
            caption: item.caption ?? "",
            mxc: item.mxc,
        }));
    }

    /** The draft that matches what is stored. */
    private baselineDraft(): DesktopProfileEditorDraft {
        const profile = this.baseline;
        return {
            displayName: this.baselineName,
            pronouns: profile.pronouns ?? "",
            bio: profile.bio ?? "",
            statusEmoji: profile.status?.emoji ?? "",
            statusText: profile.status?.text ?? "",
            theme: profile.theme,
            decoration: profile.decoration,
            effect: profile.effect,
            nameplate: profile.nameplate && "preset" in profile.nameplate ? profile.nameplate.preset : undefined,
            hasNameplateImage: !!nameplateMxcOf(profile),
            nameStyle: nameStyleFromRichProfile(profile) ?? { font: "default", effect: "none" },
            links: profile.links.map((link) => ({
                id: this.newId(),
                label: link.label,
                url: link.url,
                invalid: false,
            })),
            boardTitle: profile.boardTitle ?? "",
            board: [],
            favouriteGame: profile.favouriteGame ? this.editorEntry(profile.favouriteGame) : undefined,
            rotation: (profile.rotation ?? []).map((game) => this.editorEntry(game)),
            games: (profile.games ?? []).map((game) => this.editorGame(game)),
            wantToPlay: (profile.wantToPlay ?? []).map((game) => this.editorGame(game)),
            tagSpaceId: profile.tagSpaceId,
        };
    }

    /** Make the draft match what is stored, discarding anything unsaved. */
    private adoptBaseline(): void {
        const profile = this.baseline;
        this.revokePreviews();
        this.avatarMxc = this.baselineAvatarMxc;
        this.bannerMxc = profile.bannerMxc;
        this.bannerAnimated = profile.bannerAnimated;
        this.bannerFrame = profile.bannerFrame;
        this.nameplateMxc = nameplateMxcOf(profile);
        this.nameplateAnimated = nameplateAnimatedOf(profile);
        this.board = this.boardFromBaseline();
        this.publish(this.baselineDraft(), { error: undefined });
    }

    private newId(): string {
        return `item-${this.nextId++}`;
    }

    private revokePreviews(): void {
        this.bannerPick++;
        this.nameplatePick++;
        const images = [
            this.pendingAvatar,
            this.pendingBanner,
            this.pendingNameplate,
            ...this.board.map((i) => i.pending),
        ];
        for (const image of images) {
            if (image) URL.revokeObjectURL(image.previewUrl);
        }
        this.pendingAvatar = this.pendingBanner = this.pendingNameplate = undefined;
    }

    /** The profile the draft describes, with the media chosen so far. */
    private draftProfile(draft: DesktopProfileEditorDraft): RichProfile {
        const nameStyle = draft.nameStyle;
        const bannerMxc = this.bannerMxc;
        let nameplate: RichNameplate | undefined;
        if (draft.hasNameplateImage && this.nameplateMxc) {
            nameplate = { mxc: this.nameplateMxc, ...(this.nameplateAnimated ? { animated: true } : {}) };
        } else if (draft.nameplate) nameplate = { preset: draft.nameplate };
        const board: RichBoardItem[] = this.board.map((item) => ({
            title: item.title.trim(),
            caption: item.caption.trim() || undefined,
            mxc: item.mxc,
        }));
        return {
            ...this.baseline,
            bannerMxc,
            bannerAnimated: bannerMxc ? this.bannerAnimated : undefined,
            bannerFrame: bannerMxc ? this.bannerFrame : undefined,
            animatedAvatarMxc:
                this.avatarMxc && this.avatarMxc === this.baseline.animatedAvatarMxc ? this.avatarMxc : undefined,
            bio: draft.bio.trim() || undefined,
            pronouns: draft.pronouns.trim() || undefined,
            theme: draft.theme,
            decoration: draft.decoration,
            effect: draft.effect,
            nameplate,
            nameFont: nameStyle.font,
            nameEffect: nameStyle.effect,
            nameColour: nameStyle.colour,
            nameColourEnd: nameStyle.colourEnd,
            links: draft.links.flatMap((link) => {
                const parsed = parseProfileUrl(link.url);
                return parsed ? [{ label: link.label.trim() || parsed.host, url: parsed.url }] : [];
            }),
            boardTitle: draft.boardTitle.trim() || undefined,
            board,
            favouriteGame: draft.favouriteGame ? this.richEntry(draft.favouriteGame) : undefined,
            rotation: draft.rotation.length ? draft.rotation.map((game) => this.richEntry(game)) : undefined,
            games: draft.games.length ? draft.games.map((game) => this.richGame(game)) : undefined,
            wantToPlay: draft.wantToPlay.length ? draft.wantToPlay.map((game) => this.richGame(game)) : undefined,
            tagSpaceId: draft.tagSpaceId,
        };
    }

    /** Covers fetched or uploaded during this session, by {@link gameKey}. */
    private covers = new Map<string, GameCoverState>();

    /** The same game as stored on the profile, in any list, for its icon and cover. */
    private storedGame(game: { id?: string; name: string }): RichGame | undefined {
        const key = gameKey(game);
        const { favouriteGame, rotation, games, wantToPlay } = this.baseline;
        return [favouriteGame, ...(rotation ?? []), ...(games ?? []), ...(wantToPlay ?? [])].find(
            (stored): stored is RichGame => !!stored && gameKey(stored) === key,
        );
    }

    private coverMxc(game: { id?: string; name: string }): string | undefined {
        const session = this.covers.get(gameKey(game));
        if (session && "mxc" in session) return session.mxc;
        return session ? undefined : this.storedGame(game)?.cover;
    }

    private editorGame(game: RichGame): DesktopProfileEditorGame {
        const session = this.covers.get(gameKey(game));
        const coverUrl =
            session && "dataUrl" in session ? session.dataUrl : coverImageUrl(this.coverMxc(game) ?? game.cover);
        return { ...(game.id ? { id: game.id } : {}), name: game.name, ...(coverUrl ? { coverUrl } : {}) };
    }

    private editorEntry(game: RichGameEntry): DesktopProfileEditorGameEntry {
        return { ...this.editorGame(game), comment: game.comment ?? "", tags: game.tags ?? [] };
    }

    /** A picked game as stored: icon and cover kept from the profile, or the ones found or uploaded since. */
    private richGame(game: DesktopProfileEditorGame): RichGame {
        const mxc = this.storedGame(game)?.mxc ?? (game.id ? this.props.gameIcon?.(game.id) : undefined);
        const cover = this.coverMxc(game);
        return {
            ...(game.id ? { id: game.id } : {}),
            name: game.name,
            ...(mxc ? { mxc } : {}),
            ...(cover ? { cover } : {}),
        };
    }

    private richEntry(game: DesktopProfileEditorGameEntry): RichGameEntry {
        const comment = game.comment.trim();
        return {
            ...this.richGame(game),
            ...(comment ? { comment } : {}),
            ...(game.tags.length ? { tags: game.tags } : {}),
        };
    }

    private searchToken = 0;

    public searchGames = (query: string, list: DesktopProfileEditorGameList = "liked"): void => {
        const token = ++this.searchToken;
        const search = this.props.searchGames;
        if (!query.trim() || !search) {
            this.snapshot.merge({ gameResults: [], gameSearchList: list });
            return;
        }
        void search(query.trim())
            .then((results) => {
                if (token === this.searchToken && !this.isDisposed) {
                    this.snapshot.merge({ gameResults: results, gameSearchList: list });
                }
            })
            .catch(() => undefined);
    };

    public addGame = (picked: DesktopProfileEditorGame, list: DesktopProfileEditorGameList = "liked"): void => {
        const draft = this.snapshot.current.draft;
        const name = picked.name.trim().slice(0, MAX_GAME_NAME_LENGTH);
        if (!name) return;
        const base = { ...(picked.id ? { id: picked.id } : {}), name };
        const stored = this.storedGame(base);
        const game = stored ? this.editorGame({ ...stored, ...base }) : this.editorGame(base);
        if (list === "favourite") {
            this.update({ favouriteGame: { ...game, comment: "", tags: [] } });
        } else {
            const key = GAME_LIST_KEYS[list];
            const games: DesktopProfileEditorGame[] = draft[key];
            const max =
                list === "rotation"
                    ? MAX_ROTATION_GAMES
                    : list === "want"
                      ? MAX_WANT_TO_PLAY_GAMES
                      : MAX_FAVOURITE_GAMES;
            if (games.length >= max || games.some((g) => gameKey(g) === gameKey(game))) return;
            this.update({ [key]: [...games, list === "rotation" ? { ...game, comment: "", tags: [] } : game] });
        }
        if (!game.coverUrl && picked.steamAppId) void this.fetchCover(base, picked.steamAppId);
    };

    /**
     * Games saved before covers existed get one now: found on this computer like a newly picked game's, shown in the
     * draft and uploaded with the next save.
     */
    private async backfillCovers(): Promise<void> {
        const { searchGames, gameCover } = this.props;
        if (!searchGames || !gameCover) return;
        const { favouriteGame, rotation, games, wantToPlay } = this.baseline;
        const missing = new Map<string, RichGame>();
        for (const game of [favouriteGame, ...(rotation ?? []), ...(games ?? []), ...(wantToPlay ?? [])]) {
            if (game?.id && !game.cover) missing.set(gameKey(game), game);
        }
        // One at a time: each lookup reads the game list and the Steam library on this computer.
        for (const game of missing.values()) {
            if (this.isDisposed) return;
            const results = await searchGames(game.name).catch(() => []);
            const steamAppId = results.find((result) => result.id === game.id)?.steamAppId;
            if (steamAppId) await this.fetchCover(game, steamAppId);
        }
    }

    /** Fetch a newly picked game's cover on this computer; it is uploaded with the next save. */
    private async fetchCover(game: { id?: string; name: string }, steamAppId: string): Promise<void> {
        const key = gameKey(game);
        if (this.covers.has(key) || !this.props.gameCover) return;
        const dataUrl = await this.props.gameCover({ steamAppId }).catch(() => null);
        if (!dataUrl?.startsWith("data:image/") || this.isDisposed || this.covers.has(key)) return;
        this.covers.set(key, { dataUrl });
        this.refreshCovers(key);
    }

    /** Show a game's new cover wherever it is in the draft. */
    private refreshCovers(key: string): void {
        const draft = this.snapshot.current.draft;
        const withCover = <T extends DesktopProfileEditorGame>(game: T): T =>
            gameKey(game) === key ? { ...game, ...this.editorGame(game) } : game;
        this.update({
            favouriteGame: draft.favouriteGame && withCover(draft.favouriteGame),
            rotation: draft.rotation.map(withCover),
            games: draft.games.map(withCover),
            wantToPlay: draft.wantToPlay.map(withCover),
        });
    }

    public removeGame = (index: number, list: DesktopProfileEditorGameList = "liked"): void => {
        if (list === "favourite") {
            this.update({ favouriteGame: undefined });
            return;
        }
        const key = GAME_LIST_KEYS[list];
        const games: DesktopProfileEditorGame[] = this.snapshot.current.draft[key];
        this.update({ [key]: games.filter((_, i) => i !== index) });
    };

    private updateEntry(
        list: "favourite" | "rotation",
        index: number,
        change: (entry: DesktopProfileEditorGameEntry) => DesktopProfileEditorGameEntry,
    ): void {
        const draft = this.snapshot.current.draft;
        if (list === "favourite") {
            if (draft.favouriteGame) this.update({ favouriteGame: change(draft.favouriteGame) });
            return;
        }
        if (!draft.rotation[index]) return;
        this.update({ rotation: draft.rotation.map((entry, i) => (i === index ? change(entry) : entry)) });
    }

    public setGameComment = (list: "favourite" | "rotation", index: number, comment: string): void => {
        this.updateEntry(list, index, (entry) => ({ ...entry, comment: comment.slice(0, MAX_GAME_COMMENT_LENGTH) }));
    };

    public toggleGameTag = (list: "favourite" | "rotation", index: number, tag: ProfileGameTag): void => {
        this.updateEntry(list, index, (entry) => ({ ...entry, tags: toggleProfileGameTag(entry.tags, tag) }));
    };

    private isDirty(draft: DesktopProfileEditorDraft): boolean {
        if (this.pendingAvatar || this.pendingBanner || this.pendingNameplate) return true;
        if (this.board.some((item) => item.pending)) return true;
        // A cover found for a game (such as one saved before covers existed) is saved with the next save.
        const drafted = [draft.favouriteGame, ...draft.rotation, ...draft.games, ...draft.wantToPlay];
        if (drafted.some((game) => game && "dataUrl" in (this.covers.get(gameKey(game)) ?? {}))) return true;
        if (draft.displayName.trim() !== this.baselineName.trim()) return true;
        if (this.avatarMxc !== this.baselineAvatarMxc) return true;
        if (draft.links.some((link) => link.invalid)) return true;
        if (this.statusChanged(draft)) return true;
        // Key order differs between a parsed profile and a draft, so compare with keys sorted.
        const comparable = (profile: RichProfile): string =>
            sortedJson({
                ...profile,
                status: undefined,
                timezone: undefined,
                nameFont: profile.nameFont === "default" ? undefined : profile.nameFont,
                nameEffect: profile.nameEffect === "none" ? undefined : profile.nameEffect,
                bannerAnimated: profile.bannerAnimated || undefined,
                board: profile.board.map((item) => ({ ...item, caption: item.caption || undefined })),
            });
        return comparable(this.draftProfile(draft)) !== comparable(this.baseline);
    }

    private statusChanged(draft: DesktopProfileEditorDraft): boolean {
        return (
            draft.statusText.trim() !== (this.baseline.status?.text ?? "") ||
            (!!draft.statusText.trim() && draft.statusEmoji !== (this.baseline.status?.emoji ?? ""))
        );
    }

    /** Recalculate everything that follows from the draft. */
    private publish(
        draft: DesktopProfileEditorDraft,
        extra: Partial<DesktopProfileEditorViewSnapshot> = { error: undefined, saved: false },
    ): void {
        const profile = this.draftProfile(draft);
        const editorBoard = this.board.map((item) => ({
            id: item.id,
            title: item.title,
            caption: item.caption,
            imageUrl:
                item.pending?.previewUrl ??
                (item.mxc
                    ? (mediaFromMxc(item.mxc).getThumbnailOfSourceHttp(96, 128, "crop") ?? undefined)
                    : undefined),
        }));
        const nextDraft: DesktopProfileEditorDraft = { ...draft, board: editorBoard };
        this.snapshot.merge({
            draft: nextDraft,
            preview: this.previewIdentity(nextDraft, profile),
            hasBanner: !!(this.bannerMxc || this.pendingBanner),
            hasAvatar: !!(this.avatarMxc || this.pendingAvatar),
            dirty: this.isDirty(nextDraft),
            tooLarge: richFieldBytes(profile) > MAX_RICH_FIELD_BYTES,
            ...extra,
        });
    }

    private previewIdentity(draft: DesktopProfileEditorDraft, profile: RichProfile): DesktopProfileIdentitySnapshot {
        const { client } = this.props;
        const appearance: DesktopProfileAppearance = {
            bannerUrl:
                this.pendingBanner?.previewUrl ??
                (this.bannerMxc
                    ? (mediaFromMxc(this.bannerMxc).getThumbnailOfSourceHttp(960, 384, "scale") ?? undefined)
                    : undefined),
            // A picked file plays from its preview already; a saved animated banner plays from its original.
            bannerAnimatedUrl:
                !this.pendingBanner && this.bannerMxc && this.bannerAnimated
                    ? (mediaFromMxc(this.bannerMxc).srcHttp ?? undefined)
                    : undefined,
            bannerFrame: this.bannerFrame,
            theme: draft.theme,
            decoration: draft.decoration,
            effect: draft.effect,
            nameplate: draft.hasNameplateImage
                ? {
                      imageUrl:
                          this.pendingNameplate?.previewUrl ??
                          (this.nameplateMxc
                              ? (mediaFromMxc(this.nameplateMxc).getThumbnailOfSourceHttp(480, 96, "scale") ?? "")
                              : ""),
                      animatedUrl:
                          !this.pendingNameplate && this.nameplateMxc && this.nameplateAnimated
                              ? (mediaFromMxc(this.nameplateMxc).srcHttp ?? undefined)
                              : undefined,
                  }
                : draft.nameplate
                  ? { preset: draft.nameplate }
                  : undefined,
            nameStyle: draft.nameStyle,
        };
        const statusText = draft.statusText.trim();
        const tag = this.snapshot.current.tagOptions.find((option) => option.spaceId === draft.tagSpaceId);
        return {
            userId: client.getSafeUserId(),
            displayName: draft.displayName.trim() || client.getSafeUserId(),
            avatarUrl:
                this.pendingAvatar?.previewUrl ??
                (this.avatarMxc
                    ? (mediaFromMxc(this.avatarMxc).getThumbnailOfSourceHttp(160, 160, "crop") ?? undefined)
                    : undefined),
            presence: "online",
            roles: [],
            status: statusText ? { emoji: draft.statusEmoji || "💬", text: statusText } : undefined,
            appearance,
            pronouns: profile.pronouns,
            bio: profile.bio,
            tag: tag && { label: tag.label, emoji: tag.emoji, colour: tag.colour, spaceName: tag.spaceName },
        };
    }

    public update = (patch: Partial<DesktopProfileEditorDraft>): void => {
        // Choosing a built-in nameplate overtakes an image still being examined.
        if ("nameplate" in patch || "hasNameplateImage" in patch) this.nameplatePick++;
        this.publish({ ...this.snapshot.current.draft, ...patch });
    };

    /** Whether a file is an image the profile can use, saying why not when it is not. */
    private checkImageType(file: File): boolean {
        if (file.type.startsWith("image/") && file.type !== "image/svg+xml") return true;
        this.snapshot.merge({ error: _t("desktop|profile_editor|error_image_type") });
        return false;
    }

    /** Accept an image, or say why not. */
    private takeImage(file: File): PendingImage | undefined {
        if (!this.checkImageType(file)) return undefined;
        if (file.size > MAX_IMAGE_BYTES) {
            this.snapshot.merge({ error: _t("desktop|profile_editor|error_image_size") });
            return undefined;
        }
        return { file, previewUrl: URL.createObjectURL(file) };
    }

    public chooseAvatar = async (file: File): Promise<void> => {
        if (!this.checkImageType(file)) return;
        const edited = await editImage(file, "avatar");
        if (!edited || this.isDisposed) return;
        const image = this.takeImage(edited);
        if (!image) return;
        if (this.pendingAvatar) URL.revokeObjectURL(this.pendingAvatar.previewUrl);
        this.pendingAvatar = image;
        this.publish(this.snapshot.current.draft);
    };

    public removeAvatar = (): void => {
        if (this.pendingAvatar) URL.revokeObjectURL(this.pendingAvatar.previewUrl);
        this.pendingAvatar = undefined;
        this.avatarMxc = undefined;
        this.publish(this.snapshot.current.draft);
    };

    /**
     * Let the person frame a banner. A still one is cropped into a new file; an animated one stays as it is, so it keeps
     * moving, and the framing is stored beside it.
     */
    public chooseBanner = async (file: File): Promise<void> => {
        if (!this.checkImageType(file)) return;
        const pick = ++this.bannerPick;
        const framed = await frameImage(file, "banner");
        if (!framed || this.isDisposed || pick !== this.bannerPick) return;
        // Examined before a preview exists, so nothing is left to release if this pick is overtaken meanwhile.
        const animated = await isAnimatedImage(framed.file);
        if (this.isDisposed || pick !== this.bannerPick) return;
        const image = this.takeImage(framed.file);
        if (!image) return;
        if (this.pendingBanner) URL.revokeObjectURL(this.pendingBanner.previewUrl);
        this.pendingBanner = { ...image, animated };
        this.bannerFrame = framed.frame;
        this.publish(this.snapshot.current.draft);
    };

    public removeBanner = (): void => {
        this.bannerPick++;
        if (this.pendingBanner) URL.revokeObjectURL(this.pendingBanner.previewUrl);
        this.pendingBanner = undefined;
        this.bannerMxc = undefined;
        this.bannerAnimated = undefined;
        this.bannerFrame = undefined;
        this.publish(this.snapshot.current.draft);
    };

    public chooseNameplateImage = async (file: File): Promise<void> => {
        if (!this.checkImageType(file)) return;
        const pick = ++this.nameplatePick;
        const animated = await isAnimatedImage(file);
        if (this.isDisposed || pick !== this.nameplatePick) return;
        const image = this.takeImage(file);
        if (!image) return;
        if (this.pendingNameplate) URL.revokeObjectURL(this.pendingNameplate.previewUrl);
        this.pendingNameplate = { ...image, animated };
        this.publish({ ...this.snapshot.current.draft, nameplate: undefined, hasNameplateImage: true });
    };

    public surpriseName = (): void => {
        const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];
        const colour = (): string => `hsl(${Math.floor(Math.random() * 360)} 90% 70%)`;
        this.update({
            nameStyle: {
                font: pick(PROFILE_NAME_FONTS),
                effect: pick(PROFILE_NAME_EFFECTS.filter((effect) => effect !== "none")),
                colour: hslToHex(colour()),
                colourEnd: hslToHex(colour()),
            },
        });
    };

    public addLink = (): void => {
        const { draft } = this.snapshot.current;
        if (draft.links.length >= MAX_LINKS) return;
        this.update({ links: [...draft.links, { id: this.newId(), label: "", url: "", invalid: false }] });
    };

    public updateLink = (id: string, patch: { label?: string; url?: string }): void => {
        const { draft } = this.snapshot.current;
        this.update({
            links: draft.links.map((link) => {
                if (link.id !== id) return link;
                const next = { ...link, ...patch };
                return { ...next, invalid: !!next.url.trim() && !parseProfileUrl(next.url) };
            }),
        });
    };

    public removeLink = (id: string): void => {
        const { draft } = this.snapshot.current;
        this.update({ links: draft.links.filter((link) => link.id !== id) });
    };

    public addBoardItem = (file: File): void => {
        if (this.board.length >= MAX_BOARD_ITEMS) return;
        const image = this.takeImage(file);
        if (!image) return;
        const title = file.name.replace(/\.[^.]+$/, "").slice(0, 60);
        this.board = [...this.board, { id: this.newId(), title, caption: "", pending: image }];
        this.publish(this.snapshot.current.draft);
    };

    public updateBoardItem = (id: string, patch: { title?: string; caption?: string }): void => {
        this.board = this.board.map((item) => (item.id === id ? { ...item, ...patch } : item));
        this.publish(this.snapshot.current.draft);
    };

    public removeBoardItem = (id: string): void => {
        const removed = this.board.find((item) => item.id === id);
        if (removed?.pending) URL.revokeObjectURL(removed.pending.previewUrl);
        this.board = this.board.filter((item) => item.id !== id);
        this.publish(this.snapshot.current.draft);
    };

    public reset = (): void => {
        // Covers not uploaded yet go too, so the draft is the saved profile again.
        for (const [key, cover] of this.covers) if ("dataUrl" in cover) this.covers.delete(key);
        this.adoptBaseline();
    };

    /** Upload everything still only on this computer. What finishes stays uploaded, so a retry skips it. */
    private async uploadPending(): Promise<void> {
        const { client } = this.props;
        if (this.pendingBanner) {
            const { content_uri: uri } = await client.uploadContent(this.pendingBanner.file);
            // Checked from the file itself: a PNG or WebP may or may not move, whatever its type says.
            this.bannerAnimated =
                (this.pendingBanner.animated ?? ANIMATED_TYPES.has(this.pendingBanner.file.type)) || undefined;
            // Framing only applies to the file it was chosen for; a still banner was cropped into its file.
            if (!this.bannerAnimated) this.bannerFrame = undefined;
            this.bannerMxc = uri;
            URL.revokeObjectURL(this.pendingBanner.previewUrl);
            this.pendingBanner = undefined;
        }
        if (this.pendingNameplate) {
            const { content_uri: uri } = await client.uploadContent(this.pendingNameplate.file);
            this.nameplateMxc = uri;
            this.nameplateAnimated = this.pendingNameplate.animated || undefined;
            URL.revokeObjectURL(this.pendingNameplate.previewUrl);
            this.pendingNameplate = undefined;
        }
        const draft = this.snapshot.current.draft;
        const picked = [draft.favouriteGame, ...draft.rotation, ...draft.games, ...draft.wantToPlay];
        for (const game of picked) {
            const session = game && this.covers.get(gameKey(game));
            if (!session || !("dataUrl" in session)) continue;
            const { content_uri: uri } = await client.uploadContent(dataUrlToBlob(session.dataUrl), {
                type: "image/jpeg",
                name: "cover.jpg",
            });
            this.covers.set(gameKey(game), { mxc: uri });
        }
        for (const item of this.board) {
            if (!item.pending) continue;
            const { content_uri: uri } = await client.uploadContent(item.pending.file);
            item.mxc = uri;
            URL.revokeObjectURL(item.pending.previewUrl);
            item.pending = undefined;
        }
    }

    /** Run a request, waiting out one short rate limit rather than failing a save the person just asked for. */
    private async withRateLimit<T>(request: () => Promise<T>): Promise<T> {
        try {
            return await request();
        } catch (error) {
            const wait =
                error instanceof MatrixError && error.errcode === "M_LIMIT_EXCEEDED" ? error.getRetryAfterMs() : null;
            if (wait === null || wait > MAX_RETRY_WAIT_MS) throw error;
            await new Promise((resolve) => setTimeout(resolve, wait));
            return request();
        }
    }

    private async saveAvatar(animatedAvatar: { mxc?: string }): Promise<void> {
        const { client } = this.props;
        if (this.pendingAvatar) {
            const { file, previewUrl } = this.pendingAvatar;
            const { content_uri: uri } = await client.uploadContent(file);
            await this.withRateLimit(() => client.setAvatarUrl(uri));
            this.avatarMxc = uri;
            this.baselineAvatarMxc = uri;
            this.raw = { ...this.raw, avatar_url: uri };
            if (ANIMATED_TYPES.has(file.type)) animatedAvatar.mxc = uri;
            URL.revokeObjectURL(previewUrl);
            this.pendingAvatar = undefined;
        } else if (this.avatarMxc !== this.baselineAvatarMxc) {
            // An empty string, because Synapse answers an unset value with an error.
            await this.withRateLimit(() => client.setAvatarUrl(""));
            this.baselineAvatarMxc = undefined;
            const { avatar_url: _removed, ...rest } = this.raw;
            this.raw = rest;
        }
    }

    public save = async (): Promise<void> => {
        const { client } = this.props;
        const { saving, tooLarge } = this.snapshot.current;
        if (saving || tooLarge) return;
        if (this.snapshot.current.draft.links.some((link) => link.invalid)) {
            this.snapshot.merge({ error: _t("desktop|profile_editor|error_link") });
            return;
        }
        this.snapshot.merge({ saving: true, error: undefined, saved: false });
        const userId = client.getSafeUserId();
        try {
            // Never write over the server from a cached copy: wait for (or retry) the fresh read first.
            if (!(await this.fresh)) this.fresh = this.load();
            if (!(await this.fresh)) {
                if (!this.isDisposed) {
                    this.snapshot.merge({ saving: false, error: _t("desktop|profile_editor|error_generic") });
                }
                return;
            }
            if (this.isDisposed || this.snapshot.current.state !== "ready") return;
            // The fresh read may have found that the server now manages the name or avatar, after editing started
            // with what the client last knew. Leave those alone rather than have the whole save rejected.
            const { canSetDisplayName, canSetAvatar } = this.snapshot.current;
            if (!canSetAvatar) {
                if (this.pendingAvatar) URL.revokeObjectURL(this.pendingAvatar.previewUrl);
                this.pendingAvatar = undefined;
                this.avatarMxc = this.baselineAvatarMxc;
            }
            await this.uploadPending();
            const draft = this.snapshot.current.draft;
            const animatedAvatar: { mxc?: string } = { mxc: this.baseline.animatedAvatarMxc };
            if (canSetAvatar) await this.saveAvatar(animatedAvatar);
            const displayName = draft.displayName.trim();
            if (canSetDisplayName && displayName !== this.baselineName.trim() && displayName) {
                await this.withRateLimit(() => client.setDisplayName(displayName));
                this.baselineName = displayName;
                this.raw = { ...this.raw, displayname: displayName };
            }

            const next = { ...this.draftProfile(draft), animatedAvatarMxc: animatedAvatar.mxc };
            const writes = buildProfileWrites(this.raw, this.baseline, next, getCurrentLanguage());
            for (const { key, value } of writes) {
                if (!this.canWrite(key)) continue;
                if (value === null) {
                    await this.withRateLimit(() => client.deleteExtendedProfileProperty(key));
                    const { [key]: _removed, ...rest } = this.raw;
                    this.raw = rest;
                } else {
                    await this.withRateLimit(() => client.setExtendedProfileProperty(key, value));
                    this.raw = { ...this.raw, [key]: value };
                }
            }

            if (this.statusChanged(draft)) {
                const text = draft.statusText.trim();
                if (text) {
                    const status = { emoji: draft.statusEmoji || "💬", text };
                    await this.withRateLimit(() => setUserStatus(client, status));
                    this.raw = { ...this.raw, "org.matrix.msc4426.status": status };
                } else {
                    await this.withRateLimit(() => clearAllUserStatus(client));
                    const { "org.matrix.msc4426.status": _removed, ...rest } = this.raw;
                    this.raw = rest;
                }
            }

            this.baseline = parseRichProfile(this.raw);
            this.store.set(userId, this.raw);
            // People looking at this profile may not otherwise notice for minutes; this is only a courtesy.
            void this.store
                .announceUpdate()
                .catch((error) => logger.warn("Could not announce the profile update", error));
            if (this.isDisposed) return;
            this.adoptBaseline();
            this.snapshot.merge({ saving: false, saved: true, error: undefined });
        } catch (error) {
            logger.warn("Could not save the profile", error);
            if (this.isDisposed) return;
            this.snapshot.merge({ saving: false, error: saveErrorMessage(error) });
        }
    };
}

/** Draft fields that are plain values, refreshed one by one when a newer profile arrives. */
const DRAFT_SCALAR_KEYS = [
    "displayName",
    "pronouns",
    "bio",
    "statusEmoji",
    "statusText",
    "theme",
    "decoration",
    "effect",
    "nameStyle",
    "boardTitle",
    "games",
    "favouriteGame",
    "rotation",
    "wantToPlay",
    "tagSpaceId",
] as const satisfies readonly (keyof DesktopProfileEditorDraft)[];

/**
 * Combine a list edited here with the server's newer copy, item by item: the server's list, with what was removed,
 * changed or added here applied on top. An item changed here but removed elsewhere is kept, since the edit is newer.
 *
 * @param before - The list as it was when editing started.
 * @param current - The list as edited here.
 * @param after - The list as the server has it now.
 * @param key - What identifies an item across the three.
 * @param equal - Whether two versions of an item are the same.
 */
function mergeEdits<T>(
    before: T[],
    current: T[],
    after: T[],
    key: (item: T) => string,
    equal: (a: T, b: T) => boolean,
): T[] {
    const beforeByKey = new Map(before.map((item) => [key(item), item]));
    const currentByKey = new Map(current.map((item) => [key(item), item]));
    const afterKeys = new Set(after.map(key));
    const merged: T[] = [];
    for (const item of after) {
        const original = beforeByKey.get(key(item));
        const edited = currentByKey.get(key(item));
        if (original && !edited) continue;
        merged.push(edited && (!original || !equal(original, edited)) ? edited : item);
    }
    for (const item of current) {
        if (afterKeys.has(key(item))) continue;
        const original = beforeByKey.get(key(item));
        if (!original || !equal(original, item)) merged.push(item);
    }
    return merged;
}

function nameplateMxcOf(profile: RichProfile): string | undefined {
    return profile.nameplate && "mxc" in profile.nameplate ? profile.nameplate.mxc : undefined;
}

function nameplateAnimatedOf(profile: RichProfile): boolean | undefined {
    return profile.nameplate && "mxc" in profile.nameplate ? profile.nameplate.animated : undefined;
}

function saveErrorMessage(error: unknown): string {
    if (error instanceof MatrixError) {
        if (error.errcode === "M_PROFILE_TOO_LARGE" || error.errcode === "M_TOO_LARGE") {
            return _t("desktop|profile_editor|error_too_large");
        }
        if (error.errcode === "M_LIMIT_EXCEEDED") return _t("desktop|profile_editor|error_rate_limit");
        if (error.errcode === "M_FORBIDDEN") return _t("desktop|profile_editor|error_forbidden");
    }
    return _t("desktop|profile_editor|error_generic");
}

/** The profile field only accepts `#rrggbb`. */
function hslToHex(hsl: string): string {
    const match = /hsl\((\d+) (\d+)% (\d+)%\)/.exec(hsl);
    const [h, s, l] = match ? [Number(match[1]), Number(match[2]) / 100, Number(match[3]) / 100] : [0, 0, 1];
    const channel = (n: number): string => {
        const k = (n + h / 30) % 12;
        const value = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(value * 255)
            .toString(16)
            .padStart(2, "0");
    };
    return `#${channel(0)}${channel(8)}${channel(4)}`;
}
