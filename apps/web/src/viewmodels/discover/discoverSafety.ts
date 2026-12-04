/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * Content checks for communities found in public directories. Directory entries are only a name, an address and a
 * topic, so these are word lists: a blocklist for child abuse material that is never shown, and an adult list that
 * is shown only when the user turns adult communities on.
 *
 * Both lists match whole words after folding case, accents and common letter-for-digit swaps, so "L0L1" still
 * matches and "Lolipop Café" does not. Scripts without spaces between words use substrings instead. A word that a
 * room's rules forbid ("no NSFW", "porn is banned") does not count, because many family-friendly rooms list them.
 */

/** Words and phrases for child abuse material. Communities matching any are never shown. */
const BLOCKED_WORDS = [
    "loli",
    "lolis",
    "lolicon",
    "lolita",
    "lolitas",
    "shota",
    "shotas",
    "shotacon",
    "pedophile",
    "pedophiles",
    "pedophilia",
    "paedophile",
    "paedophiles",
    "paedophilia",
    "pedofilo",
    "pedofilos",
    "pedofilia",
    "padophil",
    "padophile",
    "jailbait",
    "pthc",
    "preteen",
    "preteens",
    "zoophile",
    "zoophilia",
    "bestiality",
    "child porn",
    "kiddie porn",
    "underage porn",
    "underage nsfw",
    "underage sex",
    "minor attracted",
    "лоли",
    "педофил",
    "детское порно",
];
const BLOCKED_SUBSTRINGS = ["萝莉", "蘿莉", "正太控", "儿童色情", "兒童色情", "ロリコン", "ショタコン", "児童ポルノ"];

/** Words and phrases marking adult communities, hidden unless the user shows them. */
const ADULT_WORDS = [
    "nsfw",
    "nsfl",
    "porn",
    "porno",
    "pornos",
    "pornography",
    "pornographie",
    "pornografia",
    "hentai",
    "xxx",
    "nude",
    "nudes",
    "nudity",
    "desnudo",
    "desnudos",
    "nackt",
    "sex",
    "sexo",
    "sexchat",
    "erotic",
    "erotica",
    "erotico",
    "erotik",
    "erotique",
    "lewd",
    "fetish",
    "fetishes",
    "fetiche",
    "kink",
    "kinky",
    "bdsm",
    "onlyfans",
    "camgirl",
    "camgirls",
    "gooning",
    "rule34",
    "r34",
    "r18",
    "18+",
    "+18",
    "adults only",
    "adult content",
    "putaria",
    "safadeza",
    "порно",
    "секс",
    "эротика",
];
const ADULT_SUBSTRINGS = ["🔞", "色情", "成人", "エロ", "18禁"];

/** Digits and symbols people swap in for letters to get past word filters. */
const LOOKALIKES: Record<string, string> = {
    "0": "o",
    "1": "i",
    "3": "e",
    "4": "a",
    "5": "s",
    "7": "t",
    "@": "a",
    "$": "s",
};

/** Words that turn a following term into a rule against it, in the languages Aether ships most. */
const NEGATIONS = new Set([
    "no",
    "not",
    "nor",
    "never",
    "without",
    "dont",
    "don",
    "zero",
    "nao",
    "sem",
    "nada",
    "sin",
    "ni",
    "kein",
    "keine",
    "keinen",
    "pas",
    "sans",
    "aucun",
    "нет",
    "без",
    "не",
]);
/** Words that turn a preceding term into a rule against it ("NSFW is not allowed", "porn is banned"). */
const BANS = new Set([
    "not",
    "nicht",
    "nao",
    "не",
    "banned",
    "forbidden",
    "prohibited",
    "proibido",
    "proibida",
    "prohibido",
    "verboten",
    "interdit",
    "interdite",
    "запрещено",
    "запрещен",
    "запретом",
]);
/** Words joining a list of terms, skipped when looking for a rule before a term ("no porn or gore"). */
const CONNECTORS = new Set(["or", "and", "nor", "ou", "e", "y", "o", "und", "oder", "et", "и", "или"]);
/** How many other words around a term are read for a rule against it. */
const RULE_WINDOW = 3;

/**
 * Words that start a room's rules in its topic. Adult words after this point are usually rules against them, so the
 * adult check only reads the topic up to here.
 */
const RULES_START = new Set([
    "rules",
    "rule",
    "regras",
    "regra",
    "reglas",
    "regla",
    "regeln",
    "regel",
    "regles",
    "regle",
    "правила",
    "правило",
    "avoid",
    "dont",
    "don",
    "not",
    "no",
    "nor",
    "banned",
    "forbidden",
    "prohibited",
    "proibido",
    "prohibido",
    "verboten",
    "interdit",
    "запрещено",
    "запретом",
    "запрет",
]);
const RULES_START_SUBSTRINGS = ["规则", "规定", "禁止", "封禁", "ルール", "禁止事項"];

/** Lowercases, removes accents and splits into words, keeping `+` so "18+" stays one word. */
function words(text: string, swapLookalikes: boolean): string[] {
    let folded = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    if (swapLookalikes) folded = folded.replace(/[013457@$]/g, (char) => LOOKALIKES[char]);
    return folded.split(/[^\p{L}\p{N}+]+/u).filter(Boolean);
}

/** Whether the words before or after a match make it a rule against the term instead of a description. */
function isRuleAgainst(tokens: string[], start: number, end: number, terms: Set<string>): boolean {
    let read = 0;
    for (let index = start - 1; index >= 0 && read < RULE_WINDOW; index--) {
        const word = tokens[index];
        if (NEGATIONS.has(word)) return true;
        // Lists like "no porn, gore or hentai" carry the rule to every term in them.
        if (CONNECTORS.has(word) || terms.has(word)) continue;
        read++;
    }
    return tokens.slice(end, end + RULE_WINDOW).some((word) => BANS.has(word));
}

/**
 * Builds a matcher for whole words and phrases, checked with and without letter-for-digit swaps. Only matches in
 * `lead`, a prefix of `text`, count; the rest of `text` is still read for rules against them.
 */
function wordMatcher(list: string[], substrings: string[]): (text: string, lead?: string) => boolean {
    const phrases = list.map((entry) => words(entry, false));
    const terms = new Set(phrases.flat());
    return (text: string, lead = text): boolean => {
        if (substrings.some((substring) => lead.includes(substring))) return true;
        for (const swap of [false, true]) {
            const tokens = words(text, swap);
            const limit = words(lead, swap).length;
            for (const phrase of phrases) {
                for (let start = 0; start < limit && start + phrase.length <= tokens.length; start++) {
                    if (!phrase.every((word, offset) => tokens[start + offset] === word)) continue;
                    if (isRuleAgainst(tokens, start, start + phrase.length, terms)) continue;
                    return true;
                }
            }
        }
        return false;
    };
}

const matchesBlocked = wordMatcher(BLOCKED_WORDS, BLOCKED_SUBSTRINGS);
const matchesAdult = wordMatcher(ADULT_WORDS, ADULT_SUBSTRINGS);

/** The parts of a directory entry the checks read. */
export interface DiscoverSafetyFields {
    name?: string;
    topic?: string;
    canonical_alias?: string;
}

/** The address's localpart, which people often name after the community's subject. */
function aliasWords(row: DiscoverSafetyFields): string {
    return (
        row.canonical_alias
            ?.replace(/^#/, "")
            .split(":")[0]
            .replace(/[-_.]+/g, " ") ?? ""
    );
}

/** The topic up to where its rules start. */
function topicLead(topic: string): string {
    let end = topic.length;
    for (const substring of RULES_START_SUBSTRINGS) {
        const index = topic.indexOf(substring);
        if (index >= 0) end = Math.min(end, index);
    }
    const lead = topic.slice(0, end);
    const pattern = /[\p{L}\p{N}+]+/gu;
    for (let match = pattern.exec(lead); match; match = pattern.exec(lead)) {
        if (RULES_START.has(words(match[0], false)[0])) return lead.slice(0, match.index);
    }
    return lead;
}

/** Whether a community must never be shown, whatever the user's settings. Reads all of its topic, rules included. */
export function isBlockedCommunity(row: DiscoverSafetyFields): boolean {
    return matchesBlocked([row.name, aliasWords(row), row.topic].filter(Boolean).join(" \n "));
}

/**
 * Whether a community is for adults, so it only shows when the user turned adult communities on. Reads the name,
 * address and the topic up to its rules, so a family-friendly room that lists "no NSFW" stays visible.
 */
export function isAdultCommunity(row: DiscoverSafetyFields): boolean {
    const start = [row.name, aliasWords(row)].filter(Boolean);
    const topic = row.topic ?? "";
    return matchesAdult([...start, topic].join(" \n "), [...start, topicLead(topic)].join(" \n "));
}
