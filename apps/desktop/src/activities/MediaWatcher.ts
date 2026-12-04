/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** What a music player is playing, from MPRIS. */
export interface MediaActivity {
    /** MPRIS bus name suffix, such as `spotify`. */
    player: string;
    /** Player name for display, such as "Spotify". */
    playerName: string;
    title: string;
    artist?: string;
    album?: string;
    /** When the track started, derived from the current position (ms since the epoch). */
    startedAt: number;
    /** When the track ends at the current position (ms since the epoch), when the length is known. */
    endsAt?: number;
}

/**
 * Music players shared by default. Browsers and video players also speak MPRIS, but their titles and URLs reveal
 * which sites and files someone is looking at, so they are never shared unless the user opts in.
 */
const MUSIC_PLAYERS = [
    "spotify",
    "rhythmbox",
    "lollypop",
    "elisa",
    "strawberry",
    "clementine",
    "amarok",
    "audacious",
    "deadbeef",
    "quodlibet",
    "cider",
    "tidal-hifi",
    "tidal_hifi",
    "youtubemusic",
    "youtube-music",
    "feishin",
    "sublimemusic",
    "amberol",
    "gapless",
    "g4music",
    "cmus",
    "mpd",
    "cantata",
    "harmonoid",
    "tauon",
    "fooyin",
    "psst",
    "spot",
    "nuclear",
    "kew",
];

/** The subset of a dbus-native bus the watcher uses. */
export interface MprisBus {
    invoke(
        message: {
            destination: string;
            path: string;
            interface: string;
            member: string;
            signature?: string;
            body?: unknown[];
        },
        callback: (error: unknown, result: unknown) => void,
    ): void;
}

/** dbus-native decodes a variant as `[signature tree, [value]]`. */
function variant(value: unknown): unknown {
    return Array.isArray(value) && value.length === 2 && Array.isArray(value[1]) ? value[1][0] : value;
}

/** Turn dbus-native's `[[key, variant], …]` into a plain object. */
export function dict(raw: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!Array.isArray(raw)) return out;
    for (const entry of raw) {
        if (Array.isArray(entry) && typeof entry[0] === "string") out[entry[0]] = variant(entry[1]);
    }
    return out;
}

/** The player id from its bus name (`org.mpris.MediaPlayer2.spotify` → `spotify`, instance suffixes removed). */
export function playerId(busName: string): string {
    return busName
        .slice("org.mpris.MediaPlayer2.".length)
        .replace(/\.instance_?\d+(_\d+)?$/, "")
        .replace(/\.instance\d+$/, "")
        .toLowerCase();
}

export function isMusicPlayer(id: string): boolean {
    return MUSIC_PLAYERS.some((name) => id === name || id.startsWith(`${name}.`) || id.startsWith(`${name}-`));
}

/** Build the activity from a player's properties, or null when it is not playing a titled track. */
export function toMediaActivity(
    id: string,
    playerName: string,
    props: Record<string, unknown>,
    now: number,
): MediaActivity | null {
    if (props.PlaybackStatus !== "Playing") return null;
    const meta = dict(props.Metadata);
    const title = typeof meta["xesam:title"] === "string" ? meta["xesam:title"].trim() : "";
    if (!title) return null;
    const artists = Array.isArray(meta["xesam:artist"])
        ? (meta["xesam:artist"] as unknown[]).filter((a) => typeof a === "string")
        : [];
    const album = typeof meta["xesam:album"] === "string" && meta["xesam:album"] ? meta["xesam:album"] : undefined;
    const position = typeof props.Position === "number" ? props.Position / 1000 : 0;
    const length = typeof meta["mpris:length"] === "number" ? meta["mpris:length"] / 1000 : undefined;
    const startedAt = Math.round(now - position);
    return {
        player: id,
        playerName,
        title: title.slice(0, 128),
        ...(artists.length ? { artist: artists.join(", ").slice(0, 128) } : {}),
        ...(album ? { album: album.slice(0, 128) } : {}),
        startedAt,
        ...(length && length > position ? { endsAt: Math.round(startedAt + length) } : {}),
    };
}

/**
 * Reads what music players are playing over MPRIS (Linux). Polls with the detector, so there is one clock and no
 * D-Bus signal plumbing; only known music players are read.
 */
export class MediaWatcher {
    private readonly names = new Map<string, string>();

    public constructor(private readonly bus: MprisBus) {}

    /** The playing track, preferring the one that started most recently; null when nothing is playing. */
    public async current(now = Date.now()): Promise<MediaActivity | null> {
        const busNames = ((await this.call(
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "ListNames",
        )) ?? []) as string[];
        const playing: MediaActivity[] = [];
        for (const busName of busNames) {
            if (!busName.startsWith("org.mpris.MediaPlayer2.")) continue;
            const id = playerId(busName);
            if (!isMusicPlayer(id)) continue;
            const props = dict(
                await this.call(busName, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "GetAll", "s", [
                    "org.mpris.MediaPlayer2.Player",
                ]),
            );
            const activity = toMediaActivity(id, await this.playerName(busName, id), props, now);
            if (activity) playing.push(activity);
        }
        playing.sort((a, b) => b.startedAt - a.startedAt);
        return playing[0] ?? null;
    }

    private async playerName(busName: string, id: string): Promise<string> {
        let name = this.names.get(busName);
        if (name === undefined) {
            const identity = variant(
                await this.call(busName, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "Get", "ss", [
                    "org.mpris.MediaPlayer2",
                    "Identity",
                ]),
            );
            name = typeof identity === "string" && identity ? identity : id.charAt(0).toUpperCase() + id.slice(1);
            this.names.set(busName, name);
        }
        return name;
    }

    private call(
        destination: string,
        path: string,
        iface: string,
        member: string,
        signature?: string,
        body?: unknown[],
    ): Promise<unknown> {
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(undefined), 2000);
            this.bus.invoke(
                { destination, path, interface: iface, member, ...(signature ? { signature, body } : {}) },
                (error, result) => {
                    clearTimeout(timer);
                    resolve(error ? undefined : result);
                },
            );
        });
    }
}
