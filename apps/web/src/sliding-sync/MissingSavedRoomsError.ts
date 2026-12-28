/**
 * A resumed sliding sync connection's lists cover the account, yet rooms the user is in have no saved row, twice in a
 * row. The server sends only what changed since the saved position, so it may never send them: the saved base must be
 * dropped and the connection started afresh.
 */
export class MissingSavedRoomsError extends Error {
    /**
     * @param roomIds - The joined rooms with no saved row.
     */
    public constructor(public readonly roomIds: readonly string[]) {
        super(`Sliding sync saved base is missing ${roomIds.length} joined rooms`);
        this.name = "MissingSavedRoomsError";
    }
}
