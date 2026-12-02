/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Where the media drivers of an app version are kept outside the AppImage.
 *
 * @param root - the folder holding every version's drivers
 * @param version - the app version
 */
export function mediaDriverDirectory(root: string, version: string): string {
    return path.join(root, version.replace(/[^\w.+-]/g, "_"));
}

/**
 * Copy the bundled VA-API drivers out of the AppImage, for a relaunched app to load. The AppImage's mount belongs to
 * the instance that started the relaunch and goes away with it, so a driver loaded from there would fault once it
 * does. Each file is written beside its target and renamed into place, so a driver that a running app has loaded is
 * never changed under it. Other versions' copies are removed.
 *
 * @param source - the bundled driver folder
 * @param target - the folder to copy the drivers to, from {@link mediaDriverDirectory}
 */
export function installMediaDrivers(source: string, target: string): void {
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(source)) {
        const from = path.join(source, name);
        const to = path.join(target, name);
        const size = statSync(from).size;
        try {
            if (statSync(to).size === size) continue;
        } catch {
            // Not copied yet.
        }
        const staging = `${to}.${process.pid}.tmp`;
        copyFileSync(from, staging);
        renameSync(staging, to);
    }

    const root = path.dirname(target);
    for (const name of readdirSync(root)) {
        const other = path.join(root, name);
        if (other === target) continue;
        try {
            rmSync(other, { recursive: true, force: true });
        } catch {
            // An old copy that cannot be removed now is removed by a later start.
        }
    }
}
