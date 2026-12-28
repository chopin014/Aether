import { findLinksInString } from "@element-hq/web-shared-components";

import { linkPreviewable } from "../utils/UrlUtils";

/** Code and quotes are about a link rather than sharing it. */
const SKIPPED_TAGS = new Set(["PRE", "CODE", "BLOCKQUOTE"]);

/** The links of a drawn message that can have a preview, in the order they are in. */
export function findLinks(element: Element): string[] {
    const links = new Set<string>();
    const visit = (node: Element): void => {
        if (SKIPPED_TAGS.has(node.tagName)) return;
        if (node.tagName === "A") {
            const href = node.getAttribute("href");
            if (href && linkPreviewable(href) && !isBareDomain(node, href)) links.add(href);
            return;
        }
        for (const child of node.children) visit(child);
    };
    visit(element);
    return [...links];
}

/** Whether a link is just the name of a site in a sentence, which people do not always mean as a link. */
function isBareDomain(node: Element, href: string): boolean {
    const text = node.textContent?.trim().toLowerCase() ?? "";
    return !text.includes("/") && text.startsWith(new URL(href).host.toLowerCase());
}

/** Text inside backticks, which is shown as it is. */
const CODE = /```[\s\S]*?(```|$)|`[^`\n]*`/g;

/**
 * The links in what is being written that can have a preview.
 *
 * @param finished - Only those that were surely typed to the end, as something comes after them.
 */
export function findLinksInText(text: string, finished = false): string[] {
    const found = findLinksInString(text.replace(CODE, (code) => " ".repeat(code.length)))
        // Without a protocol it is not in the message the way the link will be.
        .filter(({ type, value, href, end }) => type === "url" && value === href && !(finished && end === text.length))
        .map(({ href }) => href)
        .filter((href) => linkPreviewable(href) && new URL(href).hostname.includes("."));
    return [...new Set(found)];
}

/** The text of formatted text that is being written, where links are found as in any other text. */
export function textOfHtml(html: string): string {
    const { body } = new DOMParser().parseFromString(html.replace(/<br\b[^>]*>|<\/(p|li|div)>/gi, "$&\n"), "text/html");
    // Whatever is in code is shown as it is.
    for (const code of body.querySelectorAll("code, pre")) code.remove();
    return body.textContent ?? "";
}
