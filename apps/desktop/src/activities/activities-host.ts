/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// The game detection process, started by setupActivities.ts with utilityProcess.fork. It owns process scanning, the
// game list, the Rich Presence pipe and the music watcher, so none of that work or memory sits in the main process.

import { ActivitiesService, type ActivitiesPlatform } from "./ActivitiesService.js";
import { GameIndex } from "./GameIndex.js";
import { LinuxProcessScanner } from "./LinuxProcessScanner.js";
import { MacProcessScanner } from "./MacProcessScanner.js";
import { MediaWatcher, type MprisBus } from "./MediaWatcher.js";
import type { ActivitiesHostRequest, ActivitiesHostResponse } from "./protocol.js";
import { RichPresenceServer } from "./RichPresenceServer.js";
import { createKoffiWin32Api, WindowsProcessScanner } from "./WindowsProcessScanner.js";

const indexPath = process.argv[2] || undefined;
const post = (message: ActivitiesHostResponse): void => process.parentPort.postMessage(message);

let mediaWatcher: MediaWatcher | undefined;
const platform: ActivitiesPlatform = {
    platform: process.platform,
    wayland:
        process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY),
    async createScanner() {
        if (process.platform === "win32") return new WindowsProcessScanner(await createKoffiWin32Api());
        if (process.platform === "darwin") return new MacProcessScanner();
        return new LinuxProcessScanner();
    },
    loadIndex: async () => (indexPath ? GameIndex.load(indexPath) : undefined),
    async startRichPresence(onActivity) {
        const server = new RichPresenceServer({ onActivity });
        await server.start().catch((e) => console.warn("Rich Presence pipe unavailable", e));
        if (server.paths.length === 0) return undefined;
        return () => server.stop();
    },
    ...(process.platform === "linux"
        ? {
              async readMedia() {
                  if (!mediaWatcher) {
                      const { default: dbus } = await import("@homebridge/dbus-native");
                      // The maintained dbus-native fork's published types omit sessionBus.
                      mediaWatcher = new MediaWatcher((dbus as unknown as { sessionBus: () => MprisBus }).sessionBus());
                  }
                  return mediaWatcher.current();
              },
          }
        : {}),
};

const service = new ActivitiesService(platform, (state) => post({ type: "state", state }));

process.parentPort.on("message", ({ data }: { data: ActivitiesHostRequest }) => {
    if (data.type === "configure") {
        void service.configure(data.config);
    } else if (data.type === "search") {
        void service
            .search(data.query, data.limit)
            .then((results) => post({ type: "search-result", id: data.id, results }))
            .catch(() => post({ type: "search-result", id: data.id, results: [] }));
    }
});
