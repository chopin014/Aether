/**
 * Holds the characters typed for a room while its message composer is still to be mounted, so that a composer drawn
 * a task after the room's messages loses none of them.
 *
 * Without it, a printable key pressed outside an input moves focus to the composer and lands there; with no composer
 * mounted yet, the key would be lost. While a room's composer is awaited, such keys are kept here instead, for that
 * room only, and the composer inserts them as it mounts. Keys kept for a room that was left before its composer
 * appeared wait for that room's next composer, so a key never lands in another room. Backspace and pasted text are
 * applied to what is kept the same way.
 */
export class ComposerKeyBuffer {
    /** The room whose composer is awaited, if any. */
    private awaitedRoomId: string | null = null;
    /** What was typed per room while its composer was awaited, not yet taken by a composer. */
    private readonly typed = new Map<string, string>();
    /** Called whenever the awaited room changes or text is kept for a room; see {@link watch}. */
    private readonly listeners = new Set<() => void>();

    /** Note that the composer of `roomId` is to be mounted later: printable keys are kept for it until it is. */
    public expect(roomId: string): void {
        this.setAwaitedRoomId(roomId);
    }

    /**
     * Stop waiting for the composer of `roomId`, as the room is left or its composer has been drawn. What was typed for
     * it stays, for its composer to take.
     */
    public stopExpecting(roomId: string): void {
        if (this.awaitedRoomId === roomId) this.setAwaitedRoomId(null);
    }

    /**
     * Call `listener` whenever the awaited composer changes, so that a room's composer can stop taking input while
     * another room's is awaited, and whenever there may be text for a composer that is mounted already.
     * @returns A function that stops the calls.
     */
    public watch(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Whether a composer is awaited, so that printable keys would be kept rather than sent to a composer. */
    public get awaiting(): boolean {
        return this.awaitedRoomId !== null;
    }

    /** Whether the composer of a room other than `roomId` is awaited, so that keys typed in `roomId` belong to it. */
    public awaitsOtherThan(roomId: string): boolean {
        return this.awaitedRoomId !== null && this.awaitedRoomId !== roomId;
    }

    /**
     * Keep `key` for the awaited composer, if one is awaited and the key is a single character.
     * @returns Whether the key was kept, in which case its default action must be prevented, or it would be typed twice
     *   where focus is.
     */
    public capture(key: string): boolean {
        if (key.length !== 1) return false;
        return this.insert(key);
    }

    /**
     * Keep `text`, such as pasted text, for the awaited composer, if one is awaited.
     * @returns Whether a composer is awaited, in which case the text belongs to it and its default action must be
     *   prevented.
     */
    public insert(text: string): boolean {
        if (this.awaitedRoomId === null) return false;
        this.typed.set(this.awaitedRoomId, (this.typed.get(this.awaitedRoomId) ?? "") + text);
        return true;
    }

    /** Keep `text` for the composer of `roomId`, whether it is still to be mounted or there already. */
    public keep(roomId: string, text: string): void {
        this.typed.set(roomId, (this.typed.get(roomId) ?? "") + text);
        for (const listener of this.listeners) listener();
    }

    /**
     * Remove the last character kept for the awaited composer, as Backspace would in it, if one is awaited.
     * @returns Whether a composer is awaited, in which case the key belongs to it and its default action must be
     *   prevented, even with nothing kept to remove.
     */
    public deleteBackward(): boolean {
        if (this.awaitedRoomId === null) return false;
        const text = this.typed.get(this.awaitedRoomId);
        // By code point, so that a character outside the basic plane is removed whole.
        if (text) this.typed.set(this.awaitedRoomId, Array.from(text).slice(0, -1).join(""));
        return true;
    }

    /** Take what was typed for `roomId`'s composer, once: the empty string when nothing was. */
    public take(roomId: string): string {
        const text = this.typed.get(roomId) ?? "";
        this.typed.delete(roomId);
        return text;
    }

    /** Forget everything, such as on logout. */
    public reset(): void {
        this.setAwaitedRoomId(null);
        this.typed.clear();
    }

    private setAwaitedRoomId(roomId: string | null): void {
        if (this.awaitedRoomId === roomId) return;
        this.awaitedRoomId = roomId;
        for (const listener of this.listeners) listener();
    }
}

/** The app's one buffer: there is one room composer at a time. */
export const composerKeyBuffer = new ComposerKeyBuffer();
