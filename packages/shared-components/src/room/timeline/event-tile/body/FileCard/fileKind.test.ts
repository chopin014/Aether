import { describe, expect, it } from "vitest";

import { fileExtension, fileKind } from "./fileKind";

describe("fileExtension", () => {
    it.each([
        ["report.PDF", "pdf"],
        ["world.tar.gz", "gz"],
        ["Dockerfile", ""],
        [".gitignore", ""],
        ["Notes about v1.2 (final)", ""],
        ["a.verylongending", ""],
    ])("reads %s as %j", (name, extension) => {
        expect(fileExtension(name)).toBe(extension);
    });
});

describe("fileKind", () => {
    it("goes by the extension, then by the type", () => {
        expect(fileKind("a.csv", "application/octet-stream")).toBe("table");
        expect(fileKind("a.mrpack")).toBe("archive");
        expect(fileKind("clip", "video/mp4")).toBe("video");
        expect(fileKind("clip", "application/x-thing")).toBe("other");
        expect(fileKind("clip")).toBe("other");
    });
});
