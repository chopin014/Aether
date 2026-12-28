import { afterEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { directSharePerson } from "./people";
import { getMergedPresence } from "../presence/useMergedPresence";
import { roleAppearance } from "../roles/useRoleAppearance";

vi.mock("../presence/useMergedPresence", () => ({ getMergedPresence: vi.fn() }));
vi.mock("../roles/useRoleAppearance", () => ({ roleAppearance: vi.fn() }));

const client = {
    getRoom: () => ({
        getMember: (userId: string) =>
            userId === "@ana:x" ? { name: "Ana", getMxcAvatarUrl: () => "mxc://x/avatar" } : null,
    }),
    getUser: (userId: string) => (userId === "@bia:x" ? { displayName: "Bia" } : null),
    mxcUrlToHttp: (mxc: string) => `https://${mxc.slice(6)}`,
} as unknown as MatrixClient;

const person = (userId = "@ana:x"): ReturnType<typeof directSharePerson> =>
    directSharePerson(client, "!room:x", userId);

describe("directSharePerson", () => {
    afterEach(() => {
        vi.resetAllMocks();
    });

    it("shows someone as the room does, and by what is left once they have gone", () => {
        expect(person()).toMatchObject({ id: "@ana:x", name: "Ana", avatarUrl: "https://x/avatar" });
        expect(person("@bia:x")).toMatchObject({ name: "Bia", avatarUrl: undefined });
        expect(person("@caio:x")).toMatchObject({ name: "@caio:x" });
    });

    it("uses the colour of their role, or their usual one", () => {
        expect(person().colour).toMatch(/^var\(--cpd-color-text-decorative-\d\)$/);
        vi.mocked(roleAppearance).mockReturnValue({ colours: { primary: "#ff8800" } } as never);
        expect(person().colour).toBe("#ff8800");
        vi.mocked(roleAppearance).mockImplementation(() => {
            throw new Error("bad roles");
        });
        expect(person().colour).toMatch(/^var\(/);
    });

    it("only calls someone offline when something says so", () => {
        expect(person().presence).toBe("unknown");
        vi.mocked(getMergedPresence).mockReturnValue({ state: "idle", source: "server" } as never);
        expect(person().presence).toBe("online");
        vi.mocked(getMergedPresence).mockReturnValue({ state: "offline", source: "server" } as never);
        expect(person().presence).toBe("offline");
        // Seen doing nothing for a while: they may well be there.
        vi.mocked(getMergedPresence).mockReturnValue({ state: "offline", source: "activity" } as never);
        expect(person().presence).toBe("unknown");
    });
});
