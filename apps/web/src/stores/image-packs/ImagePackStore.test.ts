/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { MatrixEvent, Room, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { stubClient } from "test-utils";

import { ImagePackStore } from "./ImagePackStore";

const ME = "@me:hs";

function packContent(...shortcodes: string[]): object {
    return {
        images: Object.fromEntries(shortcodes.map((shortcode) => [shortcode, { url: `mxc://hs/${shortcode}` }])),
    };
}

describe("ImagePackStore", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let accountData: Map<string, object>;
    let parents: Record<string, string[]>;
    let store: ImagePackStore;

    const makeRoom = (roomId: string, membership: string = KnownMembership.Join): Room => {
        const room = new Room(roomId, client, ME);
        vi.spyOn(room, "getMyMembership").mockReturnValue(membership);
        rooms.set(roomId, room);
        return room;
    };

    const setPack = (room: Room, type: string, stateKey: string, content: object, ts = 1): void => {
        room.currentState.setStateEvents([
            new MatrixEvent({
                type,
                state_key: stateKey,
                room_id: room.roomId,
                sender: ME,
                origin_server_ts: ts,
                event_id: `$${type}-${stateKey}-${ts}`,
                content,
            }),
        ]);
    };

    const shortcodes = (roomId?: string): string[] =>
        store.getImages(roomId, "emoticon").map(({ image }) => image.shortcode);

    beforeEach(() => {
        client = stubClient();
        rooms = new Map();
        accountData = new Map();
        parents = {};
        vi.spyOn(client, "getRoom").mockImplementation((roomId) => rooms.get(roomId!) ?? null);
        vi.spyOn(client, "getAccountData").mockImplementation((type) => {
            const content = accountData.get(type);
            return content ? new MatrixEvent({ type, content }) : undefined;
        });
        store = new ImagePackStore(() => ({ client, parentSpaceIds: (roomId) => parents[roomId] ?? [] }));
    });

    it("lists the user's own, enabled, room and server packs in that order", () => {
        const channel = makeRoom("!channel:hs");
        const server = makeRoom("!server:hs");
        const outer = makeRoom("!outer:hs");
        const elsewhere = makeRoom("!elsewhere:hs");
        parents["!channel:hs"] = ["!server:hs", "!outer:hs"];
        accountData.set("im.ponies.user_emotes", packContent("mine"));
        accountData.set("m.image_pack.rooms", { rooms: { "!elsewhere:hs": { favourite: {} } } });
        setPack(elsewhere, "m.room.image_pack", "favourite", packContent("enabled"));
        setPack(elsewhere, "m.room.image_pack", "other", packContent("not_enabled"));
        setPack(channel, "m.room.image_pack", "", packContent("channel"));
        setPack(server, "im.ponies.room_emotes", "", packContent("server"));
        setPack(outer, "m.room.image_pack", "", packContent("outer"));

        expect(shortcodes("!channel:hs")).toEqual(["mine", "enabled", "channel", "server", "outer"]);
        // Away from any room only the packs usable everywhere count.
        expect(shortcodes()).toEqual(["mine", "enabled"]);
    });

    it("prefers whichever of the stable and older events is newer", () => {
        const room = makeRoom("!r:hs");
        setPack(room, "m.room.image_pack", "k", packContent("stable"), 5);
        setPack(room, "im.ponies.room_emotes", "k", packContent("older_name_newer_edit"), 9);
        expect(shortcodes("!r:hs")).toEqual(["older_name_newer_edit"]);

        setPack(room, "m.room.image_pack", "k", packContent("stable_newest"), 12);
        expect(shortcodes("!r:hs")).toEqual(["stable_newest"]);
    });

    it("lists a pack once when it is both enabled and in the room's server", () => {
        makeRoom("!channel:hs");
        const server = makeRoom("!server:hs");
        parents["!channel:hs"] = ["!server:hs"];
        accountData.set("im.ponies.emote_rooms", { rooms: { "!server:hs": { "": {} } } });
        setPack(server, "m.room.image_pack", "", packContent("wave"));
        expect(store.getPacks("!channel:hs").map((pack) => pack.id)).toEqual(["!server:hs|"]);
        expect(shortcodes("!channel:hs")).toEqual(["wave"]);
    });

    it("separates emoji from stickers", () => {
        const room = makeRoom("!r:hs");
        setPack(room, "m.room.image_pack", "", {
            images: {
                both: { url: "mxc://hs/both" },
                emoji: { url: "mxc://hs/emoji", usage: ["emoticon"] },
                sticker: { url: "mxc://hs/sticker", usage: ["sticker"] },
            },
        });
        expect(shortcodes("!r:hs")).toEqual(["both", "emoji"]);
        expect(store.getImages("!r:hs", "sticker").map(({ image }) => image.shortcode)).toEqual(["both", "sticker"]);
    });

    it("fetches a pack from a room the user is not in, and says when it arrives", async () => {
        client.getStateEvent = vi.fn(async (roomId: string, type: string, stateKey: string) => {
            if (roomId === "!far:hs" && type === "im.ponies.room_emotes" && stateKey === "k") {
                return packContent("far_away");
            }
            throw new Error("M_NOT_FOUND");
        }) as unknown as MatrixClient["getStateEvent"];
        accountData.set("m.image_pack.rooms", { rooms: { "!far:hs": { k: {} } } });
        const arrived = new Promise<void>((resolve) => store.onRemotePackFetched(resolve));

        expect(shortcodes()).toEqual([]);
        await arrived;
        expect(shortcodes()).toEqual(["far_away"]);
        // The stable name is tried first, then the older one.
        expect(client.getStateEvent).toHaveBeenCalledWith("!far:hs", "m.room.image_pack", "k");
        expect(client.getStateEvent).toHaveBeenCalledTimes(2);
    });

    it("still lists the room's packs when the servers can't be worked out", () => {
        const room = makeRoom("!r:hs");
        setPack(room, "m.room.image_pack", "", packContent("here"));
        store = new ImagePackStore(() => ({
            client,
            parentSpaceIds: () => {
                throw new Error("no space store");
            },
        }));
        expect(shortcodes("!r:hs")).toEqual(["here"]);
    });
});
