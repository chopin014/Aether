// The in-page probe both the driver and the profiler install before Aether loads.

/** Runs inside the page before the app: watches the account and records when each milestone was reached. */
export function pageProbe(config) {
    try {
        // A previous run's instance has gone: do not let the app wait out its lock.
        localStorage.removeItem("react_sdk_session_lock_ping");
        localStorage.removeItem("react_sdk_session_lock_claimant");
        localStorage.removeItem("react_sdk_session_lock_owner");
    } catch {
        // No storage yet on the first visit.
    }
    performance.setResourceTimingBufferSize(100000);
    const t = {};
    const at = (key, value) => {
        if (t[key] === undefined) t[key] = Math.round((value ?? performance.now()) * 10) / 10;
    };
    const pending = new Set(config.targets.map((x, i) => i));
    const timer = setInterval(() => {
        if (!t.first_live_response) {
            const sync = performance
                .getEntriesByType("resource")
                .find((e) => /\/(sync)(\?|$)/.test(new URL(e.name).pathname + "?") && e.responseEnd > 0);
            if (sync) at("first_live_response", sync.responseEnd);
        }
        let client = null;
        try {
            client = window.mxMatrixClientPeg?.get() ?? null;
        } catch {
            client = null;
        }
        if (!client) return;
        at("client_available");
        const joined = client.getRooms().filter((r) => r.getMyMembership() === "join").length;
        if (joined >= Math.min(20, config.joined_rooms)) at("rooms_20");
        if (joined >= config.joined_rooms) at("all_rooms");
        for (const i of pending) {
            const target = config.targets[i];
            if (client.getRoom(target.room_id)?.findEventById(target.latest_event_id)) pending.delete(i);
        }
        if (pending.size === 0) at("targets_current");
        if (!t.sentinel_decrypted) {
            const event = client.getRoom(config.sentinel.room_id)?.findEventById(config.sentinel.event_id);
            if (
                event &&
                !event.isDecryptionFailure() &&
                event.getType() === "m.room.message" &&
                event.getContent()?.body === config.sentinel.body
            ) {
                at("sentinel_decrypted");
            }
        }
        const required = ["first_live_response", "all_rooms", "targets_current", "sentinel_decrypted"];
        if (required.every((k) => t[k] !== undefined)) {
            t.done = Math.max(...required.map((k) => t[k]));
            clearInterval(timer);
        }
        window.__spike = { t, joined, missingTargets: [...pending].map((i) => config.targets[i].room_id) };
    }, 10);
}
