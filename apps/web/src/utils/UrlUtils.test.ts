/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect } from "vitest";

import { abbreviateUrl, linkPreviewable, parseUrl, unabbreviateUrl } from "./UrlUtils";

describe("abbreviateUrl", () => {
    it("should return empty string if passed falsey", () => {
        expect(abbreviateUrl(undefined)).toEqual("");
    });

    it("should abbreviate to host if empty pathname", () => {
        expect(abbreviateUrl("https://foo/")).toEqual("foo");
    });

    it("should not abbreviate if has path parts", () => {
        expect(abbreviateUrl("https://foo/path/parts")).toEqual("https://foo/path/parts");
    });
});

describe("unabbreviateUrl", () => {
    it("should return empty string if passed falsey", () => {
        expect(unabbreviateUrl(undefined)).toEqual("");
    });

    it("should prepend https to input if it lacks it", () => {
        expect(unabbreviateUrl("element.io")).toEqual("https://element.io");
    });

    it("should not prepend https to input if it has it", () => {
        expect(unabbreviateUrl("https://element.io")).toEqual("https://element.io");
    });
});

describe("parseUrl", () => {
    it("should not throw on no proto", () => {
        expect(() => parseUrl("test")).not.toThrow();
    });
});

describe("linkPreviewable", () => {
    it("should accept an http(s) url", () => {
        expect(linkPreviewable("https://example.org/page")).toBe(true);
        expect(linkPreviewable("http://example.org/page")).toBe(true);
    });

    it("should reject an empty string", () => {
        expect(linkPreviewable("")).toBe(false);
    });

    it("should reject something that is not a url", () => {
        expect(linkPreviewable("example.org")).toBe(false);
    });

    it("should reject a non-http protocol", () => {
        expect(linkPreviewable("mailto:someone@example.org")).toBe(false);
    });

    // Previewing a permalink would ask the server about a room the user is already in.
    it("should reject a matrix permalink", () => {
        expect(linkPreviewable("https://matrix.to/#/@alice:example.org")).toBe(false);
    });
});
