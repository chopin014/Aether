#!/usr/bin/env node
/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// Downloads the game list used for activity detection into game-index/, where electron-builder packages it.
// Set AETHER_GAME_INDEX_URL and AETHER_GAME_INDEX_SHA256 in the build environment; without a URL the build ships no
// list (any earlier one is removed) and detection relies on launcher environments and store files only. The checksum is required with a URL, so a
// changed file at that address can never end up in a release.

import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";

const LIST = "game-index/detect-index.json.gz";

const url = process.env.AETHER_GAME_INDEX_URL;
if (!url) {
    // A list left by an earlier build would otherwise be packaged without being checked for this one.
    await rm(LIST, { force: true });
    console.log("AETHER_GAME_INDEX_URL is not set; building without a game list.");
    process.exit(0);
}

const expected = process.env.AETHER_GAME_INDEX_SHA256?.trim().toLowerCase();
if (!expected || !/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error("AETHER_GAME_INDEX_SHA256 must be set to the list's SHA-256 when AETHER_GAME_INDEX_URL is set");
}

const response = await fetch(url);
if (!response.ok) throw new Error(`Game list download failed: ${response.status} ${response.statusText}`);
const data = Buffer.from(await response.arrayBuffer());
const actual = createHash("sha256").update(data).digest("hex");
if (expected !== actual) throw new Error(`Game list checksum mismatch: expected ${expected}, got ${actual}`);
// Gzip magic bytes: the app reads the list as detect-index.json.gz.
if (data[0] !== 0x1f || data[1] !== 0x8b) throw new Error("Game list is not gzip data");
await mkdir("game-index", { recursive: true });
await writeFile(LIST, data);
console.log(`Game list saved (${(data.length / 1e6).toFixed(1)} MB, sha256 ${actual}).`);
