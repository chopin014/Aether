/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, type MatrixClient, MatrixError, Visibility } from "matrix-js-sdk/src/matrix";

import { giveServerAddress, publishServer, serverAliasLocalpart } from "./listServer";

const error = (httpStatus: number, errcode: string): MatrixError => new MatrixError({ errcode }, httpStatus);

describe("serverAliasLocalpart", () => {
    it.each([
        ["My Server", "my-server"],
        ["  Café  Société ", "cafe-societe"],
        ["Rock & Metal!!", "rock-metal"],
        ["--a__", "a"],
        ["🎮🎮", undefined],
        ["x".repeat(60), "x".repeat(40)],
        ["a".repeat(39) + " b", "a".repeat(39)],
    ])("makes %j into %j", (name, expected) => {
        expect(serverAliasLocalpart(name)).toBe(expected);
    });
});

describe("giveServerAddress", () => {
    let client: MatrixClient;

    beforeEach(() => {
        client = {
            getDomain: () => "example.org",
            createAlias: vi.fn().mockResolvedValue({}),
            sendStateEvent: vi.fn().mockResolvedValue({}),
        } as unknown as MatrixClient;
    });

    it("uses the server's name and makes the address canonical", async () => {
        await expect(giveServerAddress(client, "!s:example.org", "Night Owls")).resolves.toBe(
            "#night-owls:example.org",
        );
        expect(client.createAlias).toHaveBeenCalledWith("#night-owls:example.org", "!s:example.org");
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!s:example.org",
            EventType.RoomCanonicalAlias,
            { alias: "#night-owls:example.org" },
            "",
        );
    });

    it("adds a suffix when the address is taken", async () => {
        vi.mocked(client.createAlias).mockRejectedValueOnce(error(409, "M_ROOM_IN_USE"));
        const alias = await giveServerAddress(client, "!s:example.org", "Night Owls");
        expect(alias).toMatch(/^#night-owls-[a-z0-9]{4}:example\.org$/);
    });

    it("falls back to a generic name when the name has no usable characters", async () => {
        await expect(giveServerAddress(client, "!s:example.org", "🦉")).resolves.toBe("#server:example.org");
    });

    it("gives up after a few taken addresses or on another error", async () => {
        vi.mocked(client.createAlias).mockRejectedValue(error(409, "M_ROOM_IN_USE"));
        await expect(giveServerAddress(client, "!s:example.org", "A")).resolves.toBeUndefined();
        expect(client.createAlias).toHaveBeenCalledTimes(3);

        vi.mocked(client.createAlias).mockReset().mockRejectedValue(error(403, "M_FORBIDDEN"));
        await expect(giveServerAddress(client, "!s:example.org", "A")).resolves.toBeUndefined();
        expect(client.createAlias).toHaveBeenCalledTimes(1);
    });

    it("keeps the address when it cannot be made canonical", async () => {
        vi.mocked(client.sendStateEvent).mockRejectedValue(new Error("nope"));
        await expect(giveServerAddress(client, "!s:example.org", "A")).resolves.toBe("#a:example.org");
    });

    it("does nothing without a homeserver domain", async () => {
        client = { ...client, getDomain: () => null } as unknown as MatrixClient;
        await expect(giveServerAddress(client, "!s:example.org", "A")).resolves.toBeUndefined();
        expect(client.createAlias).not.toHaveBeenCalled();
    });
});

describe("publishServer", () => {
    let client: MatrixClient;

    beforeEach(() => {
        client = {
            getRoomDirectoryVisibility: vi.fn().mockResolvedValue({ visibility: Visibility.Private }),
            setRoomDirectoryVisibility: vi.fn().mockResolvedValue({}),
        } as unknown as MatrixClient;
    });

    it("trusts a directory entry that is already there", async () => {
        vi.mocked(client.getRoomDirectoryVisibility).mockResolvedValue({ visibility: Visibility.Public });
        await expect(publishServer(client, "!s:x")).resolves.toBe("listed");
        expect(client.setRoomDirectoryVisibility).not.toHaveBeenCalled();
    });

    it("lists a server the homeserver left out at creation", async () => {
        await expect(publishServer(client, "!s:x")).resolves.toBe("listed");
        expect(client.setRoomDirectoryVisibility).toHaveBeenCalledWith("!s:x", Visibility.Public);
    });

    it("reports a homeserver that refuses to list it", async () => {
        vi.mocked(client.setRoomDirectoryVisibility).mockRejectedValue(error(403, "M_UNKNOWN"));
        await expect(publishServer(client, "!s:x")).resolves.toBe("refused");
    });

    it("reports other failures as unknown", async () => {
        vi.mocked(client.setRoomDirectoryVisibility).mockRejectedValue(error(500, "M_UNKNOWN"));
        await expect(publishServer(client, "!s:x")).resolves.toBe("unknown");

        vi.mocked(client.getRoomDirectoryVisibility).mockRejectedValue(new Error("offline"));
        await expect(publishServer(client, "!s:x")).resolves.toBe("unknown");
    });
});
