import { parsePlayableLink } from "./WatchTogetherSources";

/**
 * The sites worth offering to watch together, and what the address of something to watch looks like there. Anything
 * can be opened from the call itself; this is what is offered without being asked for, so each one was seen to play in
 * the desktop app. Services with protected video, such as Netflix, are left out because they do not play in it.
 */
const SITES: [hosts: string[], path: RegExp][] = [
    [["clips.twitch.tv"], /^\/[\w-]+/],
    [["twitch.tv"], /^\/(videos\/\d+|\w+\/clip\/[\w-]+)/],
    // Someone's channel, which is what is live there.
    [
        ["twitch.tv"],
        /^\/(?!(directory|downloads|jobs|p|search|settings|store|subscriptions|turbo|wallet)\b)\w{3,25}\/?$/,
    ],
    [
        ["kick.com"],
        /^\/(?!(browse|categories|category|following|search|settings|dashboard)\b)[\w-]{3,30}(\/(videos|clips)\/[\w-]+)?\/?$/,
    ],
    [["dailymotion.com"], /^\/video\/\w+/],
    [["dai.ly"], /^\/\w+/],
    [["streamable.com"], /^\/\w{4,}$/],
    [["tiktok.com"], /^\/(@[^/]+\/(video\/\d+|live)|t\/\w+)/],
    [["vm.tiktok.com", "vt.tiktok.com"], /^\/\w+/],
];

/**
 * What to open in a call to watch what a link leads to, for the links that are worth offering that for.
 *
 * @param url - The link.
 * @param sites - Whether this app can open whole sites, and not only YouTube.
 * @returns nothing for all other links.
 */
export function watchableLink(url: string, sites: boolean): string | undefined {
    if (parsePlayableLink(url)?.source === "youtube") return url;
    if (!sites) return undefined;
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol !== "https:") return undefined;
    const host = hostname.replace(/^(www|m)\./, "");
    if (host === "vimeo.com" || host === "player.vimeo.com") {
        // Its pages ask whether you are a person first; its player does not. The second part is for unlisted videos.
        const video = /^\/(?:video\/|channels\/\w+\/)?(\d+)(?:\/(\w+))?/.exec(pathname);
        const secret = video?.[2] ?? new URL(url).searchParams.get("h");
        return video ? `https://player.vimeo.com/video/${video[1]}${secret ? `?h=${secret}` : ""}` : undefined;
    }
    return SITES.some(([hosts, path]) => hosts.includes(host) && path.test(pathname)) ? url : undefined;
}
