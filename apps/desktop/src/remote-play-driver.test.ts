import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { DRIVER_INSTALLER, installDriver, installDriverOnce, type DriverInstallDeps } from "./remote-play-driver.js";

vi.mock("electron", () => ({ net: { fetch: vi.fn() } }));

const BYTES = Uint8Array.from([1, 2, 3, 4, 5]);
const INSTALLER = {
    url: "https://example.org/driver.exe",
    fileName: "driver.exe",
    bytes: BYTES.byteLength,
    sha256: createHash("sha256").update(BYTES).digest("hex"),
};

function deps(exitCode: number | null, bytes = BYTES): DriverInstallDeps & { ran: { file: string; args: string[] }[] } {
    const ran: { file: string; args: string[] }[] = [];
    return {
        ran,
        download: vi.fn(async () => bytes),
        run: vi.fn(async (file: string, args: string[]) => {
            // The installer runs from the checked bytes.
            expect(readFileSync(file)).toEqual(Buffer.from(bytes));
            ran.push({ file, args });
            return exitCode;
        }),
    };
}

describe("installDriver", () => {
    it("pins the official ViGEmBus release", () => {
        expect(DRIVER_INSTALLER.url).toMatch(
            /^https:\/\/github\.com\/nefarius\/ViGEmBus\/releases\/download\/v1\.22\.0\//,
        );
        expect(DRIVER_INSTALLER.sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it("runs the checked installer quietly, then removes it", async () => {
        const system = deps(0);
        expect(await installDriver(system, INSTALLER)).toBe("installed");
        expect(system.download).toHaveBeenCalledWith(INSTALLER.url);
        expect(system.ran).toHaveLength(1);
        expect(path.basename(system.ran[0].file)).toBe("driver.exe");
        expect(system.ran[0].args).toEqual(["/passive", "/norestart"]);
        expect(existsSync(path.dirname(system.ran[0].file))).toBe(false);
    });

    it("never runs a download that is not the pinned installer", async () => {
        const changed = deps(0, Uint8Array.from([1, 2, 3, 4, 6]));
        expect(await installDriver(changed, INSTALLER)).toBe("failed");
        expect(changed.run).not.toHaveBeenCalled();
        const longer = deps(0, Uint8Array.from([1, 2, 3, 4, 5, 6]));
        expect(await installDriver(longer, INSTALLER)).toBe("failed");
        expect(longer.run).not.toHaveBeenCalled();
    });

    it("fails when the download does", async () => {
        const system = deps(0);
        vi.mocked(system.download).mockRejectedValueOnce(new Error("offline"));
        expect(await installDriver(system, INSTALLER)).toBe("failed");
        expect(system.run).not.toHaveBeenCalled();
    });

    it("tells a restart, a cancel and a failure apart", async () => {
        expect(await installDriver(deps(3010), INSTALLER)).toBe("restart");
        expect(await installDriver(deps(1602), INSTALLER)).toBe("cancelled");
        expect(await installDriver(deps(1223), INSTALLER)).toBe("cancelled");
        expect(await installDriver(deps(1603), INSTALLER)).toBe("failed");
        expect(await installDriver(deps(null), INSTALLER)).toBe("failed");
    });

    it("joins an install already under way", async () => {
        const system = deps(0);
        let finish!: (code: number) => void;
        vi.mocked(system.run).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
        const first = installDriverOnce(system, INSTALLER);
        const second = installDriverOnce(system, INSTALLER);
        await vi.waitFor(() => expect(finish).toBeDefined());
        finish(0);
        expect(await first).toBe("installed");
        expect(await second).toBe("installed");
        expect(system.run).toHaveBeenCalledOnce();
        // Once done, a new install can start.
        expect(await installDriverOnce(deps(0), INSTALLER)).toBe("installed");
    });
});
