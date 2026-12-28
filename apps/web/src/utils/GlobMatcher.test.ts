// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConditionKind, type IPushRule, type MatrixEvent, Room } from "matrix-js-sdk/src/matrix";
import { PushProcessor } from "matrix-js-sdk/src/pushprocessor";
import { type GlobAlignment, GlobMatcher, globToRegexp } from "matrix-js-sdk/src/utils";
import { createTestClient, mkMessage } from "test-utils";

/** A glob a regular expression would try for ages against text that nearly matches. */
const SLOW_GLOB = "a*".repeat(20) + "b";

describe("GlobMatcher", () => {
    it.each<[string, GlobAlignment, string, boolean]>([
        ["*", "whole", "", true],
        ["*.example.org", "whole", "matrix.example.org", true],
        ["*.example.org", "whole", "matrix.example.org.evil", false],
        ["example.org", "whole", "example-org", false],
        ["a?c", "whole", "abc", true],
        ["a?c", "whole", "a?c", true],
        ["a?c", "whole", "ac", false],
        ["a*?c", "whole", "ac", false],
        ["a*?c", "whole", "abbc", true],
        ["a**c", "whole", "abc", true],
        ["he*o", "words", "say hello!", true],
        ["he*o", "words", "say shello", false],
        ["he*o", "words", "say hellos", false],
        ["he*o", "words", "hey you, hello there", true],
        ["he*o", "words", "he\nllo", false],
        ["he*", "words", "the", false],
        ["he", "words", "the he!", true],
        ["b*d", "anywhere", "abcde", true],
        ["b*d", "anywhere", "adcba", false],
        ["bc", "anywhere", "abcde", true],
    ])("matches %j on %s against %j: %s", (glob, align, text, matches) => {
        expect(new GlobMatcher(glob, align).test(text)).toBe(matches);
    });

    it("heeds case unless told not to", () => {
        expect(new GlobMatcher("He*", "whole").test("hello")).toBe(false);
        expect(new GlobMatcher("He*", "whole", true).test("hELLO")).toBe(true);
        // A capital sigma is ς at the end of a lower case word.
        expect(new GlobMatcher("*σ*", "words", true).test("ΟΣ")).toBe(true);
    });

    it("ignores case as a regular expression does, for every character", () => {
        const wrong: string[] = [];
        for (let code = 0; code < 0x10000; code++) {
            const char = String.fromCharCode(code);
            if ("*?\n\r\u2028\u2029".includes(char)) continue;
            for (const other of new Set([char.toLowerCase(), char.toUpperCase()])) {
                const expected = new RegExp("^" + globToRegexp(char) + ".*$", "i").test(other);
                if (new GlobMatcher(char + "*", "whole", true).test(other) !== expected) wrong.push(char + other);
            }
        }
        expect(wrong).toEqual([]);
    });

    it("agrees with a regular expression on every short text", () => {
        // Every text of up to four of these characters.
        const all = (chars: string): string[] => {
            const texts = [""];
            for (let length = 0, from = 0; length < 4; length++) {
                const to = texts.length;
                for (; from < to; from++) texts.push(...[...chars].map((char) => texts[from] + char));
            }
            return texts;
        };
        const affixes = { whole: ["^", "$"], words: ["(?:^|\\W)", "(?:\\W|$)"], anywhere: ["", ""] };
        const texts = all("ab \n");
        const wrong: string[] = [];
        for (const glob of all("a*? ")) {
            for (const align of ["whole", "words", "anywhere"] as const) {
                const matcher = new GlobMatcher(glob, align);
                const regexp = new RegExp(affixes[align][0] + globToRegexp(glob) + affixes[align][1]);
                for (const text of texts) {
                    if (matcher.test(text) !== regexp.test(text)) wrong.push(JSON.stringify([glob, align, text]));
                }
            }
        }
        expect(wrong).toEqual([]);
    });

    it("answers at once for a glob that nearly matches in many ways", () => {
        expect(new GlobMatcher(SLOW_GLOB).test("a".repeat(48) + "c")).toBe(false);
        expect(new GlobMatcher(SLOW_GLOB, "words").test("a ".repeat(5000))).toBe(false);
    });

    it("matches nothing with an overlong glob", () => {
        expect(new GlobMatcher("a".repeat(255) + "*").test("a".repeat(300))).toBe(false);
    });

    it("decides push rules", () => {
        const rule = (pattern: string): IPushRule => ({
            rule_id: "rule",
            actions: [],
            conditions: [{ kind: ConditionKind.EventMatch, key: "content.body", pattern }],
            default: false,
            enabled: true,
        });
        const client = createTestClient();
        const message = (msg: string): MatrixEvent =>
            mkMessage({ room: "!room:example.org", user: "@alice:example.org", msg, event: true });
        const processor = new PushProcessor(client);
        expect(processor.ruleMatchesEvent(rule(SLOW_GLOB), message("a".repeat(48) + "c"))).toBe(false);
        expect(processor.ruleMatchesEvent(rule("CAKE"), message("Some cake?"))).toBe(true);
        expect(processor.ruleMatchesEvent(rule("c?k*s"), message("Some cupCAKES?"))).toBe(false);
        expect(processor.ruleMatchesEvent(rule("c?ke*"), message("Some Cakes?"))).toBe(true);
    });
});

describe("message retention", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("waits for a message that expires after longer than a timer can take", async () => {
        const client = createTestClient();
        const lifetime = 60 * 24 * 60 * 60 * 1000;
        Object.assign(client, {
            _unstable_shouldApplyMessageRetention: true,
            store: { ...client.store, removeEventsFromRoom: vi.fn().mockResolvedValue(undefined) },
            retentionPolicyService: {
                on: vi.fn(),
                getCached: () => ({ policies: { "*": { max_lifetime: lifetime } } }),
            },
        });
        const room = new Room("!room:example.org", client, "@me:example.org");
        // The policy takes effect once the room is made.
        await vi.advanceTimersByTimeAsync(0);
        const event = mkMessage({ room: room.roomId, user: "@me:example.org", msg: "hi", event: true, ts: Date.now() });
        const timers = vi.spyOn(globalThis, "setTimeout");
        await room.addLiveEvents([event], { addToState: false });
        // A timer set for too long would run again at once, over and over.
        await vi.advanceTimersByTimeAsync(1000);
        expect(timers.mock.calls.length).toBeLessThan(5);

        await vi.advanceTimersByTimeAsync(lifetime - 2000);
        expect(event.isRedacted()).toBe(false);
        await vi.advanceTimersByTimeAsync(2000);
        expect(event.isRedacted()).toBe(true);
    });
});
