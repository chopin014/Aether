/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import type { ReactNode } from "react";
import type { ViewModel } from "../../../core/viewmodel/ViewModel";

// ─── Timeline item: one renderable row ─────────────────────────────

/** Discriminated union of every row kind the timeline can render. */
export type TimelineItemKind = "event" | "event-group" | "date-separator" | "read-marker" | "loading" | "gap";

/**
 * Opaque type representing an event object from the parent application
 */
export type TimelineEvent = unknown;

export interface EventTimelineItem {
    key: string;
    kind: "event";
    /**
     * What identifies the row's tile, when it must outlast a change of `key`: a message of ours keeps its tile as its
     * id changes from the one it was sent with to the server's. Defaults to `key`.
     */
    tileKey?: string;
    /** The opaque event object from the client (e.g., matrix-js-sdk MatrixEvent) */
    event: TimelineEvent;
    /** Whether this event continues unbroken from the previous sender (suppresses avatar/name). */
    continuation: boolean;
    /**
     * Whether this event closes its continuation group (next event has a different
     * sender / a gap / a separator, or it is the last). Rounds the group's closing
     * corner — border-radius only, so it is recomputed every build, never cached.
     */
    lastInSection: boolean;
    /**
     * How far a message of ours, or our pending edit or redaction of it, has got on its way to
     * the server. Absent once the server has it, and for other people's messages.
     */
    sendState?: EventSendState;
}

/** Consecutive events represented by an expandable summary row. */
export interface EventGroupTimelineItem {
    key: string;
    kind: "event-group";
    /** Included events in timeline order; the application supplies their summary renderer. */
    events: TimelineEvent[];
    /**
     * What the events have in common: a run of changes summed up together, such as memberships or removed messages,
     * the default; the room being created and set up by the person who created it; or pictures one person sent
     * together, after the first of them.
     */
    variant?: "summary" | "creation" | "gallery";
    /**
     * The events' own rows, in the same order as `events`, as they would be drawn without the summary: whether each
     * continues the one before it, and how far sending has got. The application draws each event from its row.
     */
    rows?: EventTimelineItem[];
    /**
     * Set on a summary that opens what the reader can see of the room, so the application can say why there is
     * nothing earlier, such as history hidden from before they joined.
     */
    startsHistory?: boolean;
}

/** The send states a tile draws differently. */
export type EventSendState = "encrypting" | "sending" | "sent" | "failed";

export interface DateSeparatorTimelineItem {
    key: string;
    kind: "date-separator";
    ts: number;
}

export interface ReadMarkerTimelineItem {
    key: string;
    kind: "read-marker";
}

export interface LoadingTimelineItem {
    key: string;
    kind: "loading";
}

export interface GapTimelineItem {
    key: string;
    kind: "gap";
}

export type TimelineItem =
    | EventTimelineItem
    | EventGroupTimelineItem
    | DateSeparatorTimelineItem
    | ReadMarkerTimelineItem
    | LoadingTimelineItem
    | GapTimelineItem;

/**
 * Stable keys for the edge loading spinners. The ViewModel assigns one of these as the
 * `key` of a `kind:"loading"` item; the View matches them to keep scroll anchoring off a
 * spinner (whose key vanishes when the loaded batch replaces it). Shared here so the two
 * sides can't drift.
 */
export const BACKWARD_LOADING_KEY = "backward-loading";
export const FORWARD_LOADING_KEY = "forward-loading";

/**
 * What identifies the row drawn for `item` and its tile: an event's {@link EventTimelineItem.tileKey}, otherwise its
 * key.
 * @param item - The row.
 */
export function tileKeyOf(item: TimelineItem): string {
    return (item.kind === "event" && item.tileKey) || item.key;
}

// ─── Navigation anchor ─────────────────────────────────────────────

/**
 * Where in the viewport to place the target when scrolling to an anchor. `third` puts the target's end a third of the
 * way down, as the old timeline places the unread line, leaving the rest of the screen for what follows it.
 */
export type AnchorAlign = "start" | "center" | "end" | "third";

export interface NavigationAnchor {
    /** The `TimelineItem.key` to scroll to. */
    targetKey: string;
    /** Where in the viewport to place the target. */
    align: AnchorAlign;
}

/**
 * Imperative scroll-to-anchor handle the View hands to ViewModel actions, to scroll
 * without waiting for a data update. The VM invokes it only when the target is already
 * in the loaded window; otherwise it sets `pendingAnchor` and lets a load() drive the
 * scroll. Must be called synchronously inside the action — the View's closure captures
 * the current items snapshot to resolve the target.
 */
export type ImmediateScroll = (anchor: NavigationAnchor) => void;

// ─── Timeline view model contract ──────────────────────────────────

/**
 * Where a view model is in a reading visit, for a view that is kept from one visit to the next. A visit ends when the
 * room stops being read, and a later one begins afresh; see {@link TimelineViewSnapshot.visit}.
 */
export interface TimelineVisitState {
    /**
     * Counts the visits. When it changes, what the view last reported belongs to an earlier visit, so it reports the
     * range, the bottom and the ends it shows again, even where they are unchanged.
     */
    generation: number;
    /**
     * Whether the rows shown are this visit's. Until they are, the rows on screen, if any, are an earlier visit's, and
     * the view reports nothing about them.
     */
    rowsReady: boolean;
    /**
     * Counts the placements the view model asks for, including a load that places nothing, so that the view reports
     * what it shows once each is placed, even at the same positions as before.
     */
    placementRevision: number;
}

export interface TimelineViewSnapshot {
    /**
     * Where the view model is in a reading visit. A view model whose view lives for a single visit can leave it out.
     */
    visit?: TimelineVisitState;

    /** The ordered list of items to render. */
    items: TimelineItem[];

    /**
     * True when the timeline window has reached the live end — i.e. there are
     * no more forward events to paginate to. Used to gate follow-on-append so
     * that the view only auto-scrolls to the bottom when we are actually
     * viewing the live end of the room.
     */
    atLiveEnd: boolean;

    /** Bottom-align a short live list while older history loads. Defaults to false. */
    alignToBottom?: boolean;

    /**
     * Placement target for the current load. The View scrolls it into place on mount
     * and re-asserts it on later loads without remounting. While set, follow-on-append
     * is disabled (this also keeps a cold-loading list pinned to the anchor rather than
     * snapping to the bottom). Cleared when the View reports {@link TimelineViewActions.onAnchorReached}.
     */
    pendingAnchor: NavigationAnchor | null;

    /**
     * The event ID that should be visually highlighted (e.g. permalink target).
     * Unlike `pendingAnchor`, this is not cleared after scrolling — it persists
     * so the event tile stays highlighted.
     */
    highlightedEventId: string | null;

    /** True when the list is scrolled to the bottom (within a 4px threshold). */
    isAtBottom: boolean;

    /**
     * Whether a read-marker is visible above (`"above"`) or below (`"below"`) the
     * current viewport, or not reachable/applicable (`false`).
     * - `"above"` — marker is above the viewport (or above the loaded window).
     * - `"below"` — marker is below the viewport but within the loaded window.
     * Controls visibility and direction of the "Jump to unread" / "Mark as read" bar.
     */
    canJumpToReadMarker: "above" | "below" | false;

    /**
     * Number of new messages that have arrived since the user last scrolled
     * to the live bottom. Reset to zero when the user reaches the live bottom.
     * Used as the badge count on the "Jump to bottom" button.
     */
    numUnreadMessages: number;

    /**
     * True when at least one of the new-since-leaving-bottom messages is a
     * highlight (mention / keyword). Drives the highlight style on the
     * "Jump to bottom" button.
     */
    hasHighlights: boolean;
}

export interface TimelineViewActions {
    /** Called when the view reaches the start; VM decides whether to paginate. */
    onStartReached(): void;

    /** Called when the view no longer shows the start, after {@link onStartReached}. */
    onStartLeft(): void;

    /** Called when the view reaches the end; VM decides whether to paginate. */
    onEndReached(): void;

    /**
     * Report that the anchor placement has settled (the target has stabilised in
     * the visible range). The VM clears `pendingAnchor`, re-enabling
     * follow-on-append and normal scroll-position tracking.
     *
     * @param targetKey - The anchor that was placed, or null when the list was placed at its end without one. A
     * `pendingAnchor` set to another target meanwhile must stay, so it is placed next. Omitted, any anchor is
     * cleared.
     */
    onAnchorReached(targetKey?: string | null): void;

    /**
     * Called on every visible-range change; the VM tracks the bottommost visible event
     * for scroll-position persistence. Indices are 0-based into the items array.
     */
    onVisibleRangeChanged(startIndex: number, endIndex: number): void;

    /** Called when the at-bottom state changes; VM uses this to decide whether to clear the saved scroll position on dispose. */
    onAtBottomStateChange(atBottom: boolean): void;

    /**
     * Scroll to the read-marker item (jump to unread messages).
     *
     * `scrollNow` is invoked synchronously when the marker is already in the
     * loaded window (no data update needed). Otherwise the VM triggers a load
     * at the marker and the scroll happens via `pendingAnchor` after the load.
     */
    onJumpToReadMarker(scrollNow: ImmediateScroll): void;

    /** Mark all currently-visible messages as read, clearing the read marker. */
    onMarkAllAsRead(): void;

    /**
     * Navigate to the live end of the timeline.
     *
     * `scrollNow` is invoked synchronously when the window already reaches
     * the live end (no data update needed). Otherwise the VM reloads the
     * timeline window at the live end and the scroll happens via
     * `pendingAnchor` after the load.
     */
    onJumpToLive(scrollNow: ImmediateScroll): void;
}

export type TimelineViewModel = ViewModel<TimelineViewSnapshot, TimelineViewActions>;

// ─── Shared timeline view props ────────────────────────────────────

export interface TimelineViewProps {
    vm: TimelineViewModel;

    /**
     * Render callback for each timeline item.
     * The shared container calls this for every visible item.
     */
    renderItem: (item: TimelineItem) => ReactNode;
    /** Called after positioned rows intersecting the timeline viewport have had a chance to paint. */
    onItemsPainted?: (items: TimelineItem[]) => void;
    /**
     * Space before the first row and after the last, in pixels. Scrolling to either end, or to the first or last row,
     * shows it. Defaults to none.
     */
    paddingBlock?: number;
    /**
     * When the view may act, for a view that a host lends to one room's timeline at a time. Without it the view acts
     * whenever it is mounted. Give a new object whenever `isCurrent` may have changed its answer, so the view looks
     * again.
     */
    execution?: TimelineViewExecution;
    /**
     * Whether what follows the first placement waits for a task after the timeline is first shown: telling the view
     * model that the reader is placed, and drawing the buttons over the timeline. The placed rows are shown at once
     * either way. Omitted, it all happens before the first paint.
     */
    settleAfterPaint?: boolean;
    /**
     * Whether the first rows are drawn by a render that React can split into short tasks, rather than in one go in the
     * task that published them. Later snapshots are drawn as they are published. Omitted, the first rows are too.
     */
    deferFirstRows?: boolean;
}

/**
 * When a {@link TimelineView} may act on what it shows. The view checks it synchronously before it measures, scrolls,
 * places its rows or reports to its view model, and drops work it scheduled earlier that it no longer allows.
 */
export interface TimelineViewExecution {
    /**
     * Grows each time the view has to place its rows afresh, such as once it is moved somewhere else on the page.
     * Work scheduled under an earlier revision is dropped, and the current target is placed again.
     */
    readonly revision: number;
    /** Whether the view may measure, scroll, place its rows and report now. */
    readonly isCurrent: () => boolean;
    /**
     * Called as a placement completes, before the view is shown or its view model told. False abandons the placement,
     * which starts again once the view is given a new execution.
     */
    readonly onPlaced: () => boolean;
    /**
     * Whether the view is suspended: it draws the rows it last committed, as they were, without observing, measuring,
     * scrolling or reporting anything, and without its buttons. An execution that is not suspended resumes it: the
     * view waits until its viewport is in the page with a size, then places the current target afresh behind its
     * cover, keeping the rows and what it knows of their sizes. Omitted, the view is not suspended.
     */
    readonly suspended?: boolean;
    /**
     * Tells the view, synchronously, once it may no longer act, so that it suspends itself at once rather than at its
     * next render. The owner stops `isCurrent` allowing it before telling. Returns what stops the telling.
     */
    readonly subscribeToInvalidation?: (listener: () => void) => () => void;
}
