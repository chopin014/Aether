/** The message a navigation is to show: an event in a room's main timeline, with some of its text. */
export interface ReadableTarget {
    /** The room whose main timeline shows it. */
    roomId: string;
    /**
     * The event's id, as its row carries it. Null for any row of the timeline, for a message whose id is not known
     * yet, such as one being sent; its text should then be found in no other row.
     */
    eventId: string | null;
    /** Text of the message that has to be in view. */
    text: string;
}

/** What {@link installReadableCheck} puts on the page's window. */
export interface ReadableWindow {
    /**
     * Whether `target` can be read on screen now; see {@link installReadableCheck}.
     * @param thorough - Also look for covers that let the pointer through, which costs restyling the page twice.
     */
    aetherBenchReadable?: (target: ReadableTarget, thorough?: boolean) => boolean;
    /**
     * Watch for `target` to be painted readable, and call `onReadable` once with when it was: the start of the frame
     * after the first one painted with it readable, once that frame has been painted with it readable too.
     *
     * Each frame is checked as it is about to be painted: after its other callbacks and its layout, in a resize
     * observer's callback, where the check reads what layout has already worked out. A frame whose page runs script
     * after that check, in one of its own resize observer callbacks or in a handler of a resize loop error, does not
     * count as readable. Once two frames in a row are found readable, the second is checked thoroughly in a task of
     * its own just after its paint. Its start has been taken as the time to report by then, so that check, whose
     * restyling of the whole page takes tens of milliseconds, can neither delay it nor lengthen the app's frames. The
     * thorough check counts only if nothing on the page has changed or scrolled since that frame's check; the frame
     * before it is checked only quickly. Returns a function that stops watching.
     */
    aetherBenchWatchReadable?: (target: ReadableTarget, onReadable: (at: number) => void) => () => void;
    /**
     * When the watching above did its work, and for how long, in milliseconds, so the benchmark can take that time out
     * of the page's long tasks.
     */
    aetherBenchProbes?: ProbeSpan[];
}

/** A stretch of time the readable check spent working on the page. */
export interface ProbeSpan {
    /** When it began, in milliseconds since the page's time origin. */
    start: number;
    /** How long it took, in milliseconds. */
    duration: number;
}

/**
 * Puts `aetherBenchReadable` and `aetherBenchWatchReadable` on the page's window: whether a target message can be read
 * on screen, and when it first was.
 *
 * Readable means all of these hold for one place the wanted text occurs, which may run across several nested elements.
 * Spaces between its words are not themselves checked.
 * - It is in the target event's row, in the main timeline of the target room. That timeline is in the `<main>`
 *   element that RoomView marks with the room's id. A copy elsewhere does not count: in the right panel, a thread,
 *   search results, or another room.
 * - Nothing from each piece of the text up is hidden, inert or hidden from assistive technology, and no piece is
 *   concealed by `display`, `visibility`, `opacity`, an `opacity()` filter or `content-visibility`.
 * - Every line of every piece is drawn, and lies inside the viewport and inside what each element from that piece up
 *   lets show along each axis it clips, by overflow or paint containment: its padding box, less any scrollbar.
 * - At the middle of each of those lines nothing visible is drawn over the text: no element above it there, inside it
 *   or elsewhere, paints media or a background, or has a `::before` or `::after` box that does. Of the text's own
 *   element and those around it, only such boxes they position absolutely, and not behind their content, count, and
 *   only when the text is not what the pointer would land on there. Asked to be thorough, this also catches covers the
 *   pointer passes through.
 *
 * Not caught: text drawn over it by an element without a background, what a canvas holds, and clipping by `clip-path`.
 *
 * So that watching can tell when the page's own resize observers run, it replaces `ResizeObserver` with one that calls
 * the page's callbacks unchanged and then tells the watching. It must therefore be installed before the page makes any
 * resize observer.
 *
 * It is handed to `page.addInitScript`, so it runs in the page and must use nothing from outside itself.
 */
export function installReadableCheck(): void {
    // The resize observer the watching uses itself, and what it does when the page runs script late in a frame, after
    // the watching may have checked it: a resize observer callback of the page's, or a handler of the error the
    // browser reports when resize observers keep resizing what they observe.
    const NativeResizeObserver = window.ResizeObserver;
    const pageRanLate = new Set<() => void>();
    const ranLate = (): void => {
        for (const spoil of pageRanLate) spoil();
    };
    window.ResizeObserver = class extends NativeResizeObserver {
        public constructor(callback: ResizeObserverCallback) {
            super((entries, observer) => {
                try {
                    callback.call(observer, entries, observer);
                } finally {
                    ranLate();
                }
            });
        }
    };
    window.addEventListener(
        "error",
        (event) => {
            if (/ResizeObserver loop/.test(event.message)) ranLate();
        },
        true,
    );
    type Box = { left: number; top: number; right: number; bottom: number };
    /** A piece of an occurrence of the wanted text: the part of it in one text node. */
    type Piece = { range: Range; holder: Element; text: string };
    const HIDDEN = "[hidden], [inert], [aria-hidden='true'], .mx_RoomView_searchResultsPanel";
    // Allow for line boxes that end a fraction of a pixel past their container.
    const within = (inner: Box, outer: Box): boolean =>
        inner.left >= outer.left - 0.5 &&
        inner.right <= outer.right + 0.5 &&
        inner.top >= outer.top - 0.5 &&
        inner.bottom <= outer.bottom + 0.5;
    // Display types whose boxes neither overflow nor paint containment clip.
    const UNCLIPPED = /^(?:inline|contents|table-(?:row|row-group|header-group|footer-group|column|column-group))$/;
    // What `element` lets its content show in, along each axis it clips by overflow or paint containment: its padding
    // box, less any scrollbar. Null when it clips along neither.
    const clipOf = (element: Element): Box | null => {
        const style = getComputedStyle(element);
        if (UNCLIPPED.test(style.display)) return null;
        const contained = /\b(?:paint|strict|content)\b/.test(style.contain);
        const clipsX = contained || style.overflowX !== "visible";
        const clipsY = contained || style.overflowY !== "visible";
        if (!clipsX && !clipsY) return null;
        const rect = element.getBoundingClientRect();
        const left = rect.left + element.clientLeft;
        const top = rect.top + element.clientTop;
        return {
            left: clipsX ? left : -Infinity,
            right: clipsX ? left + element.clientWidth : Infinity,
            top: clipsY ? top : -Infinity,
            bottom: clipsY ? top + element.clientHeight : Infinity,
        };
    };
    // The boxes that clip `element`'s content: its own and every ancestor's, and the viewport. The root and body pass
    // their overflow to the viewport, so the viewport stands for them.
    const clips = (element: Element): Box[] => {
        const viewport = document.documentElement;
        const boxes: Box[] = [{ left: 0, top: 0, right: viewport.clientWidth, bottom: viewport.clientHeight }];
        for (let at: Element | null = element; at && at !== document.body && at !== viewport; at = at.parentElement) {
            const box = clipOf(at);
            if (box) boxes.push(box);
        }
        return boxes;
    };
    // Each place `text` occurs under `root`, as its pieces in the text nodes it runs across.
    const occurrences = (root: Element, text: string): Piece[][] => {
        const nodes: Text[] = [];
        const starts: number[] = [];
        let all = "";
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            starts.push(all.length);
            nodes.push(node as Text);
            all += (node as Text).data;
        }
        // The text node a position in `all` falls in, the last one starting at or before it.
        const nodeAt = (position: number): number => {
            let index = 0;
            while (index + 1 < nodes.length && starts[index + 1] <= position) index++;
            return index;
        };
        const found: Piece[][] = [];
        if (!text) return found;
        for (let at = all.indexOf(text); at >= 0; at = all.indexOf(text, at + 1)) {
            const first = nodeAt(at);
            const last = nodeAt(at + text.length - 1);
            const pieces: Piece[] = [];
            for (let index = first; index <= last; index++) {
                const node = nodes[index];
                const start = index === first ? at - starts[index] : 0;
                const end = index === last ? at + text.length - starts[index] : node.data.length;
                const range = document.createRange();
                range.setStart(node, start);
                range.setEnd(node, end);
                // Every text node under an element has a parent element.
                pieces.push({ range, holder: node.parentElement!, text: node.data.slice(start, end) });
            }
            found.push(pieces);
        }
        return found;
    };
    // How opaque a computed colour is, from 0 to 1, in the legacy and the modern syntax alike. A colour it cannot read
    // counts as opaque.
    const alphaOf = (color: string): number => {
        if (color === "transparent") return 0;
        const value =
            /\/\s*([^\s)]+)\s*\)$/.exec(color)?.[1] ?? /^rgba\((?:[^,]+,){3}\s*([^\s)]+)\s*\)$/.exec(color)?.[1];
        if (value === undefined) return 1;
        if (value === "none") return 0;
        const alpha = value.endsWith("%") ? Number.parseFloat(value) / 100 : Number.parseFloat(value);
        return Number.isNaN(alpha) ? 1 : alpha;
    };
    // Whether a computed filter leaves what it applies to fully transparent.
    const fadesOut = (filter: string): boolean => /opacity\(\s*(?:0+(?:\.0*)?|\.0+)%?\s*\)/.test(filter);
    // Whether `element` or an element around it has an `opacity()` filter that leaves it fully transparent.
    const fadedOut = (element: Element): boolean => {
        for (let at: Element | null = element; at; at = at.parentElement) {
            if (fadesOut(getComputedStyle(at).filter)) return true;
        }
        return false;
    };
    // Whether a box with these computed styles draws a background.
    const drawsBackground = (style: CSSStyleDeclaration): boolean =>
        style.backgroundImage !== "none" || style.backdropFilter !== "none" || alphaOf(style.backgroundColor) > 0;
    // The `::before` and `::after` boxes `element` has that draw a background and are not concealed themselves.
    const drawingPseudos = (element: Element): CSSStyleDeclaration[] =>
        ["::before", "::after"]
            .map((pseudo) => getComputedStyle(element, pseudo))
            .filter(
                (style) =>
                    style.content !== "none" &&
                    style.content !== "normal" &&
                    style.display !== "none" &&
                    style.visibility === "visible" &&
                    Number(style.opacity) > 0 &&
                    !fadesOut(style.filter) &&
                    drawsBackground(style),
            );
    // Whether `element`, found above the text at a point, draws anything visible over it there: media, a background,
    // or a `::before` or `::after` box that draws one. A transparent layer, such as the one the timeline's floating
    // buttons sit in, draws nothing where they are not. A canvas is taken to be transparent: what it holds cannot be
    // read without disturbing it, and the room's chat effects canvas, over the whole room, is transparent between
    // effects.
    const drawsOver = (element: Element): boolean => {
        const style = getComputedStyle(element);
        const media =
            element instanceof HTMLImageElement ||
            element instanceof HTMLMediaElement ||
            element instanceof HTMLIFrameElement ||
            element instanceof SVGElement;
        const ownBox = style.visibility === "visible" && (media || drawsBackground(style));
        if (!ownBox && drawingPseudos(element).length === 0) return false;
        // Whatever it draws is concealed when it, or an element around it, is.
        return element.checkVisibility({ opacityProperty: true }) && !fadedOut(element);
    };
    // Whether the text's own element, or one around it, draws a box over its content: one of its `::before` and
    // `::after` boxes, positioned absolutely and not behind its content.
    const drawsOverContent = (element: Element): boolean =>
        drawingPseudos(element).some(
            (style) =>
                (style.position === "absolute" || style.position === "fixed") && !(Number.parseInt(style.zIndex) < 0),
        );
    const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    // Whether more than one character of `range` is drawn on `line`, counting characters as a reader does: an emoji or
    // a letter with an accent written apart from it is one, though the text holds it in several code units.
    const severalCharactersOn = (line: DOMRect, range: Range): boolean => {
        const node = range.startContainer as Text;
        const character = document.createRange();
        let count = 0;
        // The whole node is split into characters, as it is drawn, since the range may start or end inside one.
        for (const { index, segment } of graphemes.segment(node.data)) {
            const end = index + segment.length;
            if (end <= range.startOffset) continue;
            if (index >= range.endOffset) break;
            character.setStart(node, index);
            character.setEnd(node, end);
            const box = character.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            if (box.width > 0 && x >= line.left && x <= line.right && y >= line.top && y <= line.bottom) count++;
            if (count > 1) return true;
        }
        return false;
    };
    // Whether the pointer would land on the text of `range` on one of its lines, rather than on a box the text's element
    // draws there. Such a box on top moves the caret to an end of the element's text, so at the middle of a line of
    // several characters the caret must fall inside the text node. A line of a single character has no inside, so there
    // the caret must move from one side of it to the other between its two halves, where on a box it would stay put.
    const textOnTop = (line: DOMRect, range: Range): boolean => {
        const node = range.startContainer as Text;
        const y = line.top + line.height / 2;
        const middle = document.caretPositionFromPoint(line.left + line.width / 2, y);
        if (middle?.offsetNode !== node) return false;
        if (middle.offset > 0 && middle.offset < node.length) return true;
        if (severalCharactersOn(line, range)) return false;
        const before = document.caretPositionFromPoint(line.left + line.width / 4, y);
        const after = document.caretPositionFromPoint(line.right - line.width / 4, y);
        return before?.offsetNode === node && after?.offsetNode === node && before.offset !== after.offset;
    };
    // Whether something is drawn over the text of `range` at the middle of one of its lines: going down the elements
    // there from the top, one is reached that draws over the text before the text's own element, or one around it, is.
    const covered = (line: DOMRect, range: Range, holder: Element): boolean => {
        for (const element of document.elementsFromPoint(line.left + line.width / 2, line.top + line.height / 2)) {
            if (element === holder || element.contains(holder)) {
                return drawsOverContent(element) && !textOnTop(line, range);
            }
            if (drawsOver(element)) return true;
        }
        // The text is not there at all.
        return true;
    };
    // Whether the text in `holder` is shown at all.
    const shown = (holder: Element): boolean =>
        !holder.closest(HIDDEN) &&
        holder.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) &&
        !fadedOut(holder);
    const readable = (pieces: Piece[]): boolean => {
        let drawn = false;
        for (const { range, holder, text } of pieces) {
            if (!text.trim()) continue;
            if (!shown(holder)) return false;
            const boxes = clips(holder);
            let lines = 0;
            for (const line of range.getClientRects()) {
                if (line.width <= 0 || line.height <= 0) continue;
                if (!boxes.every((box) => within(line, box))) return false;
                if (covered(line, range, holder)) return false;
                lines++;
            }
            // A piece with no line drawn, such as one sized to nothing, cannot be read.
            if (lines === 0) return false;
            drawn = true;
        }
        return drawn;
    };
    const readableNow = (target: ReadableTarget, thorough = false): boolean => {
        // Being thorough lets the pointer hit everything while the check runs.
        const style = thorough ? document.createElement("style") : undefined;
        if (style) {
            style.textContent = "*, *::before, *::after { pointer-events: auto !important; }";
            (document.head ?? document.documentElement).append(style);
        }
        try {
            for (const surface of document.querySelectorAll<HTMLElement>("main[data-room-id]")) {
                if (surface.dataset.roomId !== target.roomId) continue;
                for (const row of surface.querySelectorAll<HTMLElement>("[data-event-id]")) {
                    if (target.eventId !== null && row.dataset.eventId !== target.eventId) continue;
                    for (const pieces of occurrences(row, target.text)) {
                        if (readable(pieces)) return true;
                    }
                }
            }
            return false;
        } finally {
            if (style) {
                style.remove();
                // Restyle the page now, within the check, rather than leave that to the app's next frame.
                document.documentElement.getBoundingClientRect();
            }
        }
    };
    // Where the target's rows and every element around them are scrolled to, as a key to compare.
    const scrolledTo = (target: ReadableTarget): string => {
        const offsets: number[] = [];
        for (const surface of document.querySelectorAll<HTMLElement>("main[data-room-id]")) {
            if (surface.dataset.roomId !== target.roomId) continue;
            for (const row of surface.querySelectorAll<HTMLElement>("[data-event-id]")) {
                if (target.eventId !== null && row.dataset.eventId !== target.eventId) continue;
                for (let at: Element | null = row; at; at = at.parentElement) offsets.push(at.scrollLeft, at.scrollTop);
            }
        }
        return offsets.join();
    };
    type PostTask = (task: () => void, options: { priority: "user-blocking" }) => Promise<unknown>;
    const scheduler = (window as unknown as { scheduler?: { postTask: PostTask } }).scheduler;
    // Run `task` just after the frame being drawn is painted: before the app's own tasks, where the browser can.
    const afterPaint = (task: () => void): void => {
        if (scheduler) void scheduler.postTask(task, { priority: "user-blocking" });
        else setTimeout(task);
    };
    const watchReadable = (target: ReadableTarget, onReadable: (at: number) => void): (() => void) => {
        const probes = ((window as unknown as ReadableWindow).aetherBenchProbes ??= []);
        // Run `work`, noting the time it took as the check's own.
        const probe = <T>(work: () => T): T => {
            const start = performance.now();
            try {
                return work();
            } finally {
                probes.push({ start, duration: performance.now() - start });
            }
        };
        let active = true;
        let frame = 0;
        let late: ResizeObserver | undefined;
        // When the frame being drawn started; whether it has been checked yet, found readable, and had the page run
        // script after that check; and whether the frame before it was painted with the target readable.
        let frameAt = 0;
        let checked = false;
        let readable = false;
        let spoiled = false;
        let readableBefore = false;
        // Whether the page has changed since the frame being drawn was last checked, and where it was scrolled to then.
        let changed = true;
        let scrolled = "";
        const changes = new MutationObserver(() => {
            changed = true;
        });
        changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        // Check the frame being drawn as it now stands. A second readable frame in a row notes how the page stands, so
        // the thorough check after its paint can tell whether the page is still as painted.
        const check = (): void => {
            checked = true;
            spoiled = false;
            readable = probe(() => {
                if (!readableNow(target)) return false;
                if (readableBefore) {
                    changes.takeRecords();
                    changed = false;
                    scrolled = scrolledTo(target);
                }
                return true;
            });
        };
        // Script the page runs after this frame's check, and before its paint, may change what it paints, by means
        // nothing here can follow, so the check no longer tells what the frame painted. That script runs only while
        // a frame is drawn, so it belongs to the frame checked last.
        const spoil = (): void => {
            if (active && checked) spoiled = true;
        };
        pageRanLate.add(spoil);
        const stop = (): void => {
            active = false;
            cancelAnimationFrame(frame);
            late?.disconnect();
            changes.disconnect();
            pageRanLate.delete(spoil);
        };
        // Just after the paint of the second frame found readable in a row: the thorough check, of the page as that
        // frame painted it. A failed one starts the count of frames again, so it runs at most every other frame.
        const confirm = (): void => {
            if (!active) return;
            const confirmed =
                readable &&
                !spoiled &&
                probe(() => {
                    if (changes.takeRecords().length > 0 || scrolledTo(target) !== scrolled) changed = true;
                    return !changed && readableNow(target, true);
                });
            if (confirmed) {
                stop();
                onReadable(frameAt);
                return;
            }
            readable = false;
            frame = requestAnimationFrame(onFrame);
        };
        const onFrame = (): void => {
            // The frame before counts as readable only if its check found it so and nothing ran after the check.
            readableBefore = checked && readable && !spoiled;
            checked = false;
            readable = false;
            spoiled = false;
            frameAt = performance.now();
            // A resize observer made now reports after the frame's other callbacks and its layout, just before paint,
            // though before callbacks of the page's that a later round of the frame's layout brings.
            late = new NativeResizeObserver((_, observer) => {
                observer.disconnect();
                if (!active) return;
                check();
                // This frame's start is the time to report, so the thorough check, which restyles the whole page,
                // waits until it is painted and can delay nothing it measures.
                if (readableBefore) afterPaint(confirm);
                else frame = requestAnimationFrame(onFrame);
            });
            late.observe(document.documentElement);
        };
        frame = requestAnimationFrame(onFrame);
        return stop;
    };
    const win = window as unknown as ReadableWindow;
    win.aetherBenchReadable = readableNow;
    win.aetherBenchWatchReadable = watchReadable;
}
