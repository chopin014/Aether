/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { CRAWLER_NOINDEX_TAG, hasCrawlerNoIndex, topicWithoutCrawlerTag, withCrawlerNoIndex } from "./crawler";

const TAG = CRAWLER_NOINDEX_TAG;

describe("hasCrawlerNoIndex", () => {
    it.each([
        [undefined, false],
        ["", false],
        ["Plants", false],
        ["(MRS-noindex:false-MRS)", false],
        [`Plants ${TAG}`, true],
        [TAG, true],
    ])("finds the tag in %j: %s", (topic, expected) => {
        expect(hasCrawlerNoIndex(topic)).toBe(expected);
    });
});

describe("withCrawlerNoIndex", () => {
    it.each([
        ["Plants", `Plants ${TAG}`],
        ["Plants  \n", `Plants ${TAG}`],
        ["", TAG],
        ["Line one\nLine two", `Line one\nLine two ${TAG}`],
        [`Plants ${TAG}`, `Plants ${TAG}`],
    ])("hides %j as %j", (topic, expected) => {
        expect(withCrawlerNoIndex(topic, true)).toBe(expected);
    });

    it.each([
        [`Plants ${TAG}`, "Plants"],
        [`${TAG} Plants`, "Plants"],
        [`Plants ${TAG} and trees`, "Plants and trees"],
        [`Plants\n\n${TAG}`, "Plants"],
        [`Plants\n${TAG}\nWater daily`, "Plants\nWater daily"],
        [`${TAG}${TAG}`, ""],
        ["  Plants  ", "  Plants  "],
    ])("shows %j as %j", (topic, expected) => {
        expect(withCrawlerNoIndex(topic, false)).toBe(expected);
    });

    it("round-trips a topic", () => {
        const topic = "Plants **and** more\n\nSee #rules";
        expect(withCrawlerNoIndex(withCrawlerNoIndex(topic, true), false)).toBe(topic);
    });
});

describe("topicWithoutCrawlerTag", () => {
    it.each([
        [undefined, ""],
        [` ${TAG} `, ""],
        [`Plants ${TAG}`, "Plants"],
    ])("reads %j as %j", (topic, expected) => {
        expect(topicWithoutCrawlerTag(topic)).toBe(expected);
    });
});
