/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";

/**
 * Text that keeps a room out of the matrixrooms.info crawler when it appears anywhere in the room's topic.
 */
export const CRAWLER_NOINDEX_TAG = "(MRS-noindex:true-MRS)";

/** The matrixrooms.info API, which indexes public rooms across the federation. */
const CRAWLER_API = "https://api.matrixrooms.info";

/** Whether a topic asks the crawler to leave the room out. */
export function hasCrawlerNoIndex(topic: string | undefined): boolean {
    return !!topic?.includes(CRAWLER_NOINDEX_TAG);
}

/**
 * Adds or removes the crawler's opt-out tag in a topic and leaves the rest of the text as it was.
 *
 * The tag is added at the end, after a space. Removing it also drops the space next to it, and a line that held
 * nothing but the tag.
 */
export function withCrawlerNoIndex(topic: string, hidden: boolean): string {
    if (hidden) {
        if (hasCrawlerNoIndex(topic)) return topic;
        const text = topic.trimEnd();
        return text ? `${text} ${CRAWLER_NOINDEX_TAG}` : CRAWLER_NOINDEX_TAG;
    }
    if (!hasCrawlerNoIndex(topic)) return topic;
    const lines = topic.split("\n").flatMap((line) => {
        if (!line.includes(CRAWLER_NOINDEX_TAG)) return [line];
        const rest = line
            .split(CRAWLER_NOINDEX_TAG)
            .map((part) => part.trim())
            .filter(Boolean)
            .join(" ");
        return rest ? [rest] : [];
    });
    return lines.join("\n").trimEnd();
}

/** The topic text people read, without the crawler's opt-out tag. */
export function topicWithoutCrawlerTag(topic: string | undefined): string {
    return topic ? withCrawlerNoIndex(topic, false).trim() : "";
}

/**
 * Asks matrixrooms.info to crawl a homeserver's public directory again, so newly listed servers show up sooner.
 * Returns whether the crawler accepted the request. It needs no account, and limits how often each address may ask.
 */
export async function askCrawlerToDiscover(serverName: string): Promise<boolean> {
    try {
        const response = await fetch(`${CRAWLER_API}/discover/${encodeURIComponent(serverName)}`, { method: "POST" });
        if (!response.ok) logger.warn(`The crawler refused to look at ${serverName}: HTTP ${response.status}`);
        return response.ok;
    } catch (error) {
        logger.warn("Could not reach the crawler", error);
        return false;
    }
}
