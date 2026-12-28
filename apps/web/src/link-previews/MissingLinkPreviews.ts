import { type MatrixEvent } from "matrix-js-sdk/src/matrix";

/**
 * Knows which messages on screen have links whose previews are only fetched when asked for, so that the message's own
 * buttons can offer that. The message itself shows nothing about them.
 */
export class MissingLinkPreviews {
    public static readonly instance = new MissingLinkPreviews();

    /** What fetches them, for each place where the message is shown. */
    private readonly waiting = new Map<MatrixEvent, Set<() => void>>();
    private readonly listeners = new Set<(mxEvent: MatrixEvent) => void>();

    /** Whether a message has any. */
    public has(mxEvent: MatrixEvent): boolean {
        return this.waiting.has(mxEvent);
    }

    /** Fetches them, wherever the message is shown. */
    public show(mxEvent: MatrixEvent): void {
        for (const show of this.waiting.get(mxEvent) ?? []) show();
    }

    /** Offers to fetch those of a message, until {@link remove} is called with the same function. */
    public add(mxEvent: MatrixEvent, show: () => void): void {
        const places = this.waiting.get(mxEvent) ?? new Set();
        if (places.has(show)) return;
        this.waiting.set(mxEvent, places.add(show));
        this.changed(mxEvent);
    }

    public remove(mxEvent: MatrixEvent, show: () => void): void {
        const places = this.waiting.get(mxEvent);
        if (!places?.delete(show)) return;
        if (!places.size) this.waiting.delete(mxEvent);
        this.changed(mxEvent);
    }

    /**
     * Calls back with each message that starts or stops having some.
     * @returns what stops that.
     */
    public subscribe(listener: (mxEvent: MatrixEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private changed(mxEvent: MatrixEvent): void {
        for (const listener of this.listeners) listener(mxEvent);
    }
}
