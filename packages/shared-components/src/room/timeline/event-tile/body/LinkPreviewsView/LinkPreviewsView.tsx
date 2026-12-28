import React, { type JSX, type ReactNode } from "react";
import classNames from "classnames";
import ChevronDownIcon from "@vector-im/compound-design-tokens/assets/web/icons/chevron-down";
import CheckIcon from "@vector-im/compound-design-tokens/assets/web/icons/check";
import CloseIcon from "@vector-im/compound-design-tokens/assets/web/icons/close";
import PlayIcon from "@vector-im/compound-design-tokens/assets/web/icons/play-solid";
import GroupIcon from "@vector-im/compound-design-tokens/assets/web/icons/group";

import { type ViewModel, useViewModel } from "../../../../../core/viewmodel";
import { useI18n } from "../../../../../core/i18n/i18nContext";
import { FileCardButton, FileCardIconButton, FileCardProgress } from "../FileCard";
import { LinkPicture, type LinkPreviewPicture } from "./LinkPicture";
import { isWide, LinkRowLayout, LinkThumbnail, LinkTitle } from "./LinkRow";
import styles from "./LinkPreviewsView.module.css";

/**
 * What there is to show of a link:
 * - `ready`: its preview
 * - `loading`: nothing yet, it is being fetched
 * - `ask`: it came without a preview, which is only fetched when asked for
 * - `unavailable`: it has no preview
 */
export type LinkPreviewState = "ready" | "loading" | "ask" | "unavailable";

/** One link of a message. */
export interface LinkPreviewItem {
    /** The address as it is in the message. */
    url: string;
    /**
     * The site the address really leads to. The rest of a preview can come from whoever sent the message, so this is
     * always shown and always read from the address.
     */
    domain: string;
    state: LinkPreviewState;
    title?: string;
    description?: string;
    /** Who made it, such as a video's channel. */
    author?: string;
    /** The site's icon, as something that can be shown without asking the site. */
    icon?: string;
    picture?: LinkPreviewPicture;
    /** Whether the picture stands for a video. */
    video?: boolean;
    /** Whether the video's picture has a play button drawn into it already. */
    drawnPlay?: boolean;
    /** Whether it is something that a person posted, which is shown in full: more text, and a picture of any shape. */
    post?: boolean;
    /**
     * Whether it is a single row even if it has a picture, as when the picture came after the message was already on
     * screen and giving it room would move what is being read.
     */
    compact?: boolean;
    /** Whether its video can play right here. */
    playable?: boolean;
    /** The address of its player, once it was started. */
    player?: string;
    /** Whether it can be shown to everyone in the call, and what became of that. Nothing when not in a call. */
    watchTogether?: LinkWatchState;
}

/**
 * - `offer`: it can be shown in the call
 * - `adding`: it is about to be
 * - `added`: it was just now
 * - `failed`: it could not be
 */
export type LinkWatchState = "offer" | "adding" | "added" | "failed";

export interface LinkPreviewsViewSnapshot {
    items: LinkPreviewItem[];
    /** How many more links there are than `items` shows. */
    hiddenCount: number;
    /** Whether all links are shown because that was asked for. */
    expanded: boolean;
    /** Whether to ask if previews should always be shown in this conversation. */
    offerAlways?: boolean;
}

export interface LinkPreviewsViewActions {
    /** Fetches the preview of a link that came without one. */
    show: (url: string) => void;
    /** Stops fetching it. */
    cancel: (url: string) => void;
    /** Shows every link, or only the first ones again. */
    toggleAll: () => void;
    /** Plays its video right here. */
    play: (url: string) => void;
    /** Shows it to everyone in the call. */
    watchTogether: (url: string) => void;
    /** Answers whether previews should always be shown in this conversation. */
    answerAlways: (always: boolean) => void;
}

export type LinkPreviewsViewModel = ViewModel<LinkPreviewsViewSnapshot, LinkPreviewsViewActions>;

interface LinkPreviewsViewProps {
    vm: LinkPreviewsViewModel;
    className?: string;
}

/** How tall the picture of a video can be, for the ones made to be seen on a phone. */
const MAX_VIDEO_HEIGHT = 380;

/** Whether a link gets the large card, with its picture on top. */
function isLarge({ state, picture, compact, post, video, description }: LinkPreviewItem): boolean {
    if (state !== "ready" || compact) return false;
    if (post) return !!picture || !!description;
    return !!picture && (isWide(picture) || !!video);
}

/** The cards of the links in a message, below its text. */
export function LinkPreviewsView({ vm, className }: Readonly<LinkPreviewsViewProps>): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { items, hiddenCount, expanded, offerAlways } = useViewModel(vm);
    if (!items.length) return null;

    const [first] = items;
    const single = items.length === 1 && hiddenCount === 0;
    let cards: ReactNode;
    if (single && isLarge(first)) {
        // What a person wrote stays with their video, for the sites that say it.
        const alone = first.video && !(first.post && first.playable);
        cards = alone ? <LinkVideo item={first} vm={vm} /> : <LinkCard item={first} vm={vm} />;
    } else {
        cards = (
            <div className={styles.card}>
                {items.map((item) => (
                    <LinkRow
                        key={item.url}
                        item={item}
                        onShow={() => vm.show(item.url)}
                        onCancel={() => vm.cancel(item.url)}
                        onWatch={() => vm.watchTogether(item.url)}
                    />
                ))}
                {(hiddenCount > 0 || expanded) && (
                    <button type="button" className={styles.more} aria-expanded={expanded} onClick={vm.toggleAll}>
                        {expanded
                            ? _t("timeline|link_preview|fewer")
                            : _t("timeline|link_preview|more", { count: hiddenCount })}
                        <ChevronDownIcon aria-hidden width="18" height="18" />
                    </button>
                )}
            </div>
        );
    }

    return (
        <div className={classNames(styles.previews, className)}>
            {cards}
            {offerAlways && (
                <div className={styles.offer} role="status">
                    <span>{_t("timeline|link_preview|always_here")}</span>
                    <button type="button" className={styles.answer} onClick={() => vm.answerAlways(true)}>
                        {_t("timeline|link_preview|always")}
                    </button>
                    <span aria-hidden>·</span>
                    <button type="button" className={styles.answer} onClick={() => vm.answerAlways(false)}>
                        {_t("timeline|link_preview|not_now")}
                    </button>
                </div>
            )}
        </div>
    );
}

/** What the button for watching together says and shows in each state. */
function useWatchTogether(state: LinkWatchState): { label: string; icon: JSX.Element } {
    const { translate: _t } = useI18n();
    switch (state) {
        case "added":
            return { label: _t("timeline|link_preview|watch_added"), icon: <CheckIcon aria-hidden /> };
        case "failed":
            return { label: _t("timeline|link_preview|watch_failed"), icon: <GroupIcon aria-hidden /> };
        default:
            return { label: _t("timeline|link_preview|watch_together"), icon: <GroupIcon aria-hidden /> };
    }
}

interface WatchTogetherProps {
    state: LinkWatchState;
    onClick: () => void;
}

/** The button for watching together, over a picture. */
function WatchTogetherPill({ state, onClick }: WatchTogetherProps): JSX.Element {
    const { label, icon } = useWatchTogether(state);
    return (
        <button type="button" className={styles.together} onClick={onClick} aria-disabled={state !== "offer"}>
            {icon}
            <span aria-live="polite">{label}</span>
        </button>
    );
}

/** The same button in a row, where there is only room for its icon. */
function WatchTogetherIcon({ state, onClick }: WatchTogetherProps): JSX.Element {
    const { label, icon } = useWatchTogether(state);
    return (
        <FileCardIconButton label={label} onClick={onClick} disabled={state !== "offer"}>
            {icon}
        </FileCardIconButton>
    );
}

interface LinkCardProps {
    item: LinkPreviewItem;
    vm: LinkPreviewsViewModel;
}

/** The line that says where a link leads. */
function LinkSite({ item }: { item: LinkPreviewItem }): JSX.Element {
    return (
        <div className={styles.site}>
            {item.icon && <img className={styles.icon} src={item.icon} alt="" draggable={false} />}
            <span className={styles.domain}>{item.domain}</span>
            {item.author && (
                <>
                    <span aria-hidden>·</span>
                    <span className={styles.maker}>{item.author}</span>
                </>
            )}
        </div>
    );
}

/** The width of the avatars that sites give for a post without a picture. */
const MAX_AVATAR_WIDTH = 400;

/** What is over the picture of a video: a button that plays it, or its player once it was pressed. */
function VideoLayer({ item, vm }: LinkCardProps): JSX.Element {
    const { translate: _t } = useI18n();
    const name = item.title ?? item.domain;
    if (item.player) {
        return (
            <iframe
                className={styles.player}
                src={item.player}
                title={name}
                allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                // Its scripts and its own origin, or it does not play; what it opens goes to the browser.
                // The two are only unsafe together for a page of ours, and the player is on a site of its own.
                // oxlint-disable-next-line react/iframe-missing-sandbox
                sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
                referrerPolicy="strict-origin-when-cross-origin"
                // Some are a pixel taller than their video.
                scrolling="no"
            />
        );
    }
    const icon = !item.drawnPlay && (
        <span className={styles.play} aria-hidden>
            <PlayIcon />
        </span>
    );
    return (
        <>
            {item.playable ? (
                <button
                    type="button"
                    className={styles.start}
                    aria-label={_t("timeline|link_preview|play", { title: name })}
                    onClick={() => vm.play(item.url)}
                >
                    {icon}
                </button>
            ) : (
                icon
            )}
            {item.watchTogether && (
                <WatchTogetherPill state={item.watchTogether} onClick={() => vm.watchTogether(item.url)} />
            )}
        </>
    );
}

/** A page in full: its picture on top, if it has one, and what it is about below. */
function LinkCard({ item, vm }: LinkCardProps): JSX.Element {
    const { picture, post, description } = item;
    // Many are a pixel or two away from it.
    const square = picture && picture.width < picture.height * 1.2;
    // Without a picture of its own, a post comes with the avatar of whoever wrote it.
    const avatar = post && !item.video && square && picture.width <= MAX_AVATAR_WIDTH ? picture : undefined;
    return (
        <div className={styles.card} data-narrow={(square && !avatar) || undefined}>
            {picture && !avatar && (
                // A tall picture is cut to a square, or one post would fill the chat.
                <div className={styles.cover}>
                    <LinkPicture picture={{ ...picture, height: Math.min(picture.width, picture.height) }} />
                    {item.video ? (
                        <VideoLayer item={item} vm={vm} />
                    ) : (
                        item.watchTogether && (
                            <WatchTogetherPill state={item.watchTogether} onClick={() => vm.watchTogether(item.url)} />
                        )
                    )}
                </div>
            )}
            <div className={styles.about}>
                {avatar ? (
                    <div className={styles.author}>
                        <span className={styles.avatar}>
                            <LinkPicture picture={avatar} />
                        </span>
                        <LinkTitle item={item} />
                    </div>
                ) : (
                    <LinkTitle item={item} />
                )}
                {description && (
                    <div className={styles.description} data-post={post || undefined}>
                        {description}
                    </div>
                )}
                <LinkSite item={item} />
            </div>
        </div>
    );
}

/** A video: its first frame like any other video in the timeline, with its name below. */
function LinkVideo({ item, vm }: LinkCardProps): JSX.Element {
    const { width, height } = item.picture!;
    return (
        <div className={styles.video}>
            <div className={styles.frame} style={{ maxWidth: Math.round((MAX_VIDEO_HEIGHT * width) / height) }}>
                <LinkPicture picture={item.picture!} />
                <VideoLayer item={item} vm={vm} />
            </div>
            <LinkTitle item={item} />
            <LinkSite item={item} />
        </div>
    );
}

interface LinkRowProps {
    item: LinkPreviewItem;
    onShow: () => void;
    onCancel: () => void;
    onWatch: () => void;
}

/** A link in one row, as tall in every state, so that nothing around it moves as its preview comes in. */
function LinkRow({ item, onShow, onCancel, onWatch }: LinkRowProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { state, domain, icon, picture } = item;

    let status: string;
    let end: ReactNode;
    switch (state) {
        case "loading":
            status = _t("timeline|link_preview|loading");
            end = (
                <FileCardProgress label={_t("timeline|link_preview|stop")} progress={null} onClick={onCancel}>
                    <CloseIcon />
                </FileCardProgress>
            );
            break;
        case "ask":
            status = _t("timeline|link_preview|none_sent");
            end = <FileCardButton onClick={onShow}>{_t("timeline|link_preview|show")}</FileCardButton>;
            break;
        case "unavailable":
            status = _t("timeline|link_preview|unavailable");
            break;
        case "ready":
            // Without a title the domain is already what the first line says.
            status = [item.title && domain, item.author ?? item.description].filter(Boolean).join(" · ");
            end = (picture || item.watchTogether) && (
                <>
                    {item.watchTogether && <WatchTogetherIcon state={item.watchTogether} onClick={onWatch} />}
                    {picture && <LinkThumbnail picture={picture} />}
                </>
            );
            break;
    }

    return <LinkRowLayout icon={icon} domain={domain} title={<LinkTitle item={item} />} status={status} end={end} />;
}
