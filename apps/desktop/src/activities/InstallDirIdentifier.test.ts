/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InstallDirIdentifier, parseVdf } from "./InstallDirIdentifier.js";

describe("parseVdf", () => {
    it("reads nested KeyValues blocks with escapes", () => {
        const vdf = parseVdf('"AppState"\n{\n\t"appid"\t\t"427520"\n\t"name"\t\t"Fac\\"torio"\n\t"x" { "y" "1" }\n}\n');
        expect(vdf).toEqual({ AppState: { appid: "427520", name: 'Fac"torio', x: { y: "1" } } });
    });
});

describe("InstallDirIdentifier", () => {
    let root: string;
    beforeEach(async () => {
        root = await mkdtemp(path.join(tmpdir(), "aether-install-"));
    });
    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it("maps a Steam install folder to its app through the library's manifest", async () => {
        const steamapps = path.join(root, "SteamLibrary", "steamapps");
        await mkdir(path.join(steamapps, "common", "Factorio", "bin", "x64"), { recursive: true });
        await writeFile(
            path.join(steamapps, "appmanifest_427520.acf"),
            '"AppState" { "appid" "427520" "name" "Factorio" "installdir" "Factorio" }',
        );
        const id = new InstallDirIdentifier();
        const match = await id.identify(path.join(steamapps, "common", "Factorio", "bin", "x64", "factorio"));
        expect(match).toMatchObject({ store: { distributor: "steam", id: "427520" }, name: "Factorio" });
    });

    it("picks up a Steam game installed after the library was first read", async () => {
        const steamapps = path.join(root, "steamapps");
        await mkdir(path.join(steamapps, "common", "New", "bin"), { recursive: true });
        const id = new InstallDirIdentifier();
        expect(await id.identify(path.join(steamapps, "common", "New", "bin", "new"))).toBeNull();
        await writeFile(path.join(steamapps, "appmanifest_5.acf"), '"AppState" { "appid" "5" "installdir" "New" }');
        id.forget();
        expect((await id.identify(path.join(steamapps, "common", "New", "bin", "new")))?.store.id).toBe("5");
    });

    it("reads GOG and Epic markers above the executable, also for Wine-style backslash paths", async () => {
        const gog = path.join(root, "GOG Games", "Hades");
        await mkdir(path.join(gog, "x64"), { recursive: true });
        await writeFile(
            path.join(gog, "goggame-1243094495.info"),
            JSON.stringify({ gameId: "1243094495", name: "Hades" }),
        );
        const epic = path.join(root, "Epic", "RocketLeague");
        await mkdir(path.join(epic, ".egstore"), { recursive: true });
        await mkdir(path.join(epic, "Binaries", "Win64"), { recursive: true });
        await writeFile(
            path.join(epic, ".egstore", "ABC.mancpn"),
            JSON.stringify({ CatalogNamespace: "9773aa1aa54f4f7b80e44bef04986cea", AppName: "Sugar" }),
        );
        const id = new InstallDirIdentifier();
        expect(await id.identify(path.join(gog, "x64", "Hades.exe").replace(/\//g, "\\"))).toMatchObject({
            store: { distributor: "gog", id: "1243094495" },
            name: "Hades",
        });
        expect(await id.identify(path.join(epic, "Binaries", "Win64", "RocketLeague.exe"))).toMatchObject({
            store: { distributor: "epic", id: "9773aa1aa54f4f7b80e44bef04986cea" },
        });
    });

    it("reads Xbox package family names from WindowsApps paths and XboxGames manifests", async () => {
        const id = new InstallDirIdentifier();
        expect(
            await id.identify(
                "C:/Program Files/WindowsApps/Microsoft.MinecraftUWP_1.21.0.0_x64__8wekyb3d8bbwe/Minecraft.Windows.exe",
            ),
        ).toMatchObject({ store: { distributor: "xbox_pfn", id: "microsoft.minecraftuwp_8wekyb3d8bbwe" } });
        const content = path.join(root, "XboxGames", "Halo", "Content");
        await mkdir(content, { recursive: true });
        await writeFile(
            path.join(content, "appxmanifest.xml"),
            '<Package><Identity Name="Microsoft.Chelan" Publisher="CN=x"/><Properties><DisplayName>Halo</DisplayName></Properties></Package>',
        );
        expect(await id.identify(path.join(content, "halo.exe"))).toMatchObject({
            store: { distributor: "xbox_pfn", id: "Microsoft.Chelan" },
            name: "Halo",
        });
    });

    it("returns null when nothing identifies the folder", async () => {
        await mkdir(path.join(root, "bin"), { recursive: true });
        expect(await new InstallDirIdentifier().identify(path.join(root, "bin", "tool"))).toBeNull();
    });
});
