/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { isMusicPlayer, MediaWatcher, playerId, type MprisBus } from "./MediaWatcher.js";

const s = (v: string) => [[{ type: "s", child: [] }], [v]];
const x = (v: number) => [[{ type: "x", child: [] }], [v]];
const as = (v: string[]) => [[{ type: "a", child: [{ type: "s", child: [] }] }], [v]];

function metadata(title: string, artists: string[], lengthUs: number) {
    return [
        [{ type: "a", child: [] }],
        [
            [
                ["xesam:title", s(title)],
                ["xesam:artist", as(artists)],
                ["xesam:album", s("Album")],
                ["mpris:length", x(lengthUs)],
            ],
        ],
    ];
}

function fakeBus(
    players: Record<string, { status: string; title: string; position: number; identity?: string }>,
): MprisBus {
    return {
        invoke(message, callback) {
            if (message.member === "ListNames")
                return callback(null, ["org.freedesktop.Notifications", ...Object.keys(players)]);
            const p = players[message.destination];
            if (message.member === "Get") return callback(null, s(p.identity ?? ""));
            callback(null, [
                ["PlaybackStatus", s(p.status)],
                ["Metadata", metadata(p.title, ["Artist A", "Artist B"], 200_000_000)],
                ["Position", x(p.position)],
            ]);
        },
    };
}

describe("MediaWatcher", () => {
    it("normalises player ids and recognises music players only", () => {
        expect(playerId("org.mpris.MediaPlayer2.spotify")).toBe("spotify");
        expect(playerId("org.mpris.MediaPlayer2.firefox.instance_1_33895")).toBe("firefox");
        expect(isMusicPlayer("spotify")).toBe(true);
        expect(isMusicPlayer("firefox")).toBe(false);
        expect(isMusicPlayer("chromium")).toBe(false);
        expect(isMusicPlayer("mpv")).toBe(false);
    });

    it("reports the playing music track with start and end from position and length", async () => {
        const watcher = new MediaWatcher(
            fakeBus({
                "org.mpris.MediaPlayer2.spotify": {
                    status: "Playing",
                    title: "Mindless Bliss",
                    position: 30_000_000,
                    identity: "Spotify",
                },
                "org.mpris.MediaPlayer2.firefox.instance_1_2": {
                    status: "Playing",
                    title: "Private video",
                    position: 0,
                },
            }),
        );
        expect(await watcher.current(1_000_000)).toEqual({
            player: "spotify",
            playerName: "Spotify",
            title: "Mindless Bliss",
            artist: "Artist A, Artist B",
            album: "Album",
            startedAt: 970_000,
            endsAt: 1_170_000,
        });
    });

    it("reports nothing when music is paused or only a browser plays", async () => {
        const watcher = new MediaWatcher(
            fakeBus({
                "org.mpris.MediaPlayer2.spotify": { status: "Paused", title: "Song", position: 0 },
                "org.mpris.MediaPlayer2.chromium.instance42": { status: "Playing", title: "Video", position: 0 },
            }),
        );
        expect(await watcher.current()).toBeNull();
    });
});
