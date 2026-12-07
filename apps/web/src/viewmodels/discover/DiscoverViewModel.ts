/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type DiscoverCategory,
    type DiscoverEntry,
    type DiscoverSection,
    type DiscoverSource,
    type DiscoverViewModel as DiscoverViewModelInterface,
    type DiscoverViewSnapshot,
} from "@element-hq/web-shared-components";
import {
    JoinRule,
    RoomEvent,
    RoomType,
    type IPublicRoomsChunkRoom,
    type IRoomDirectoryOptions,
    type MatrixClient,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import defaultDispatcher, { type MatrixDispatcher } from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ActionPayload } from "../../dispatcher/payloads";
import { type ViewDiscoverPayload } from "../../dispatcher/payloads/ViewDiscoverPayload";
import { mediaFromMxc } from "../../customisations/Media";
import SdkConfig from "../../SdkConfig";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import { matchesCategory } from "./discoverCategories";
import { isAdultCommunity, isBlockedCommunity } from "./discoverSafety";
import { type BanListState, type BanRules, isBanned, loadBanLists } from "./discoverPolicy";
import { featuredCommunities } from "./featuredCommunities";
import { type DiscoverPreviewTarget } from "./DiscoverPreviewViewModel";
import type SpaceStore from "../../stores/spaces/SpaceStore";

/** The federation crawler Discover reads by default. It indexes public rooms on every server it can reach. */
export const CRAWLER = "matrixrooms.info";
/** Communities requested from each directory per page. */
export const PAGE_SIZE = 40;
/** Most pages one request fetches while a category tab has too few matches to fill the grid. */
const MAX_CATEGORY_PAGES = 4;
/** A category tab keeps fetching until it can show at least this many new communities. */
const CATEGORY_TARGET = 24;
/** Crawler results below this size are left out of browsing, which hides empty and abandoned rooms. */
export const MIN_CRAWLED_MEMBERS = 10;
/** How long one directory may take before Discover shows the others without it. */
const SOURCE_TIMEOUT_MS = 20_000;
const SEARCH_DEBOUNCE_MS = 300;
const AVATAR_SIZE = 96;
const TOPIC_LIMIT = 280;
/** Languages offered in the language menu; the crawler detects these reliably. */
export const LANGUAGES = ["en", "pt", "es", "fr", "de", "it", "nl", "pl", "cs", "uk", "ru", "tr", "ja", "zh", "ko"];

interface Props {
    client: MatrixClient;
    /** Opens the dialog for another directory and resolves with the server name, if one was chosen. */
    promptForServer: () => Promise<string | undefined>;
    /** Opens the preview of a community the user has not joined. */
    openPreview: (target: DiscoverPreviewTarget) => void;
    /** Opens a joined Space the way the Space bar does. */
    spaceStore: Pick<SpaceStore, "setActiveSpace">;
    dispatcher?: MatrixDispatcher;
}

/** A directory entry and the directory it came from. */
interface Row {
    room: IPublicRoomsChunkRoom;
    source: string;
}

/** Paging state of one directory for the current listing. */
interface Cursor {
    source: string;
    nextBatch?: string;
    done: boolean;
}

/** Reduces Markdown links to their text and collapses whitespace so topics fit a card. */
export function plainTopic(topic: string | undefined): string | undefined {
    if (!topic) return undefined;
    const text = topic
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_`#>]+/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!text) return undefined;
    return text.length > TOPIC_LIMIT ? `${text.slice(0, TOPIC_LIMIT).trimEnd()}…` : text;
}

/** The server part of an alias. */
function aliasServer(alias: string | undefined): string | undefined {
    const index = alias?.indexOf(":") ?? -1;
    return index >= 0 ? alias!.slice(index + 1) : undefined;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error("Directory timed out")), ms);
        promise.then(
            (value) => {
                window.clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                window.clearTimeout(timer);
                reject(error);
            },
        );
    });
}

/**
 * Backs the Discover page. Lists public Spaces or rooms from several directories at once (the user's homeserver,
 * configured directories and the federation crawler), drops what the safety checks and the user's ban lists hide,
 * groups them into topic tabs, and opens a preview of the chosen community.
 */
export class DiscoverViewModel
    extends BaseViewModel<DiscoverViewSnapshot, Props>
    implements DiscoverViewModelInterface
{
    private readonly dispatcher: MatrixDispatcher;
    /** Directory rows for the current section and search, in the order they are shown. */
    private rows: Row[] = [];
    private cursors: Cursor[] = [];
    /** Increases on every new listing so responses for an older one are dropped. */
    private generation = 0;
    private started = false;
    private searchTimer?: number;
    private roomTypeFilterSupported?: Promise<boolean>;
    private banRules: BanRules = { rooms: [], servers: [] };
    /** Featured communities with their directory details, in the configured order. */
    private featuredRows: Array<{ room: IPublicRoomsChunkRoom; category?: DiscoverCategory; language: string }> = [];

    public constructor(props: Props) {
        super(props, {
            section: "spaces",
            category: "home",
            query: "",
            language: "",
            languages: LANGUAGES,
            sources: DiscoverViewModel.sources(props.client),
            banLists: [],
            featured: [],
            entries: [],
            status: "loading",
            loadingMore: false,
            hasMore: false,
        });
        this.dispatcher = props.dispatcher ?? defaultDispatcher;
        const token = this.dispatcher.register(this.onAction);
        this.disposables.track(() => this.dispatcher.unregister(token));
        this.disposables.trackListener(props.client, RoomEvent.MyMembership, this.refreshEntries);
        this.disposables.track(() => window.clearTimeout(this.searchTimer));
    }

    /** The user's homeserver, configured directories, ones the user added, then the crawler. */
    private static sources(client: MatrixClient): DiscoverSource[] {
        const homeServer = client.getDomain() ?? "";
        const configured: string[] = SdkConfig.getObject("room_directory")?.get("servers") ?? [];
        const added: string[] = SettingsStore.getValue("room_directory_servers") ?? [];
        const disabled = new Set<string>(SettingsStore.getValue("discover_disabled_sources") ?? []);
        const others = [...new Set([...configured, ...added])]
            .filter((name) => name && name !== homeServer && name !== CRAWLER)
            .sort();
        const sources: DiscoverSource[] = [
            { id: homeServer, kind: "home", enabled: true },
            ...others.map((id): DiscoverSource => ({ id, kind: "directory", enabled: true })),
        ];
        if (homeServer !== CRAWLER) sources.push({ id: CRAWLER, kind: "crawler", enabled: true });
        return sources.map((source) => ({ ...source, enabled: !disabled.has(source.id) }));
    }

    /** Loads the directories, featured communities and ban lists on the first visit. Later visits keep the listing. */
    public start(): void {
        if (this.started) return;
        void this.loadBanLists();
        void this.loadFeatured();
        this.reload();
    }

    private onAction = (payload: ActionPayload): void => {
        if (payload.action !== Action.ViewDiscover) return;
        const { section, query } = payload as ViewDiscoverPayload;
        const changed =
            (section !== undefined && section !== this.snapshot.current.section) ||
            (query !== undefined && query !== this.snapshot.current.query);
        if (section) this.snapshot.merge({ section });
        if (query !== undefined) this.snapshot.merge({ query });
        if (changed && this.started) this.reload();
        else if (!this.started) this.start();
    };

    public setSection = (section: DiscoverSection): void => {
        if (section === this.snapshot.current.section) return;
        this.snapshot.merge({ section });
        this.publishFeatured();
        this.reload();
    };

    public setCategory = (category: DiscoverCategory): void => {
        if (category === this.snapshot.current.category) return;
        this.snapshot.merge({ category });
        this.publishFeatured();
        // Categories filter the rows already fetched, fetching more only if too few match.
        this.publish();
        const { status, loadingMore, entries, hasMore } = this.snapshot.current;
        // A listing still loading reads the new tab when its page arrives.
        if (status === "ready" && !loadingMore && entries.length < CATEGORY_TARGET && hasMore) void this.fetchMore();
    };

    public setQuery = (query: string): void => {
        this.snapshot.merge({ query });
        this.publishFeatured();
        window.clearTimeout(this.searchTimer);
        this.searchTimer = window.setTimeout(() => this.reload(), SEARCH_DEBOUNCE_MS);
    };

    public setLanguage = (language: string): void => {
        if (language === this.snapshot.current.language) return;
        this.snapshot.merge({ language });
        this.publishFeatured();
        this.reload();
    };

    public toggleSource = (id: string): void => {
        const sources = this.snapshot.current.sources.map((source) =>
            source.id === id ? { ...source, enabled: !source.enabled } : source,
        );
        this.snapshot.merge({ sources });
        const disabled = sources.filter((source) => !source.enabled).map((source) => source.id);
        void SettingsStore.setValue("discover_disabled_sources", null, SettingLevel.ACCOUNT, disabled);
        this.reload();
    };

    public addServer = (): void => {
        void this.props.promptForServer().then((server) => {
            if (!server || this.isDisposed) return;
            const added: string[] = SettingsStore.getValue("room_directory_servers") ?? [];
            if (!added.includes(server)) {
                void SettingsStore.setValue("room_directory_servers", null, SettingLevel.ACCOUNT, [...added, server]);
            }
            const { sources } = this.snapshot.current;
            const existing = sources.find((source) => source.id === server);
            if (existing?.enabled) return;
            if (existing) {
                this.toggleSource(server);
                return;
            }
            // New directories go before the crawler, which stays last.
            const crawler = sources.findIndex((source) => source.kind === "crawler");
            const next = [...sources];
            next.splice(crawler < 0 ? next.length : crawler, 0, { id: server, kind: "directory", enabled: true });
            this.snapshot.merge({ sources: next });
            this.reload();
        });
    };

    public followBanList = (alias: string): void => {
        void this.props.client
            .joinRoom(alias)
            .then(() => this.loadBanLists())
            .then(() => this.reload())
            .catch((error) => logger.warn(`Could not join the ban list ${alias}`, error));
    };

    public loadMore = (): void => {
        const { status, loadingMore, hasMore } = this.snapshot.current;
        if (status !== "ready" || loadingMore || !hasMore) return;
        void this.fetchMore();
    };

    public retry = (): void => this.reload();

    public open = (roomId: string): void => {
        const row = this.rows.find(({ room }) => room.room_id === roomId);
        const featured = this.featuredRows.find(({ room }) => room.room_id === roomId);
        const room = row?.room ?? featured?.room;
        if (!room) return;
        const joined = this.props.client.getRoom(roomId)?.getMyMembership() === KnownMembership.Join;
        if (joined) {
            if (room.room_type === RoomType.Space) {
                // A joined server opens on its channels, as it does from the Space bar.
                this.props.spaceStore.setActiveSpace(roomId, true, true);
            } else {
                this.dispatcher.dispatch({ action: Action.ViewRoom, room_id: roomId, metricsTrigger: "RoomDirectory" });
            }
            return;
        }
        // A crawler cannot be joined through, so join through the room's own servers.
        const source = row?.source;
        const via = [source && source !== CRAWLER ? source : undefined, aliasServer(room.canonical_alias)];
        this.props.openPreview({
            room,
            entry: featured ? this.toEntry(featured.room, featured.language) : this.toEntry(room),
            viaServers: [...new Set(via.filter((name): name is string => !!name))],
            fromCrawler: source === CRAWLER,
        });
    };

    /** Starts a new listing for the current section, search, language and sources. */
    private reload(): void {
        window.clearTimeout(this.searchTimer);
        this.started = true;
        this.generation++;
        this.rows = [];
        const { sources, language } = this.snapshot.current;
        // Only the crawler knows languages, so a language search reads only the crawler.
        this.cursors = sources
            .filter((source) => source.enabled && (!language || source.kind === "crawler"))
            .map((source) => ({ source: source.id, done: false }));
        this.snapshot.merge({ entries: [], status: "loading", loadingMore: false, hasMore: false });
        void this.fetch(this.generation, true);
    }

    private async fetchMore(): Promise<void> {
        this.snapshot.merge({ loadingMore: true });
        await this.fetch(this.generation, false);
    }

    /**
     * Fetches the next page from every directory that has more. A category tab keeps paging until it has enough
     * matches, so a narrow topic is not left with an empty grid. One slow or failing directory does not hold up
     * the others.
     */
    private async fetch(generation: number, first: boolean): Promise<void> {
        const startCount = first ? 0 : this.snapshot.current.entries.length;
        let anySucceeded = !first;
        for (let page = 1; ; page++) {
            const active = this.cursors.filter((cursor) => !cursor.done);
            if (!active.length) break;
            const results = await Promise.allSettled(
                active.map(async (cursor) =>
                    withTimeout(this.props.client.publicRooms(await this.requestOptions(cursor)), SOURCE_TIMEOUT_MS),
                ),
            );
            if (generation !== this.generation || this.isDisposed) return;
            const batches: Row[][] = [];
            results.forEach((result, index) => {
                const cursor = active[index];
                if (result.status === "rejected") {
                    logger.warn(`Could not load the public directory of ${cursor.source}`, result.reason);
                    cursor.done = true;
                    return;
                }
                anySucceeded = true;
                cursor.nextBatch = result.value.next_batch || undefined;
                cursor.done = !cursor.nextBatch;
                batches.push(result.value.chunk.map((room) => ({ room, source: cursor.source })));
            });
            this.appendRows(batches);
            // The tab may have changed while this page loaded, so read it again.
            const { category } = this.snapshot.current;
            if (category === "home" || page >= MAX_CATEGORY_PAGES) break;
            if (this.matchingRows().length - startCount >= CATEGORY_TARGET) break;
        }
        if (!anySucceeded && this.cursors.length) {
            this.snapshot.merge({ status: "error", loadingMore: false, hasMore: false });
            return;
        }
        this.publish("ready");
    }

    private async requestOptions(cursor: Cursor): Promise<IRoomDirectoryOptions> {
        const { client } = this.props;
        const { section, query, language } = this.snapshot.current;
        const options: IRoomDirectoryOptions = { limit: PAGE_SIZE };
        if (cursor.source !== client.getDomain()) options.server = cursor.source;
        if (cursor.nextBatch) options.since = cursor.nextBatch;
        this.roomTypeFilterSupported ??= Promise.all([
            client.isVersionSupported("v1.4"),
            client.doesServerSupportUnstableFeature("org.matrix.msc3827.stable"),
        ]).then(
            ([stable, unstable]) => stable || unstable,
            () => false,
        );
        const roomTypes = (await this.roomTypeFilterSupported)
            ? section === "spaces"
                ? [RoomType.Space]
                : [null]
            : undefined;
        // The crawler reads "language:XX" in the search text as a filter.
        const term = [cursor.source === CRAWLER && language ? `language:${language.toUpperCase()}` : "", query.trim()]
            .filter(Boolean)
            .join(" ");
        if (term || roomTypes) options.filter = { generic_search_term: term || undefined, room_types: roomTypes };
        return options;
    }

    /** Whether a directory entry may be shown at all. */
    private isAllowed(room: IPublicRoomsChunkRoom): boolean {
        if (isBlockedCommunity(room) || isBanned(this.banRules, room)) return false;
        return SettingsStore.getValue("SpotlightSearch.showNsfwPublicRooms") || !isAdultCommunity(room);
    }

    /**
     * Adds a page from every directory. While browsing, the page is ordered by size; while searching, the
     * directories take turns so each one's best matches come first.
     */
    private appendRows(batches: Row[][]): void {
        const { section, query } = this.snapshot.current;
        const wantSpaces = section === "spaces";
        const browsing = !query.trim();
        const seen = new Set(this.rows.map(({ room }) => room.room_id));
        const featured = new Set(this.featuredRows.map(({ room }) => room.room_id));
        const ordered = browsing
            ? batches.flat().sort((a, b) => b.room.num_joined_members - a.room.num_joined_members)
            : Array.from({ length: Math.max(0, ...batches.map((batch) => batch.length)) }, (_, index) =>
                  batches.map((batch) => batch[index]).filter((row): row is Row => !!row),
              ).flat();
        for (const row of ordered) {
            const { room } = row;
            // Directories that ignore the type filter still only show the requested kind.
            if ((room.room_type === RoomType.Space) !== wantSpaces) continue;
            if (seen.has(room.room_id) || !this.isAllowed(room)) continue;
            // Featured communities already have their own row while browsing.
            if (browsing && featured.has(room.room_id)) continue;
            if (browsing && row.source === CRAWLER && (!room.name || room.num_joined_members < MIN_CRAWLED_MEMBERS)) {
                continue;
            }
            seen.add(room.room_id);
            this.rows.push(row);
        }
    }

    private matchingRows(): Row[] {
        const { category } = this.snapshot.current;
        return this.rows.filter(({ room }) => matchesCategory(category, this.displayName(room), room.topic));
    }

    private displayName(room: IPublicRoomsChunkRoom): string {
        return room.name || room.canonical_alias || room.aliases?.[0] || room.room_id;
    }

    private toEntry(room: IPublicRoomsChunkRoom, language?: string): DiscoverEntry {
        const { client } = this.props;
        return {
            roomId: room.room_id,
            name: this.displayName(room),
            topic: plainTopic(room.topic),
            avatarUrl: room.avatar_url
                ? (mediaFromMxc(room.avatar_url, client).getThumbnailOfSourceHttp(AVATAR_SIZE, AVATAR_SIZE, "crop") ??
                  undefined)
                : undefined,
            memberCount: room.num_joined_members,
            joined: client.getRoom(room.room_id)?.getMyMembership() === KnownMembership.Join,
            origin: aliasServer(room.canonical_alias),
            language: language || undefined,
        };
    }

    /** Shows the rows matching the current tab, finishing the listing's loading state when `status` is given. */
    private publish(status?: DiscoverViewSnapshot["status"]): void {
        this.snapshot.merge({
            entries: this.matchingRows().map(({ room }) => this.toEntry(room)),
            hasMore: this.cursors.some((cursor) => !cursor.done),
            ...(status ? { status, loadingMore: false } : {}),
        });
    }

    /** Looks up every featured community through the user's homeserver. Ones that cannot be found are left out. */
    private async loadFeatured(): Promise<void> {
        const { client } = this.props;
        const results = await Promise.allSettled(
            featuredCommunities().map(async ({ alias, category, language }) => {
                const summary = await client.getRoomSummary(alias, [aliasServer(alias)!]);
                const joinRule = summary.join_rule ?? JoinRule.Public;
                // A featured room that stopped being open to everyone is no longer featured.
                if (joinRule !== JoinRule.Public && joinRule !== JoinRule.Knock) throw new Error("Not public");
                const room: IPublicRoomsChunkRoom = {
                    room_id: summary.room_id,
                    name: summary.name,
                    topic: summary.topic,
                    avatar_url: summary.avatar_url,
                    canonical_alias: summary.canonical_alias ?? alias,
                    num_joined_members: summary.num_joined_members,
                    room_type: summary.room_type,
                    world_readable: summary.world_readable,
                    guest_can_join: summary.guest_can_join,
                    join_rule: joinRule,
                };
                return { room, category, language };
            }),
        );
        if (this.isDisposed) return;
        this.featuredRows = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
        this.publishFeatured();
        // Featured communities leave the main grid, which may already show some of them.
        const featured = new Set(this.featuredRows.map(({ room }) => room.room_id));
        if (!this.snapshot.current.query.trim())
            this.rows = this.rows.filter(({ room }) => !featured.has(room.room_id));
        if (this.snapshot.current.status === "ready") this.publish();
    }

    /** Shows the featured communities for the current section, tab and language. None while searching. */
    private publishFeatured(): void {
        const { section, category, query, language } = this.snapshot.current;
        const featured = query.trim()
            ? []
            : this.featuredRows
                  .filter(({ room }) => (room.room_type === RoomType.Space) === (section === "spaces"))
                  .filter((row) => category === "home" || row.category === category)
                  .filter((row) => !language || row.language === language)
                  .filter(({ room }) => this.isAllowed(room))
                  .map(({ room, language: roomLanguage }) => this.toEntry(room, roomLanguage));
        this.snapshot.merge({ featured });
    }

    private async loadBanLists(): Promise<void> {
        let lists: BanListState[];
        try {
            ({ lists, rules: this.banRules } = await loadBanLists(this.props.client));
        } catch (error) {
            logger.warn("Could not load the ban lists", error);
            return;
        }
        if (this.isDisposed) return;
        this.snapshot.merge({ banLists: lists.map(({ alias, inUse }) => ({ alias, inUse })) });
        // Rows already shown are checked again against the new rules.
        this.rows = this.rows.filter(({ room }) => !isBanned(this.banRules, room));
        this.publishFeatured();
        if (this.snapshot.current.status === "ready") this.publish();
    }

    /** Joining or leaving from the preview updates the cards' joined badges. */
    private refreshEntries = (): void => {
        this.publishFeatured();
        if (this.snapshot.current.status === "ready") this.publish();
    };
}
