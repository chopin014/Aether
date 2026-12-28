import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

/** A server the user asked to join that has not arrived from the homeserver yet. */
export interface PendingServer {
    /** The server's room id. */
    roomId: string;
    /** Its name, as it was shown where the user found it. */
    name: string;
    /** Its avatar's mxc:// URL, if it has one. */
    avatarUrl?: string;
}

export enum PendingServersStoreEvent {
    /** The servers being joined changed. */
    Changed = "changed",
}

type EventHandlerMap = {
    [PendingServersStoreEvent.Changed]: () => void;
};

/**
 * How long a server stays listed as being joined without arriving. A join over federation can take a while, but one
 * that never arrives, and never fails either, should not stay in the rail.
 */
export const PENDING_SERVER_EXPIRY_MS = 3 * 60_000;

/**
 * The servers the user is joining, so the server rail can show them the moment the join starts rather than once the
 * homeserver has sent them, as Discord does. The join flow adds a server when it knows the room being joined is one,
 * and removes it once the server has arrived, or when the join failed or the room turned out not to be a server.
 */
export class PendingServersStore extends TypedEventEmitter<PendingServersStoreEvent, EventHandlerMap> {
    private static internalInstance?: PendingServersStore;

    /** The store the app uses. */
    public static get instance(): PendingServersStore {
        PendingServersStore.internalInstance ??= new PendingServersStore();
        return PendingServersStore.internalInstance;
    }

    private pending: PendingServer[] = [];
    private readonly expiries = new Map<string, ReturnType<typeof setTimeout>>();

    /** The servers being joined, in the order the joins started. A new array whenever it changes. */
    public get servers(): readonly PendingServer[] {
        return this.pending;
    }

    /** Whether the server is being joined. */
    public has(roomId: string): boolean {
        return this.expiries.has(roomId);
    }

    /**
     * List a server as being joined. Adding one already listed updates what it shows, keeping its place.
     * @param server - The server being joined.
     */
    public add(server: PendingServer): void {
        const existing = this.pending.findIndex((s) => s.roomId === server.roomId);
        if (existing === -1) this.pending = [...this.pending, server];
        else this.pending = this.pending.map((s, i) => (i === existing ? { ...s, ...server } : s));
        clearTimeout(this.expiries.get(server.roomId));
        this.expiries.set(
            server.roomId,
            setTimeout(() => this.remove(server.roomId), PENDING_SERVER_EXPIRY_MS),
        );
        this.emit(PendingServersStoreEvent.Changed);
    }

    /**
     * Stop listing a server as being joined, because it arrived or will not.
     * @param roomId - The server's room id.
     */
    public remove(roomId: string): void {
        if (!this.expiries.has(roomId)) return;
        clearTimeout(this.expiries.get(roomId));
        this.expiries.delete(roomId);
        this.pending = this.pending.filter((s) => s.roomId !== roomId);
        this.emit(PendingServersStoreEvent.Changed);
    }
}
