import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import {
    BaseViewModel,
    type LinkPreviewItem,
    type LinkPreviewsViewActions,
    type LinkPreviewsViewSnapshot,
} from "@element-hq/web-shared-components";

import {
    homeserverPreviews,
    type LinkPreviewSource,
    modulePreviews,
} from "../../../../../link-previews/linkPreviewSources";
import { hasDrawnPlay, isPost, linkDomain, type LinkPreview } from "../../../../../link-previews/LinkPreview";
import { type BundledLinkPreview, readLinkPreviewBundle } from "../../../../../link-previews/linkPreviewBundle";
import { showPictures } from "../../../../../link-previews/LinkPictures";
import { LinkPreviewCache } from "../../../../../link-previews/LinkPreviewCache";
import { SettingLevel } from "../../../../../settings/SettingLevel";
import SettingsStore from "../../../../../settings/SettingsStore";
import UIStore from "../../../../../stores/UIStore";
import { type UrlPreviewApi } from "../../../../../modules/UrlPreviewApi";
import { parsePlayableLink } from "../../../../../activities/watch-together/WatchTogetherSources";
import { WatchTogetherInCall } from "../../../../../activities/watch-together/WatchTogetherInCall";
import { watchableLink } from "../../../../../activities/watch-together/watchableLinks";

const logger = rootLogger.getChild("LinkPreviewsViewModel");

/** How many links are shown before asking for the rest. */
const FIRST_LINKS = 2;
/** Nobody previews more than this in earnest, and each one can be a request. */
const MAX_LINKS = 30;
/** The previews are below the text, so text this far above the window can still have them inside it. */
const CARD_HEIGHT = 600;
/** How long a button says that it worked, or that it did not. */
const WATCH_RESULT_MS = 3000;

/**
 * What to do about a link that came without its preview:
 * - `homeserver`: ask the homeserver, which gets to know the link
 * - `device`: fetch it from here, so that the site gets to know the address of this device
 * - `ask`: nothing until the person asks for it
 * - `never`: nothing
 */
export type MissingPreviewPolicy = "homeserver" | "device" | "ask" | "never";

export interface LinkPreviewsViewModelProps {
    client: MatrixClient;
    mxEvent: MatrixEvent;
    /** Whether previews are shown at all. */
    visible: boolean;
    /** Whether pictures from this sender are shown. */
    mediaVisible: boolean;
    /** Whether the link is something that the homeserver does not know yet. */
    encrypted: boolean;
    missing: MissingPreviewPolicy;
    /** Fetches previews from here, on platforms that can. */
    device?: LinkPreviewSource;
    modulePreviews: UrlPreviewApi;
}

/** YouTube's player for a video, from the address that sets no cookies until it plays. */
function playerAddress(url: string): string | undefined {
    const link = parsePlayableLink(url);
    if (link?.source !== "youtube") return undefined;
    const params = new URLSearchParams({ autoplay: "1", playsinline: "1", rel: "0" });
    if (link.start) params.set("start", String(link.start));
    return `https://www.youtube-nocookie.com/embed/${link.ref}?${params}`;
}

interface Slot {
    state: "ready" | "loading" | "ask" | "unavailable" | "none";
    preview?: LinkPreview;
    compact?: boolean;
    abort?: AbortController;
}

/**
 * The previews of the links in one message.
 *
 * What is known already is there the first time the message is drawn. A link that still has to be looked up keeps the
 * same row from start to end while it can be seen, so that nothing in the chat moves because of it.
 */
export class LinkPreviewsViewModel
    extends BaseViewModel<LinkPreviewsViewSnapshot, LinkPreviewsViewModelProps>
    implements LinkPreviewsViewActions
{
    private element: Element | null = null;
    /** The links in the text, for messages that do not say which ones have previews. */
    private links: string[] = [];
    private readonly slots = new Map<string, Slot>();
    /** The links whose videos were started here. */
    private readonly playing = new Set<string>();
    /** What became of the links that were shown in the call. */
    private readonly watching = new Map<string, "adding" | "added" | "failed">();
    private stopWatchingCalls?: () => void;
    private expanded = false;
    private offerAlways = false;

    public constructor(props: LinkPreviewsViewModelProps) {
        super(props, { items: [], hiddenCount: 0, expanded: false });
        this.update();
        this.disposables.track(() => {
            this.abortAll();
            this.stopWatchingCalls?.();
        });
    }

    /**
     * Reads the links of the message that was just drawn. Called before it is painted, so that both show together.
     */
    public setContent(element: Element | null, links: string[]): void {
        this.element = element;
        this.links = links;
        this.update();
    }

    /** Takes what changed around the message. */
    public setProps(props: Partial<LinkPreviewsViewModelProps>): void {
        const before = this.props;
        this.props = { ...before, ...props };
        if (
            before.mxEvent !== this.props.mxEvent ||
            before.missing !== this.props.missing ||
            before.encrypted !== this.props.encrypted
        ) {
            // Only what is about to change is started over: a preview that is shown stays.
            for (const [url, slot] of this.slots) {
                if (slot.state === "ready") continue;
                slot.abort?.abort();
                this.slots.delete(url);
            }
        }
        this.update();
    }

    public show = (url: string): void => {
        const source = this.props.device ?? homeserverPreviews(this.props.client, this.props.mxEvent.getTs());
        this.load(url, source, { asked: true });
        // The question comes up once in each conversation, right when someone shows that they want previews there.
        this.offerAlways =
            !!this.props.device &&
            !SettingsStore.getValue("linkPreviewsAlwaysAnswered", this.props.mxEvent.getRoomId());
        this.update();
    };

    public cancel = (url: string): void => {
        const slot = this.slots.get(url);
        if (slot?.state !== "loading") return;
        slot.abort?.abort();
        this.slots.set(url, { state: this.props.missing === "ask" ? "ask" : "unavailable" });
        this.update();
    };

    public toggleAll = (): void => {
        this.expanded = !this.expanded;
        this.update();
    };

    public play = (url: string): void => {
        this.playing.add(url);
        this.update();
    };

    public watchTogether = async (url: string): Promise<void> => {
        const link = WatchTogetherInCall.instance.linkFor(url);
        if (!link || this.watching.has(url)) return;
        this.watching.set(url, "adding");
        this.update();
        const added = await WatchTogetherInCall.instance.show(link).catch((e) => {
            logger.warn("Could not show a link in the call", e);
            return false;
        });
        this.watching.set(url, added ? "added" : "failed");
        this.update();
        setTimeout(() => {
            this.watching.delete(url);
            this.update();
        }, WATCH_RESULT_MS);
    };

    public answerAlways = (always: boolean): void => {
        const roomId = this.props.mxEvent.getRoomId() ?? null;
        void SettingsStore.setValue("linkPreviewsAlwaysAnswered", roomId, SettingLevel.ROOM_DEVICE, true);
        if (always) void SettingsStore.setValue("encryptedLinkPreviews", roomId, SettingLevel.ROOM_DEVICE, "device");
        this.offerAlways = false;
        this.snapshot.merge({ offerAlways: false });
    };

    /** Fills the snapshot with what is known now, and starts looking for the rest. */
    private update(): void {
        if (this.isDisposed) return;
        const { visible, mxEvent } = this.props;
        const bundle = readLinkPreviewBundle(mxEvent.getContent());
        const links: BundledLinkPreview[] = visible ? (bundle ?? this.links.map((url) => ({ url }))) : [];

        const items: LinkPreviewItem[] = [];
        let hiddenCount = 0;
        for (const { url, preview } of links.slice(0, MAX_LINKS)) {
            if (!this.expanded && items.length === FIRST_LINKS) {
                hiddenCount++;
                continue;
            }
            const slot = this.slot(url, this.withoutTelling(preview));
            if (slot.state !== "none") items.push(this.item(url, slot));
        }
        this.snapshot.merge({
            items,
            hiddenCount,
            expanded: this.expanded && items.length > FIRST_LINKS,
            offerAlways: this.offerAlways && items.some(({ state }) => state === "ready"),
        });
        // Calls only matter to the few messages with something to watch.
        if (!this.stopWatchingCalls && items.some(({ url }) => watchableLink(url, true))) {
            this.stopWatchingCalls = WatchTogetherInCall.instance.subscribe(() => this.update());
        }
    }

    /**
     * Takes the picture out of a preview when getting it would tell the homeserver about a link that it does not know.
     * The ones that are encrypted say nothing about the link.
     */
    private withoutTelling(preview: LinkPreview | undefined): LinkPreview | undefined {
        if (!preview?.image?.mxc || !this.props.encrypted || this.props.missing === "homeserver") return preview;
        const { image: _image, ...rest } = preview;
        return rest.title || rest.description ? rest : undefined;
    }

    private slot(url: string, bundled?: LinkPreview): Slot {
        const known = this.slots.get(url);
        // An edit can bring a preview that was not there, or another one.
        if (known && !(bundled && known.preview !== bundled && known.state !== "loading")) return known;

        if (this.props.modulePreviews.handles(url)) {
            const answer = LinkPreviewCache.instance.fromModules.get(this.moduleKey(url));
            if (answer) this.slots.set(url, { state: "ready", preview: answer });
            else if (answer === null) this.slots.set(url, { state: "none" });
            else this.load(url, this.modulePreviews);
        } else if (bundled) {
            this.slots.set(url, { state: "ready", preview: bundled });
        } else {
            this.findMissing(url);
        }
        return this.slots.get(url)!;
    }

    private findMissing(url: string): void {
        const { client, mxEvent, missing, device } = this.props;
        const cached = LinkPreviewCache.instance.get(url);
        // Showing a picture means asking the homeserver for it, which would tell it about the link.
        const telling = !!cached?.preview?.image?.mxc || !!cached?.preview?.icon?.startsWith("mxc://");
        if (cached && missing !== "never" && (missing === "homeserver" || !telling)) {
            this.slots.set(url, cached.preview ? { state: "ready", preview: cached.preview } : { state: "none" });
            if (cached.stale && missing === "homeserver") void this.refresh(url);
            return;
        }
        if (mxEvent.status !== null) {
            // It is being sent and its preview is still being made here.
            this.slots.set(url, { state: missing === "never" ? "none" : "loading" });
            return;
        }
        switch (missing) {
            case "homeserver":
                this.load(url, homeserverPreviews(client, mxEvent.getTs()));
                break;
            case "device":
                if (device) this.load(url, device);
                else this.slots.set(url, { state: "ask" });
                break;
            case "ask":
                this.slots.set(url, { state: "ask" });
                break;
            case "never":
                this.slots.set(url, { state: "none" });
                break;
        }
    }

    private readonly modulePreviews: LinkPreviewSource = (url) =>
        modulePreviews(this.props.modulePreviews, this.props.mxEvent)(url);

    private moduleKey(url: string): string {
        return `${this.props.mxEvent.getId()} ${url}`;
    }

    /**
     * Looks a preview up.
     * @param asked - Whether someone pressed a button for it, who then expects the message to change.
     */
    private load(url: string, source: LinkPreviewSource, { asked = false } = {}): void {
        const slot: Slot = { state: "loading", abort: new AbortController() };
        this.slots.set(url, slot);
        const finish = (next: Slot): void => {
            if (this.isDisposed || this.slots.get(url) !== slot) return;
            this.slots.set(url, next);
            this.update();
        };
        source(url, slot.abort!.signal).then(
            (preview) => {
                if (slot.abort!.signal.aborted) return;
                if (source === this.modulePreviews) {
                    LinkPreviewCache.instance.fromModules.set(this.moduleKey(url), preview);
                } else {
                    LinkPreviewCache.instance.set(url, preview, !this.props.encrypted);
                }
                const inView = !asked && this.isInView();
                if (preview) finish({ state: "ready", preview, compact: inView });
                else finish({ state: asked || inView ? "unavailable" : "none" });
            },
            (error) => {
                if (slot.abort!.signal.aborted) return;
                logger.warn("Could not get a link preview", error);
                finish({ state: asked || this.isInView() ? "unavailable" : "none" });
            },
        );
    }

    /** Asks again for a preview that is shown already, for the next time. */
    private async refresh(url: string): Promise<void> {
        try {
            const preview = await homeserverPreviews(this.props.client, this.props.mxEvent.getTs())(url);
            // It may be signed out by now.
            if (preview && !this.isDisposed) LinkPreviewCache.instance.set(url, preview, !this.props.encrypted);
        } catch (e) {
            logger.debug("Could not refresh a link preview", e);
        }
    }

    /** Whether the message can be seen, so that it must not change its height. */
    private isInView(): boolean {
        if (!this.element?.isConnected) return false;
        const { top, bottom } = this.element.getBoundingClientRect();
        return bottom > -CARD_HEIGHT && top < UIStore.instance.windowHeight;
    }

    private item(url: string, { state, preview, compact }: Slot): LinkPreviewItem {
        const domain = linkDomain(url);
        if (state !== "ready" || !preview) return { url, domain, state: state as LinkPreviewItem["state"] };
        const { title, description, author, video } = preview;
        return {
            url,
            domain,
            state,
            title,
            description,
            author,
            ...showPictures(preview, {
                client: this.props.client,
                visible: this.props.mediaVisible,
                onReady: () => {
                    if (this.slots.get(url)?.preview === preview) this.update();
                },
            }),
            video,
            drawnPlay: (video && hasDrawnPlay(url)) || undefined,
            post: isPost(url) || undefined,
            compact,
            playable: !!playerAddress(url) || undefined,
            player: this.playing.has(url) ? playerAddress(url) : undefined,
            watchTogether: WatchTogetherInCall.instance.linkFor(url) ? (this.watching.get(url) ?? "offer") : undefined,
        };
    }

    private abortAll(): void {
        for (const { abort } of this.slots.values()) abort?.abort();
    }
}
