// Builds the program that opens Aether on Linux and Windows, into native-launcher/, which the Aether package ships as
// resources/native/launcher. See native/aether-launcher.c, native/aether-launcher-windows.c and src/launcher.ts.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(desktop, "native-launcher");

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

if (process.platform === "linux") {
    // It only needs the headers of X11: it finds the libraries itself, and works without them.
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
            path.resolve(desktop, "native/aether-launcher.c"),
            "-ldl",
            "-lm",
            "-o",
            path.resolve(output, "aether-launcher"),
        ],
        { stdio: "inherit" },
    );
} else if (process.platform === "win32") {
    // Clang finds the Visual Studio libraries and Windows SDK by itself.
    execFileSync(
        "clang",
        [
            "-O2",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-D_CRT_SECURE_NO_WARNINGS",
            path.resolve(desktop, "native/aether-launcher-windows.c"),
            "-lbcrypt",
            "-lcrypt32",
            "-ldwmapi",
            "-lgdi32",
            "-luser32",
            // A program with a window, so that no console opens with it.
            "-Wl,/SUBSYSTEM:WINDOWS",
            "-o",
            path.resolve(output, "aether-launcher.exe"),
        ],
        { stdio: "inherit" },
    );
}
