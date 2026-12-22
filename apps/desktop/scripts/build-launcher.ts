// Builds the program that opens Aether on Linux, into native-launcher/, which the Aether package ships as
// resources/native/launcher. See native/aether-launcher.c and src/launcher.ts.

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
}
