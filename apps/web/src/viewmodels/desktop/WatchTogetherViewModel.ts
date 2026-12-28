import {
    BaseViewModel,
    type WatchTogetherQueueEntry,
    type WatchTogetherViewActions,
    type WatchTogetherViewSnapshot,
} from "@element-hq/web-shared-components";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { CallEvent, type ElementCall } from "../../models/Call";
import { _t } from "../../languageHandler";
import SettingsStore from "../../settings/SettingsStore";
import {
    WatchTogetherSession,
    WatchTogetherSessionEvent,
    WatchQueueFullError,
} from "../../activities/watch-together/WatchTogetherSession";
import { WatchTogetherInCall } from "../../activities/watch-together/WatchTogetherInCall";
import { WatchPlayerSync } from "../../activities/watch-together/WatchPlayerSync";
import { YouTubeEmbedPlayer } from "../../activities/watch-together/YouTubeEmbedPlayer";
import { HtmlMediaPlayer } from "../../activities/watch-together/HtmlMediaPlayer";
import { SitePlayer, UnsupportedSitePlayer } from "../../activities/watch-together/SitePlayer";
import Modal, { ModalManagerEvent } from "../../Modal";
import type { WatchPlayer, WatchPlayerError } from "../../activities/watch-together/WatchPlayer";
import {
    WATCH_MAX_ITEMS,
    WATCH_RATES,
    type WatchItem,
    type WatchState,
} from "../../activities/watch-together/WatchTogetherProtocol";
import {
    fetchMetadata,
    parsePlayableLink,
    parsePlaylistLink,
    PlayableLinkRefusedError,
    sourceUrl,
    thumbnailUrl,
    type PlayableLink,
    type PlayableMetadata,
    type PlaylistLink,
} from "../../activities/watch-together/WatchTogetherSources";
import { PlaylistResolveError, resolveYouTubePlaylist } from "../../activities/watch-together/YouTubePlaylistResolver";

interface Props {
    client: MatrixClient;
    call: ElementCall;
    /** Builds a player; replaced in tests. */
    createPlayer?: (source: WatchItem["source"]) => WatchPlayer;
    /** Lists the video IDs of a YouTube playlist; replaced in tests. */
    resolvePlaylist?: (list: string, signal: AbortSignal) => Promise<string[]>;
}

const VOLUME_KEY = "aether_watch_together_volume";
const DEFAULT_VOLUME = 70;
/** A title lookup slower than this is skipped; the player shows the title once it loads. */
const METADATA_TIMEOUT_MS = 3000;
/** A first state this close to the start of its item was just started, not joined in the middle. */
const JUST_STARTED_SECONDS = 3;
/** How many playlist videos are checked with YouTube at once. */
const PLAYLIST_CHECK_CONCURRENCY = 6;
/** When a playlist's titles do not all fit in one message, they are shortened to this before leaving videos out. */
const PLAYLIST_SHORT_TITLE = 60;

function readVolume(): number {
    try {
        const stored = Number(localStorage.getItem(VOLUME_KEY));
        return localStorage.getItem(VOLUME_KEY) !== null && Number.isFinite(stored)
            ? Math.max(0, Math.min(100, stored))
            : DEFAULT_VOLUME;
    } catch {
        return DEFAULT_VOLUME;
    }
}

function playerErrorText(error: WatchPlayerError): string {
    switch (error) {
        case "not_embeddable":
            return _t("desktop|watch_together|error_not_embeddable");
        case "not_found":
            return _t("desktop|watch_together|error_not_found");
        case "needs_desktop":
            return _t("desktop|watch_together|error_needs_desktop");
        default:
            return _t("desktop|watch_together|error_unplayable");
    }
}

/**
 * Watch Together for one call: a shared YouTube or media player that everyone in the call controls. Playback runs on
 * each device at that device's own quality; only the player state travels through the call.
 */
export class WatchTogetherViewModel
    extends BaseViewModel<WatchTogetherViewSnapshot, Props>
    implements WatchTogetherViewActions
{
    private static readonly shared = new WeakMap<ElementCall, { vm: WatchTogetherViewModel; owners: number }>();

    /** One player per call, shared by every view of it, so moving between views never restarts playback. */
    public static acquire(props: Props): { vm: WatchTogetherViewModel; release: () => void } {
        let entry = this.shared.get(props.call);
        if (!entry) {
            entry = { vm: new WatchTogetherViewModel(props), owners: 0 };
            this.shared.set(props.call, entry);
            WatchTogetherInCall.instance.addPlayer(props.call, entry.vm);
        }
        entry.owners++;
        let released = false;
        return {
            vm: entry.vm,
            release: () => {
                if (released) return;
                released = true;
                if (--entry.owners === 0) {
                    entry.vm.dispose();
                    this.shared.delete(props.call);
                    WatchTogetherInCall.instance.removePlayer(props.call);
                }
            },
        };
    }

    private readonly session: WatchTogetherSession;
    private readonly sync: WatchPlayerSync;
    private host: HTMLElement | null = null;
    private noticeId = 0;
    private addAbort?: AbortController;

    public constructor(props: Props) {
        super(props, {
            connected: false,
            canOpenSites: !!window.electron?.siteView,
            active: false,
            title: "",
            playing: false,
            ended: false,
            startingIn: null,
            buffering: false,
            hasVideo: true,
            embedHandlesClicks: true,
            position: 0,
            duration: null,
            rate: 1,
            rates: WATCH_RATES,
            hasPrevious: false,
            hasNext: false,
            queue: [],
            volume: readVolume(),
            deafened: !!SettingsStore.getValue("desktopDeafened"),
            draft: "",
            adding: false,
        });
        this.session = new WatchTogetherSession(props.client.getSafeUserId());
        const createPlayer =
            props.createPlayer ??
            ((source: WatchItem["source"]): WatchPlayer => {
                if (source === "youtube") return new YouTubeEmbedPlayer();
                if (source === "media") return new HtmlMediaPlayer();
                const api = window.electron?.siteView;
                return api ? new SitePlayer(api) : new UnsupportedSitePlayer();
            });
        this.sync = new WatchPlayerSync(this.session, {
            createPlayer,
            onPlayerChanged: this.onPlayerChanged,
            onTick: this.refresh,
        });
        this.applyVolume();
        this.disposables.track(() => {
            this.addAbort?.abort();
            this.sync.dispose();
            this.session.dispose();
        });
        this.session.on(WatchTogetherSessionEvent.Changed, this.onSessionChanged);
        this.disposables.track(() => this.session.off(WatchTogetherSessionEvent.Changed, this.onSessionChanged));
        this.disposables.trackListener(props.call, CallEvent.SoundboardTransport, this.bindTransport);
        const deafenRef = SettingsStore.watchSetting("desktopDeafened", null, () => {
            this.snapshot.merge({ deafened: !!SettingsStore.getValue("desktopDeafened") });
            this.applyVolume();
        });
        this.disposables.track(() => SettingsStore.unwatchSetting(deafenRef));
        // A website draws above the whole app, so it steps aside while a dialog is open.
        this.disposables.trackListener(Modal, ModalManagerEvent.Opened, this.applyObscured);
        this.disposables.trackListener(Modal, ModalManagerEvent.Closed, this.applyObscured);
        this.bindTransport();
    }

    public setDraft = (draft: string): void => {
        const parsed = parsePlaylistLink(draft);
        // A mix is not added as a list: a video in one is just that video, and a bare mix link is refused.
        const shown = parsed && !parsed.mix ? parsed : undefined;
        this.snapshot.merge({
            draft,
            addError: undefined,
            addStatus: undefined,
            draftPlaylist: shown && {
                fromVideo: !!shown.video,
                whole: !shown.video || (this.snapshot.current.draftPlaylist?.whole ?? true),
            },
        });
    };

    public setWholePlaylist = (whole: boolean): void => {
        const current = this.snapshot.current.draftPlaylist;
        if (current?.fromVideo) this.snapshot.merge({ draftPlaylist: { ...current, whole } });
    };

    public submitDraft = async (mode: "play" | "queue"): Promise<void> => {
        const { draft, draftPlaylist } = this.snapshot.current;
        // The field stays editable while a link is looked up; something typed meanwhile is kept.
        const clearDraft = (added: boolean): void => {
            if (added && this.snapshot.current.draft === draft) {
                this.snapshot.merge({ draft: "", draftPlaylist: undefined });
            }
        };
        const playlist = parsePlaylistLink(draft);
        if (playlist && (!playlist.video || (!playlist.mix && draftPlaylist?.whole !== false))) {
            clearDraft(await this.addPlaylist(playlist, mode));
            return;
        }
        const link = parsePlayableLink(draft, { sites: this.canOpenSites });
        if (!link) {
            this.snapshot.merge({ addError: _t("desktop|watch_together|error_not_a_link") });
            return;
        }
        clearDraft(await this.add(link, mode));
    };

    public addLink = (text: string): "added" | "review" | false => {
        if (!this.session.connected) return false;
        // A whole playlist changes everyone's queue, so it goes to the panel's field to be confirmed there. A video
        // inside a playlist is that one video, as a paste always was; the panel offers its playlist.
        const playlist = parsePlaylistLink(text);
        if (playlist && !playlist.video) {
            this.setDraft(text.trim());
            return "review";
        }
        const link = parsePlayableLink(text, { sites: this.canOpenSites });
        if (!link) return false;
        void this.add(link, this.session.active ? "queue" : "play");
        return "added";
    };

    /**
     * Plays a link for everyone, or adds it after what is playing.
     * @returns whether it could be added.
     */
    public async showLink(text: string): Promise<boolean> {
        const link = parsePlayableLink(text, { sites: this.canOpenSites });
        return !!link && this.add(link, this.session.active ? "queue" : "play");
    }

    public cancelAdd = (): void => {
        if (this.snapshot.current.addingPlaylist) this.cancelPendingAdd();
    };

    /**
     * Abandons a link or playlist still being looked up. Nothing reaches the call: the lookup's result is dropped
     * when it arrives.
     */
    private cancelPendingAdd(addError?: string): void {
        if (!this.snapshot.current.adding) return;
        this.addAbort?.abort();
        this.addAbort = undefined;
        this.snapshot.merge({ adding: false, addingPlaylist: false, addStatus: undefined, addError });
    }

    public togglePlaying = (): void => {
        const state = this.session.state;
        if (!state) return;
        this.session.setPlaying(state.ended || !state.playing);
    };

    public seek = (seconds: number): void => {
        const duration = this.sync.currentPlayer?.status().duration;
        this.session.seek(duration ? Math.min(seconds, Math.max(0, duration - 0.5)) : seconds);
    };

    public setRate = (rate: number): void => this.session.setRate(rate);
    public next = (): void => this.session.next();
    public previous = (): void => this.session.previous();
    public stop = (): void => this.session.stop();

    public playItem = (id: string): void => {
        const index = this.session.state?.items.findIndex((item) => item.id === id) ?? -1;
        if (index >= 0) this.session.jump(index);
    };

    public removeItem = (id: string): void => this.session.remove(id);

    public setVolume = (volume: number): void => {
        const clamped = Math.max(0, Math.min(100, Math.round(volume)));
        this.snapshot.merge({ volume: clamped });
        try {
            localStorage.setItem(VOLUME_KEY, String(clamped));
        } catch {
            // The volume still applies for this session.
        }
        this.applyVolume();
    };

    public attachPlayer = (host: HTMLElement | null): void => {
        this.host = host;
        this.placePlayer(this.sync.currentPlayer);
    };

    /** Whether this app can open websites inside itself; only the desktop app has an embedded browser. */
    private get canOpenSites(): boolean {
        return !!window.electron?.siteView;
    }

    private get sitePlayer(): SitePlayer | null {
        const player = this.sync.currentPlayer;
        return player instanceof SitePlayer ? player : null;
    }

    public siteGoBack = (): void => this.sitePlayer?.goBack();

    /** Goes back to the page shared with the call after browsing away from it. */
    public siteOpenShared = (): void => this.sitePlayer?.reopen();

    /** Sends everyone to the page this person is on, for when the video is a few clicks away from the shared link. */
    public siteShareThisPage = (): void => {
        const page = this.sitePlayer?.page();
        const item = this.session.current;
        if (!page || !item || page.onSharedPage) return;
        this.session.retarget(item.id, page.url, page.title || undefined);
    };

    /** The app's own menus are about to cover the player. */
    public setObscured = (obscured: boolean): void => {
        this.obscuredByView = obscured;
        this.applyObscured();
    };

    private obscuredByView = false;

    private readonly applyObscured = (): void => {
        this.sitePlayer?.setObscured(this.obscuredByView || Modal.hasDialogs() || this.snapshot.current.ended);
    };

    public openSource = (): void => {
        const item = this.session.current;
        if (item) window.open(sourceUrl(item), "_blank", "noopener,noreferrer");
    };

    private readonly bindTransport = (): void => {
        this.session.setTransport(this.props.call.soundboardTransport ?? null);
        // What was being added can no longer be shared with anyone.
        if (!this.session.connected) this.cancelPendingAdd();
        this.refresh();
    };

    private applyVolume(): void {
        const { volume, deafened } = this.snapshot.current;
        this.sync.setVolume(deafened ? 0 : volume / 100);
    }

    private readonly onPlayerChanged = (player: WatchPlayer | null): void => {
        this.placePlayer(player);
        this.applyObscured();
    };

    private placePlayer(player: WatchPlayer | null): void {
        if (!this.host) return;
        if (!player) {
            this.host.replaceChildren();
            return;
        }
        if (player.element.parentElement === this.host) return;
        this.sync.notePlayerMoved();
        this.host.replaceChildren(player.element);
    }

    private async add(link: PlayableLink, mode: "play" | "queue"): Promise<boolean> {
        if (!this.session.connected) {
            this.snapshot.merge({ addError: _t("desktop|watch_together|error_not_connected") });
            return false;
        }
        this.addAbort?.abort();
        const abort = new AbortController();
        this.addAbort = abort;
        this.snapshot.merge({ adding: true, addingPlaylist: false, addError: undefined, addStatus: undefined });
        let metadata: PlayableMetadata = {};
        try {
            metadata = await fetchMetadata(
                link,
                fetch,
                AbortSignal.any([abort.signal, AbortSignal.timeout(METADATA_TIMEOUT_MS)]),
            );
        } catch (error) {
            if (abort.signal.aborted || this.isDisposed) return false;
            if (error instanceof PlayableLinkRefusedError) {
                this.snapshot.merge({
                    adding: false,
                    addError:
                        error.reason === "not_embeddable"
                            ? _t("desktop|watch_together|error_not_embeddable")
                            : _t("desktop|watch_together|error_not_found"),
                });
                return false;
            }
            // A slow lookup is not worth waiting for; the player reports the title once it loads.
        }
        if (abort.signal.aborted || this.isDisposed) return false;
        const item: WatchItem = {
            id: this.newItemId(),
            ...link,
            ...metadata,
            addedBy: this.props.client.getSafeUserId(),
        };
        try {
            if (mode === "play") this.session.playNow([item]);
            else this.session.enqueue([item]);
        } catch (error) {
            const full = error instanceof WatchQueueFullError;
            if (!full) logger.warn("Watch Together: could not add", error);
            this.snapshot.merge({
                adding: false,
                addError: full ? _t("desktop|watch_together|error_queue_full") : _t("desktop|watch_together|error_add"),
            });
            return false;
        }
        this.snapshot.merge({ adding: false });
        return true;
    }

    /**
     * Adds a YouTube playlist, from the video the link opens at when it has one, as a single change to the queue so
     * everyone gets it in one message. Videos YouTube refuses to embed or no longer has are left out, and the list
     * stops where the queue is full.
     */
    private async addPlaylist(link: PlaylistLink, mode: "play" | "queue"): Promise<boolean> {
        if (!this.session.connected) {
            this.snapshot.merge({ addError: _t("desktop|watch_together|error_not_connected") });
            return false;
        }
        if (link.mix) {
            this.snapshot.merge({ addError: _t("desktop|watch_together|error_playlist_mix"), addStatus: undefined });
            return false;
        }
        this.addAbort?.abort();
        const abort = new AbortController();
        this.addAbort = abort;
        const stale = (): boolean => abort.signal.aborted || this.isDisposed;
        this.snapshot.merge({
            adding: true,
            addingPlaylist: true,
            addError: undefined,
            addStatus: _t("desktop|watch_together|playlist_finding"),
        });
        const fail = (addError: string): false => {
            this.snapshot.merge({ adding: false, addingPlaylist: false, addError, addStatus: undefined });
            return false;
        };

        let ids: string[];
        try {
            ids = await (this.props.resolvePlaylist ?? ((list, signal) => resolveYouTubePlaylist(list, { signal })))(
                link.list,
                abort.signal,
            );
        } catch (error) {
            if (stale()) return false;
            if (!(error instanceof PlaylistResolveError)) logger.warn("Watch Together: could not open playlist", error);
            return fail(
                error instanceof PlaylistResolveError && error.reason === "timeout"
                    ? _t("desktop|watch_together|error_playlist_timeout")
                    : _t("desktop|watch_together|error_playlist_not_found"),
            );
        }
        if (stale()) return false;
        // Like opening the link on YouTube: the playlist plays from that video on. The embed lists only the start of
        // a long playlist, so a video past that is added on its own rather than followed by the playlist's start.
        let videoOnly = false;
        if (link.video) {
            const at = this.playlistStart(ids, link.video.ref, link.index);
            videoOnly = at < 0;
            ids = videoOnly ? [link.video.ref] : ids.slice(at);
        }

        const state = this.session.state;
        const room = WATCH_MAX_ITEMS - (this.session.active && state ? state.items.length : 0);
        if (room <= 0) return fail(_t("desktop|watch_together|error_queue_full"));

        // Check videos in order, a few at a time, until the queue's room is filled with playable ones.
        const accepted: WatchItem[] = [];
        let skipped = 0;
        let checked = 0;
        const total = Math.min(ids.length, room);
        while (accepted.length < room && checked < ids.length) {
            const batch = ids.slice(checked, checked + Math.min(room - accepted.length, PLAYLIST_CHECK_CONCURRENCY));
            const results = await Promise.all(
                batch.map(async (ref, i): Promise<WatchItem | null> => {
                    const video: PlayableLink =
                        checked + i === 0 && link.video ? link.video : { source: "youtube", ref };
                    let metadata: PlayableMetadata = {};
                    try {
                        metadata = await fetchMetadata(
                            video,
                            fetch,
                            AbortSignal.any([abort.signal, AbortSignal.timeout(METADATA_TIMEOUT_MS)]),
                        );
                    } catch (error) {
                        if (error instanceof PlayableLinkRefusedError) return null;
                        // A slow lookup is not worth waiting for; the player reports the title once it loads.
                    }
                    return { id: this.newItemId(), ...video, ...metadata, addedBy: this.props.client.getSafeUserId() };
                }),
            );
            if (stale()) return false;
            checked += batch.length;
            for (const item of results) {
                if (item) accepted.push(item);
                else skipped++;
            }
            this.snapshot.merge({
                addStatus: _t("desktop|watch_together|playlist_checking", {
                    done: Math.min(accepted.length + skipped, total),
                    total,
                }),
            });
        }
        if (!accepted.length) return fail(_t("desktop|watch_together|error_playlist_unplayable"));

        // The whole queue travels in one message. When the titles make it too long, leaving out channel names,
        // then shortening titles, makes room for more videos; the first version that fits them all is used.
        const withoutChannels = accepted.map(({ channel, ...item }) => item);
        const shortTitles = withoutChannels.map((item) =>
            item.title ? { ...item, title: item.title.slice(0, PLAYLIST_SHORT_TITLE) } : item,
        );
        let items = accepted;
        let fits = 0;
        for (const candidate of [accepted, withoutChannels, shortTitles]) {
            const candidateFits = this.session.capacityFor(candidate);
            if (candidateFits > fits) {
                items = candidate;
                fits = candidateFits;
            }
            if (fits === accepted.length) break;
        }
        if (!fits) return fail(_t("desktop|watch_together|error_queue_full"));
        try {
            if (mode === "play") this.session.playNow(items.slice(0, fits));
            else this.session.enqueue(items.slice(0, fits));
        } catch (error) {
            const full = error instanceof WatchQueueFullError;
            if (!full) logger.warn("Watch Together: could not add playlist", error);
            return fail(full ? _t("desktop|watch_together|error_queue_full") : _t("desktop|watch_together|error_add"));
        }

        if (videoOnly) {
            this.snapshot.merge({
                adding: false,
                addingPlaylist: false,
                addStatus: _t("desktop|watch_together|playlist_video_only"),
            });
            return true;
        }
        const lines = [_t("desktop|watch_together|playlist_added", { count: fits })];
        if (skipped) lines.push(_t("desktop|watch_together|playlist_skipped", { count: skipped }));
        if (fits < accepted.length || checked < ids.length)
            lines.push(_t("desktop|watch_together|playlist_capped", { count: ids.length - fits - skipped }));
        this.snapshot.merge({ adding: false, addingPlaylist: false, addStatus: lines.join(" ") });
        return true;
    }

    /**
     * Where in the listed videos a link into the playlist starts: at its `index=` when that is the linked video,
     * since a video can be in a playlist more than once, otherwise at the video's first appearance. -1 when the
     * listed videos do not include the one the link means.
     */
    private playlistStart(ids: readonly string[], ref: string, index?: number): number {
        if (index !== undefined) {
            if (ids[index - 1] === ref) return index - 1;
            // Past the end of what the embed lists: any earlier appearance of the video is a different one.
            if (index > ids.length) return -1;
        }
        return ids.indexOf(ref);
    }

    private newItemId(): string {
        return crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    }

    private displayName(userId: string): string {
        return this.props.client.getRoom(this.props.call.roomId)?.getMember(userId)?.rawDisplayName || userId;
    }

    private itemTitle(item: WatchItem, playerTitle?: string): string {
        // A website's own title for the page beats the bare site name shared with it.
        if (item.source === "site" && playerTitle) return playerTitle;
        if (item.title) return item.title;
        if (playerTitle) return playerTitle;
        if (item.source === "youtube") return _t("desktop|watch_together|youtube_video");
        return new URL(item.ref).hostname;
    }

    /** Tells people what someone else just did, so a sudden pause or skip is never a mystery. */
    private readonly onSessionChanged = (
        state: WatchState | null,
        previous: WatchState | null,
        local: boolean,
    ): void => {
        // Someone ended the activity, or this person left it, while a link was still being looked up. Adding it
        // now would start the activity again for everyone, so it is dropped.
        if (previous?.items.length && !state?.items.length) {
            this.cancelPendingAdd(_t("desktop|watch_together|error_add_stopped"));
        }
        this.refresh();
        if (local || !state) return;
        const name = this.displayName(state.author);
        const item = state.items[state.index];
        const title = item ? this.itemTitle(item) : "";
        let text: string | undefined;
        if (!previous) {
            // The first state this device hears of is either someone starting something just now, or the call
            // catching up a device that joined late, which lands somewhere in the middle and needs no notice.
            if (item && this.session.position() < JUST_STARTED_SECONDS)
                text = _t("desktop|watch_together|notice_started", { name, title });
        } else if (!state.items.length) {
            if (previous.items.length) text = _t("desktop|watch_together|notice_stopped", { name });
        } else if (!previous.items.length || state.session !== previous.session) {
            text = _t("desktop|watch_together|notice_started", { name, title });
        } else if (state.items[state.index]?.id !== previous.items[previous.index]?.id) {
            const finished = previous.items.length === state.items.length && state.index === previous.index + 1;
            const duration = this.sync.currentPlayer?.status().duration;
            const atEnd = finished && duration !== null && duration !== undefined && this.lastPosition >= duration - 3;
            text = atEnd
                ? _t("desktop|watch_together|notice_now_playing", { title })
                : _t("desktop|watch_together|notice_skipped", { name, title });
        } else if (state.items.length > previous.items.length + 1) {
            text = _t("desktop|watch_together|notice_queued_many", {
                name,
                count: state.items.length - previous.items.length,
            });
        } else if (state.items.length > previous.items.length) {
            const added = state.items[state.items.length - 1];
            text = _t("desktop|watch_together|notice_queued", { name, title: this.itemTitle(added) });
        } else if (state.ended && !previous.ended) {
            text = undefined;
        } else if (state.playing !== previous.playing) {
            text = state.playing
                ? _t("desktop|watch_together|notice_resumed", { name })
                : _t("desktop|watch_together|notice_paused", { name });
        } else if (state.rate !== previous.rate) {
            text = _t("desktop|watch_together|notice_rate", { name, rate: `${state.rate}×` });
        } else if (Math.abs(state.position - this.lastPosition) > 2) {
            text = _t("desktop|watch_together|notice_seeked", { name });
        }
        if (text) this.snapshot.merge({ notice: { id: ++this.noticeId, text } });
    };

    /** The position shown last, to tell a seek from ordinary playback when someone else's change arrives. */
    private lastPosition = 0;

    private readonly refresh = (): void => {
        if (this.isDisposed) return;
        const session = this.session;
        const state = session.state;
        const item = session.current;
        if (!state || !item) {
            this.lastPosition = 0;
            this.snapshot.merge({
                connected: session.connected,
                active: false,
                title: "",
                subtitle: undefined,
                addedBy: undefined,
                thumbnailUrl: undefined,
                sourceName: undefined,
                playing: false,
                ended: false,
                startingIn: null,
                buffering: false,
                playerError: undefined,
                position: 0,
                duration: null,
                queue: [],
                hasNext: false,
                hasPrevious: false,
                site: undefined,
            });
            return;
        }
        const status = this.sync.currentPlayer?.itemId === item.id ? this.sync.currentPlayer.status() : undefined;
        const page = this.sitePlayer?.page() ?? null;
        const expected = session.position();
        const position =
            Math.round((status?.ready && status.time !== null ? status.time : Math.max(0, expected)) * 10) / 10;
        this.lastPosition = position;
        const queue: WatchTogetherQueueEntry[] = state.items.map((entry, index) => ({
            id: entry.id,
            title: this.itemTitle(entry, index === state.index ? status?.title : undefined),
            subtitle: entry.channel,
            thumbnailUrl: thumbnailUrl(entry),
            addedBy: this.displayName(entry.addedBy),
            current: index === state.index,
        }));
        this.snapshot.merge({
            connected: session.connected,
            active: true,
            title: queue[state.index].title,
            subtitle: item.channel,
            addedBy: this.displayName(item.addedBy),
            thumbnailUrl: thumbnailUrl(item),
            sourceName: item.source === "youtube" ? "YouTube" : new URL(item.ref).hostname.replace(/^www\./, ""),
            playing: state.playing && !state.ended,
            ended: state.ended,
            startingIn: state.playing && expected < 0 ? Math.ceil(-expected) : null,
            buffering: !!status?.buffering,
            hasVideo: status?.hasVideo ?? true,
            embedHandlesClicks: item.source !== "media",
            site:
                item.source === "site" && page
                    ? {
                          title: page.title,
                          loading: page.loading,
                          canGoBack: page.canGoBack,
                          videoFound: page.videoFound,
                          onSharedPage: page.onSharedPage,
                      }
                    : undefined,
            playerError: status?.error ? playerErrorText(status.error) : undefined,
            position,
            duration: status?.duration ?? null,
            rate: state.rate,
            queue,
            hasNext: state.index + 1 < state.items.length,
            hasPrevious: state.index > 0,
        });
        this.applyObscured();
    };
}
