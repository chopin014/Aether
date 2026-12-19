import { beforeEach, describe, expect, it } from "vitest";

import { ComposerKeyBuffer } from "./ComposerKeyBuffer";

describe("ComposerKeyBuffer", () => {
    let buffer: ComposerKeyBuffer;

    beforeEach(() => {
        buffer = new ComposerKeyBuffer();
    });

    it("keeps nothing while no composer is awaited", () => {
        expect(buffer.awaiting).toBe(false);
        expect(buffer.capture("a")).toBe(false);
        expect(buffer.take("!a:server")).toBe("");
    });

    it("keeps the keys typed for the awaited composer, in order, and gives them once", () => {
        buffer.expect("!a:server");
        expect(buffer.awaiting).toBe(true);
        for (const key of "hi there") expect(buffer.capture(key)).toBe(true);
        buffer.stopExpecting("!a:server");
        expect(buffer.awaiting).toBe(false);
        expect(buffer.take("!a:server")).toBe("hi there");
        // Taken: a second composer for the room gets nothing, so no key is typed twice.
        expect(buffer.take("!a:server")).toBe("");
    });

    it("leaves keys that are not characters to their usual handling", () => {
        buffer.expect("!a:server");
        expect(buffer.capture("Dead")).toBe(false);
        expect(buffer.capture("Enter")).toBe(false);
        expect(buffer.capture("Backspace")).toBe(false);
        expect(buffer.take("!a:server")).toBe("");
    });

    it("keeps each room's keys for that room through rapid A→B→A switches", () => {
        // A is opened, and a key typed before its composer appears.
        buffer.expect("!a:server");
        buffer.capture("x");
        // B is opened before A's composer appeared: A's view goes first, then B's comes.
        buffer.stopExpecting("!a:server");
        buffer.expect("!b:server");
        buffer.capture("y");
        // Back to A before B's composer appeared.
        buffer.stopExpecting("!b:server");
        buffer.expect("!a:server");
        buffer.capture("z");
        // A's composer appears: it gets what was typed while A was shown, and nothing typed in B.
        buffer.stopExpecting("!a:server");
        expect(buffer.take("!a:server")).toBe("xz");
        // B's keys wait for B's composer.
        expect(buffer.take("!b:server")).toBe("y");
        expect(buffer.take("!a:server")).toBe("");
    });

    it("does not let a room left late stop the wait for the room opened since", () => {
        buffer.expect("!b:server");
        // A view for another room going away afterwards does not end B's wait.
        buffer.stopExpecting("!a:server");
        expect(buffer.capture("k")).toBe(true);
        expect(buffer.take("!b:server")).toBe("k");
    });

    it("tells a room's composer when another room's composer is awaited", () => {
        expect(buffer.awaitsOtherThan("!a:server")).toBe(false);
        buffer.expect("!b:server");
        expect(buffer.awaitsOtherThan("!a:server")).toBe(true);
        expect(buffer.awaitsOtherThan("!b:server")).toBe(false);
    });

    it("forgets everything on reset", () => {
        buffer.expect("!a:server");
        buffer.capture("q");
        buffer.reset();
        expect(buffer.awaiting).toBe(false);
        expect(buffer.take("!a:server")).toBe("");
    });
});
