import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { net } from "electron";
import type { RemotePlayDriverInstallResult } from "shared-types";

/**
 * The virtual controller driver Aether installs on Windows: the last ViGEmBus release, from its official repository.
 * Only a file of exactly this size and hash is ever run.
 */
export const DRIVER_INSTALLER: DriverInstaller = {
    url: "https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe",
    fileName: "ViGEmBus_1.22.0_x64_x86_arm64.exe",
    bytes: 6_278_576,
    sha256: "89220a7865076b342892f98865f3499fb7c4cfd673159e89d352c360fd014c6a",
};

/** A driver installer to download, and what it must be. */
export interface DriverInstaller {
    readonly url: string;
    readonly fileName: string;
    readonly bytes: number;
    readonly sha256: string;
}

/** Shows only its progress, and leaves restarting to the person: Windows asks for administrator approval itself. */
const INSTALLER_ARGS = ["/passive", "/norestart"];

const RESTART_CODES = new Set([3010, 1641]);
/** Cancelled in the installer, or administrator approval refused. */
const CANCELLED_CODES = new Set([1602, 1223]);

/** What installing needs from the system, replaceable in tests. */
export interface DriverInstallDeps {
    download(url: string): Promise<Uint8Array>;
    /** Runs the installer and resolves with its exit code, or null if it could not be started. */
    run(file: string, args: string[]): Promise<number | null>;
}

const systemDeps: DriverInstallDeps = {
    async download(url) {
        const response = await net.fetch(url);
        if (!response.ok) throw new Error(`Download failed with status ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
    },
    run(file, args) {
        return new Promise((resolve) => {
            const installer = spawn(file, args, { stdio: "ignore" });
            installer.on("error", () => resolve(null));
            installer.on("exit", (code) => resolve(code));
        });
    },
};

/** Downloads, checks and runs the driver installer once. */
export async function installDriver(
    deps: DriverInstallDeps = systemDeps,
    installer: DriverInstaller = DRIVER_INSTALLER,
): Promise<RemotePlayDriverInstallResult> {
    let bytes: Uint8Array;
    try {
        bytes = await deps.download(installer.url);
    } catch (error) {
        console.warn("Remote play: could not download the controller driver", error);
        return "failed";
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== installer.bytes || hash !== installer.sha256) {
        console.warn(`Remote play: the controller driver download did not match (${bytes.byteLength} bytes, ${hash})`);
        return "failed";
    }
    const directory = await mkdtemp(path.join(tmpdir(), "aether-driver-"));
    try {
        const file = path.join(directory, installer.fileName);
        await writeFile(file, bytes);
        const code = await deps.run(file, INSTALLER_ARGS);
        if (code === 0) return "installed";
        if (code !== null && RESTART_CODES.has(code)) return "restart";
        if (code !== null && CANCELLED_CODES.has(code)) return "cancelled";
        console.warn(`Remote play: the controller driver installer ended with ${code}`);
        return "failed";
    } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

let running: Promise<RemotePlayDriverInstallResult> | undefined;

/** Installs the driver, joining an install already under way rather than starting a second installer. */
export function installDriverOnce(
    deps?: DriverInstallDeps,
    installer?: DriverInstaller,
): Promise<RemotePlayDriverInstallResult> {
    running ??= installDriver(deps, installer).finally(() => {
        running = undefined;
    });
    return running;
}
