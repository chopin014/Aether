import { parsePlayableLink } from "../activities/watch-together/WatchTogetherSources";
import { watchableLink } from "../activities/watch-together/watchableLinks";
import { isOnSite, type LinkPreview } from "./LinkPreview";

/**
 * The address of a site's own player for the video that a link leads to, which starts by itself. Only for sites whose
 * player was seen to work inside the app.
 *
 * @returns nothing when the video can only be watched on its site.
 */
export function videoPlayerAddress(url: string, { video }: LinkPreview): string | undefined {
    const link = parsePlayableLink(url);
    if (link?.source === "youtube") {
        // This address sets no cookies until it plays.
        const params = new URLSearchParams({ autoplay: "1", playsinline: "1", rel: "0" });
        if (link.start) params.set("start", String(link.start));
        return `https://www.youtube-nocookie.com/embed/${link.ref}?${params}`;
    }
    if (isOnSite(url, ["vimeo.com"])) {
        const player = watchableLink(url, true);
        if (!player) return undefined;
        const address = new URL(player);
        address.searchParams.set("autoplay", "1");
        address.searchParams.set("dnt", "1");
        return address.href;
    }
    const { pathname } = new URL(url);
    if (isOnSite(url, ["streamable.com"])) {
        const id = /^\/(\w{3,})\/?$/.exec(pathname)?.[1];
        return video && id ? `https://streamable.com/e/${id}?autoplay=1` : undefined;
    }
    if (isOnSite(url, ["x.com", "twitter.com"])) {
        const id = /\/status\/(\d+)/.exec(pathname)?.[1];
        // With a width it is only the video, without the post around it. The desktop app starts it.
        return video && id
            ? `https://platform.twitter.com/embed/Tweet.html?${new URLSearchParams({ id, maxWidth: "1920", theme: "dark", dnt: "true" })}`
            : undefined;
    }
}
