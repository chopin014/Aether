/**
 * Holds the characters typed for a room while its message composer is still to be mounted, so that a composer drawn
 * a task after the room's messages loses none of them.
 *
 * Without it, a printable key pressed outside an input moves focus to the composer and lands there; with no composer
 * mounted yet, the key would be lost. While a room's composer is awaited, such keys are kept here instead, for that
 * room only, and the composer inserts them as it mounts. Keys kept for a room that was left before its composer
 * appeared wait for that room's next composer, so a key never lands in another room.
 */
export class ComposerKeyBuffer {
    /** The room whose composer is awaited, if any. */
    private awaitedRoomId: string | null = null;
    /** What was typed per room while its composer was awaited, not yet taken by a composer. */
    private readonly typed = new Map<string, string>();

    /** Note that the composer of `roomId` is to be mounted later: printable keys are kept for it until it is. */
    public expect(roomId: string): void {
        this.awaitedRoomId = roomId;
    }

    /**
     * Stop waiting for the composer of `roomId`, as the room is left or its composer has been drawn. What was typed for
     * it stays, for its composer to take.
     */
    public stopExpecting(roomId: string): void {
        if (this.awaitedRoomId === roomId) this.awaitedRoomId = null;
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
        if (this.awaitedRoomId === null || key.length !== 1) return false;
        this.typed.set(this.awaitedRoomId, (this.typed.get(this.awaitedRoomId) ?? "") + key);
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
        this.awaitedRoomId = null;
        this.typed.clear();
    }
}

/** The app's one buffer: there is one room composer at a time. */
export const composerKeyBuffer = new ComposerKeyBuffer();
