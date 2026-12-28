import { type IJoinRoomOpts, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

/** Joins still waiting for the homeserver, per client, by the room id or alias they were asked for. */
const joinsInFlight = new WeakMap<MatrixClient, Map<string, Promise<Room>>>();

/**
 * Join a room, sharing a join of the same room already waiting for the homeserver instead of sending another. Several
 * parts of the app can join one room at once: opening a server joins its first channel in the background while the
 * server's channel list may also open that channel, and a second join would count against the homeserver's join
 * allowance for nothing. A shared join keeps the options of the request that started it.
 * @param client - The client to join with.
 * @param roomIdOrAlias - The room's id or an alias of it.
 * @param opts - Passed to {@link MatrixClient.joinRoom} when this starts the join.
 * @returns The joined room, as {@link MatrixClient.joinRoom} returns it.
 */
export function joinRoomOnce(client: MatrixClient, roomIdOrAlias: string, opts?: IJoinRoomOpts): Promise<Room> {
    let joins = joinsInFlight.get(client);
    if (!joins) {
        joins = new Map();
        joinsInFlight.set(client, joins);
    }
    const running = joins.get(roomIdOrAlias);
    if (running) return running;
    const join = client.joinRoom(roomIdOrAlias, opts).finally(() => {
        if (joins.get(roomIdOrAlias) === join) joins.delete(roomIdOrAlias);
    });
    joins.set(roomIdOrAlias, join);
    return join;
}
