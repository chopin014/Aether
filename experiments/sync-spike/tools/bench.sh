#!/usr/bin/env bash
# Paired runs of both arms against the seeded account; one JSON line per run is appended to $OUT.
#
#   tools/bench.sh warm <pairs>        restart each arm with its own stores, alternating which goes first
#   tools/bench.sh catchup <rounds>    per round: 400 messages while both are stopped (200 encrypted after a key
#                                      rotation), then each arm catches up, alternating which goes first
#
# Environment: STATE (seed.json, manifest.json, sessions), BIN (sync-spike binary), PW (Playwright index.mjs),
# APP (Aether's URL), JS_PROFILE, RUST_STORE, OUT, LOCK (shared benchmark lock), LATENCY_MS (proxy delay).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
driver="$here/../driver/driver.mjs"
: "${STATE:?}" "${BIN:?}" "${PW:?}" "${APP:?}" "${JS_PROFILE:?}" "${RUST_STORE:?}" "${OUT:?}"
LOCK="${LOCK:-/dev/null}"
LATENCY_MS="${LATENCY_MS:-150}"
PROXY="${SPIKE_PROXY:-http://127.0.0.1:18761}"

curl -fsS -X POST "$PROXY/__spike/latency?ms=$LATENCY_MS" >/dev/null

record() { # scenario round order json
    local load
    load=$(cut -d' ' -f1 /proc/loadavg)
    python3 -I -c 'import json,sys; r=json.loads(sys.argv[5]); r.update(scenario=sys.argv[1], round=int(sys.argv[2]), order=sys.argv[3], loadavg=float(sys.argv[4]), latency_ms=float(sys.argv[6])); print(json.dumps(r))' \
        "$1" "$2" "$3" "$load" "$4" "$LATENCY_MS" >>"$OUT"
}

run_rust() { # scenario round order
    local json
    json=$(node "$driver" rust --bin "$BIN" --session "$STATE/rust-session.json" --store "$RUST_STORE" \
        --manifest "$STATE/manifest.json" --label "$1") || true
    record "$1" "$2" "$3" "$json"
}

run_js() { # scenario round order
    local json
    json=$(node "$driver" js --playwright "$PW" --app "$APP" --profile "$JS_PROFILE" \
        --manifest "$STATE/manifest.json" --label "$1") || true
    record "$1" "$2" "$3" "$json"
}

pair() { # scenario round
    if (($2 % 2 == 0)); then
        run_rust "$1" "$2" rust-first
        run_js "$1" "$2" rust-first
    else
        run_js "$1" "$2" js-first
        run_rust "$1" "$2" js-first
    fi
}

mode="$1"
count="$2"
exec 9>"$LOCK"
flock 9
for ((i = 0; i < count; i++)); do
    case "$mode" in
    warm)
        pair warm "$i"
        ;;
    catchup)
        prefix="catchup r$i"
        python3 -I "$here/account.py" send-plain --state "$STATE" --count 20 --prefix "$prefix plain" >/dev/null
        "$BIN" send --hs "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["hs"])' "$STATE/seed.json")" \
            --session "$STATE/bot-session.json" --store "$STATE/bot-store" --rooms "$STATE/encrypted_targets.json" \
            --count 20 --prefix "$prefix enc" --rotate >/dev/null
        python3 -I "$here/account.py" manifest --state "$STATE" --sentinel-body "$prefix enc 19" >/dev/null
        pair catchup "$i"
        ;;
    *)
        echo "unknown mode $mode" >&2
        exit 2
        ;;
    esac
done
