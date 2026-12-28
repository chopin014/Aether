import { describe, expect, it, vi } from "vitest";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { joinRoomOnce } from "./joinRoomOnce";

function makeClient(): MatrixClient {
    return { joinRoom: vi.fn() } as unknown as MatrixClient;
}

describe("joinRoomOnce", () => {
    it("sends one join for the same room while it is under way, keeping the first request's options", async () => {
        const client = makeClient();
        const room = { roomId: "!a" } as Room;
        const { promise, resolve } = Promise.withResolvers<Room>();
        vi.mocked(client.joinRoom).mockReturnValue(promise);

        const first = joinRoomOnce(client, "!a", { viaServers: ["x"] });
        const second = joinRoomOnce(client, "!a");
        resolve(room);

        await expect(first).resolves.toBe(room);
        await expect(second).resolves.toBe(room);
        expect(client.joinRoom).toHaveBeenCalledTimes(1);
        expect(client.joinRoom).toHaveBeenCalledWith("!a", { viaServers: ["x"] });
    });

    it("joins again once the earlier join is over, failed or not", async () => {
        const client = makeClient();
        vi.mocked(client.joinRoom).mockRejectedValueOnce(new Error("offline"));
        await expect(joinRoomOnce(client, "!a")).rejects.toThrow("offline");

        vi.mocked(client.joinRoom).mockResolvedValueOnce({ roomId: "!a" } as Room);
        await expect(joinRoomOnce(client, "!a")).resolves.toEqual({ roomId: "!a" });
        expect(client.joinRoom).toHaveBeenCalledTimes(2);
    });

    it("keeps joins of different rooms and different clients apart", async () => {
        const client = makeClient();
        const other = makeClient();
        vi.mocked(client.joinRoom).mockResolvedValue({} as Room);
        vi.mocked(other.joinRoom).mockResolvedValue({} as Room);

        await Promise.all([joinRoomOnce(client, "!a"), joinRoomOnce(client, "!b"), joinRoomOnce(other, "!a")]);

        expect(client.joinRoom).toHaveBeenCalledTimes(2);
        expect(other.joinRoom).toHaveBeenCalledTimes(1);
    });
});
