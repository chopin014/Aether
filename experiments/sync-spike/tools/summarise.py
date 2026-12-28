"""Summarises the JSON lines bench.sh writes: p50/p95 per arm and scenario for the milestones and resource numbers.

    python3 -I summarise.py data/warm-150.jsonl [data/catchup-150.jsonl ...]
"""

import json
import statistics
import sys


def pct(values, p):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    k = (len(values) - 1) * p / 100
    lo, hi = int(k), min(int(k) + 1, len(values) - 1)
    return round(values[lo] + (values[hi] - values[lo]) * (k - lo), 1)


def rust_row(r):
    m = r.get("milestones") or {}
    n = r.get("network") or {}
    return {
        "done": m.get("done_ms"),
        "first_live_response": m.get("first_live_response_ms"),
        "rooms_20": m.get("rooms_20_ms"),
        "all_rooms": m.get("all_rooms_ms"),
        "targets_current": m.get("targets_current_ms"),
        "sentinel_decrypted": m.get("sentinel_decrypted_ms"),
        "sdk_started": m.get("store_ready_ms"),
        "cpu_s": r.get("cpu_s_at_done"),
        "peak_rss_mib": r.get("peak_rss_sampled_mib"),
        "requests": n.get("requests"),
        "sync_requests": n.get("sync_requests"),
        "kib_down": round(n.get("bytes_down", 0) / 1024, 1) if n else None,
    }


def js_row(r):
    m = r.get("milestones") or {}
    marks = r.get("startup_marks") or {}
    n = r.get("network") or {}
    return {
        "done": m.get("done"),
        "first_live_response": m.get("first_live_response"),
        "rooms_20": m.get("rooms_20"),
        "all_rooms": m.get("all_rooms"),
        "targets_current": m.get("targets_current"),
        "sentinel_decrypted": m.get("sentinel_decrypted"),
        "sdk_started": marks.get("client_starting"),
        "sync_starting": marks.get("sync_starting"),
        "chats_shown": marks.get("chats_shown"),
        "cpu_s": r.get("cpu_s_at_done_all_processes"),
        "main_thread_s": r.get("renderer_main_thread_task_s"),
        "peak_rss_mib": r.get("peak_rss_sampled_mib"),
        "requests": n.get("requests"),
        "sync_requests": n.get("sync_requests"),
        "kib_down": round(n.get("bytes_down", 0) / 1024, 1) if n else None,
        "browser_launch_ms": r.get("browser_launch_ms"),
    }


def main():
    rows = []
    for path in sys.argv[1:]:
        with open(path) as f:
            rows += [json.loads(line) for line in f if line.strip()]
    groups = {}
    for r in rows:
        if "arm" not in r:
            continue
        row = rust_row(r) if r["arm"] == "rust" else js_row(r)
        row["not_current"] = row["done"] is None
        row["loadavg"] = r.get("loadavg")
        groups.setdefault((r["scenario"], r["arm"]), []).append(row)
    out = {}
    for (scenario, arm), items in sorted(groups.items()):
        keys = [k for k in items[0] if k not in ("not_current",)]
        out[f"{scenario}/{arm}"] = {
            "runs": len(items),
            "not_current": sum(i["not_current"] for i in items),
            **{k: {"p50": pct([i.get(k) for i in items], 50), "p95": pct([i.get(k) for i in items], 95)} for k in keys},
        }
    # Paired ratio of `done`, JS over Rust, per round.
    for scenario in sorted({s for s, _ in groups}):
        rust = {r["round"]: r for r in rows if r.get("scenario") == scenario and r.get("arm") == "rust"}
        js = {r["round"]: r for r in rows if r.get("scenario") == scenario and r.get("arm") == "js"}
        ratios = []
        for k in sorted(set(rust) & set(js)):
            a = (rust[k].get("milestones") or {}).get("done_ms")
            b = (js[k].get("milestones") or {}).get("done")
            if a and b:
                ratios.append(b / a)
        if ratios:
            out[f"{scenario}/js_over_rust_done"] = {
                "pairs": len(ratios),
                "median": round(statistics.median(ratios), 2),
                "min": round(min(ratios), 2),
                "max": round(max(ratios), 2),
            }
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
