import { type LinkPreviewFetchKind, type LinkPreviewFetchResult } from "shared-types";

import { parsePlayableLink } from "../activities/watch-together/WatchTogetherSources";
import { isOnSite, previewDescription, previewTitle } from "./LinkPreview";
import { type PageDescription, type PagePicture } from "./readPage";

/** Gets something from a site. */
export type LinkPreviewFetch = (url: string, kind: LinkPreviewFetchKind) => Promise<LinkPreviewFetchResult>;

/**
 * Where to read a page from, for sites that say more about it somewhere else.
 */
export function pageAddress(address: string): string {
    const url = new URL(address);
    // The old pages have the picture of a post, the new ones only an icon.
    if (isOnSite(address, ["reddit.com"]) && /\/comments\//.test(url.pathname)) url.hostname = "old.reddit.com";
    return url.href;
}

/**
 * Reads the description of a page from a service that its site has for that, for sites whose pages say nothing.
 *
 * @returns nothing for all other sites.
 */
export async function readFromService(url: string, fetch: LinkPreviewFetch): Promise<PageDescription | undefined> {
    const json = async (address: string): Promise<Record<string, unknown> | undefined> => {
        const { status, body } = await fetch(address, "json");
        if (status !== 200) return undefined;
        const answer = JSON.parse(new TextDecoder().decode(body));
        return answer && typeof answer === "object" ? answer : undefined;
    };
    const { origin, pathname } = new URL(url);

    const link = parsePlayableLink(url);
    if (link?.source === "youtube") {
        const watch = `https://www.youtube.com/watch?v=${link.ref}`;
        const video = await json(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`);
        const picture = (name: string): string => `https://i.ytimg.com/vi/${link.ref}/${name}.jpg`;
        const pictures: PagePicture[] = [
            // Only there for videos in high definition.
            { url: picture("maxresdefault") },
            // This one is there for all videos, in an old shape with bars.
            { url: picture("hqdefault"), shape: 16 / 9 },
        ];
        // Shorts can also have one in their own shape.
        if (pathname.startsWith("/shorts/")) pictures.unshift({ url: picture("oardefault") });
        return (
            video && {
                title: previewTitle(video.title),
                author: previewTitle(video.author_name),
                video: true,
                pictures,
                icons: ["https://www.youtube.com/s/desktop/cbd40da5/img/favicon_144x144.png", `${origin}/favicon.ico`],
            }
        );
    }

    if (isOnSite(url, ["soundcloud.com"]) && pathname.length > 1) {
        const sound = await json(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`);
        const picture = typeof sound?.thumbnail_url === "string" ? sound.thumbnail_url : undefined;
        return (
            sound && {
                title: previewTitle(sound.title),
                author: previewTitle(sound.author_name),
                pictures: picture ? [{ url: picture }] : [],
                icons: ["https://a-v2.sndcdn.com/assets/images/sc-icons/ios-a62dfc8fe7.png", `${origin}/favicon.ico`],
            }
        );
    }

    const npm = isOnSite(url, ["npmjs.com"]) && /^\/package\/((?:@[\w.-]+\/)?[\w.-]+)/.exec(pathname);
    if (npm) {
        const found = await json(`https://registry.npmjs.org/${npm[1].replace("/", "%2f")}/latest`);
        return (
            found && {
                title: previewTitle(`${npm[1]} ${typeof found.version === "string" ? found.version : ""}`),
                description: previewDescription(found.description),
                pictures: [],
                icons: ["https://static-production.npmjs.com/b0f1a8318363185cc2ea6a40ac23eeb2.png"],
            }
        );
    }

    const question = isOnSite(url, ["stackoverflow.com"]) && /^\/(?:questions|q)\/(\d+)/.exec(pathname);
    if (question) {
        const found = await json(`https://api.stackexchange.com/2.3/questions/${question[1]}?site=stackoverflow`);
        const item = Array.isArray(found?.items) ? found.items[0] : undefined;
        return (
            item && {
                title: decodeText(previewTitle(item.title)),
                author: decodeText(previewTitle(item.owner?.display_name)),
                pictures: [],
                icons: ["https://cdn.sstatic.net/Sites/stackoverflow/Img/apple-touch-icon.png"],
            }
        );
    }
}

function decodeText(text: string | undefined): string | undefined {
    if (!text) return undefined;
    return new DOMParser().parseFromString(text, "text/html").body.textContent ?? undefined;
}

/**
 * Puts what some sites write into one line back into its parts, so that the card says who posted what.
 */
export function tidyDescription(url: string, page: PageDescription): PageDescription {
    const { title = "", description } = page;
    if (isOnSite(url, ["instagram.com"])) {
        // Somebody on Instagram: "What they wrote"
        const post = /^(.+?) (?:\S+ )?Instagram: ["“](.+?)["”]?$/.exec(title);
        if (post) return { ...page, title: withoutLastWord(post[1], title), description: post[2], author: undefined };
        // Somebody (@somebody) • Instagram photos and videos
        const profile = /^(.+\(@[\w.]+\)) •/.exec(title);
        if (profile) return { ...page, title: profile[1] };
    }
    if (isOnSite(url, ["threads.net", "threads.com"])) {
        const post = /^(.+\(@[\w.]+\))/.exec(title);
        if (post) return { ...page, title: post[1] };
    }
    if (isOnSite(url, ["x.com", "twitter.com"])) {
        // Somebody (@somebody) on X
        const post = /^(.+\(@\w+\)) \S+ (?:X|Twitter)$/.exec(title);
        if (post) return { ...page, title: post[1] };
    }
    if (isOnSite(url, ["twitch.tv"]) && page.video) {
        // Name of the clip - somebody on Twitch
        const clip = /^(.+) - (\S+) \S+ Twitch$/.exec(title);
        if (clip) return { ...page, title: clip[1], author: clip[2], description: undefined };
    }
    if (isOnSite(url, ["tiktok.com"])) {
        // Watch the full video now! TikTok · Somebody
        const video = /TikTok · (.+)$/.exec(title);
        if (video) {
            return {
                ...page,
                title: description ?? video[1],
                description: undefined,
                author: description ? video[1] : undefined,
                // It is a square with the video in the middle and a blur at its sides.
                pictures: page.pictures.map((picture) => ({ ...picture, shape: 9 / 16 })),
            };
        }
    }
    return page;
}

/** In some languages the word before the site's name comes after the person's, as in "Somebody on Instagram". */
function withoutLastWord(name: string, title: string): string {
    return title.startsWith(`${name} Instagram`) ? name.replace(/ \S+$/, "") : name;
}
