// Builds the helper that makes remote play's virtual controllers, into native-pad/, which the Aether package ships
// as resources/native/remote-play. Linux (uinput) and Windows (ViGEmBus); other systems report that controllers are
// unavailable.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(desktop, "native-pad");

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

if (process.platform === "linux") {
    const binary = path.resolve(output, "aether-pad");
    let x11: string[] = [];
    try {
        x11 = [
            "-DAETHER_PAD_X11",
            ...execFileSync("pkg-config", ["--cflags", "x11", "xfixes", "xrandr"], {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
            })
                .trim()
                .split(/\s+/)
                .filter(Boolean),
            "-ldl",
        ];
    } catch {
        // The keyboard, relative mouse and controllers still work without X11 development libraries.
    }
    execFileSync(
        "cc",
        [
            "-O2",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-fstack-protector-strong",
            "-D_FORTIFY_SOURCE=2",
            "-pie",
            "-fPIE",
            "-Wl,-z,relro,-z,now",
            path.resolve(desktop, "native/aether-pad.c"),
            ...x11,
            "-o",
            binary,
        ],
        { stdio: "inherit" },
    );
    chmodSync(binary, 0o755);
} else if (process.platform === "win32") {
    // Clang finds the Visual Studio libraries and Windows SDK by itself.
    const native = path.resolve(desktop, "native");
    execFileSync(
        "clang",
        [
            "-O2",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-I",
            path.resolve(native, "vigem/include"),
            path.resolve(native, "aether-pad-windows.c"),
            "-lsetupapi",
            "-ldwmapi",
            "-lgdi32",
            "-luser32",
            "-o",
            path.resolve(output, "aether-pad.exe"),
        ],
        { stdio: "inherit" },
    );
}
