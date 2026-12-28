#!/usr/bin/env bash
# Every measured run of the spike under one hold of the shared benchmark lock: warm pairs, catch-up rounds, then one
# attribution profile of the JS arm. Same environment as bench.sh, plus RESULTS (output directory) and WEBAPP (the
# served build's directory, for the profile).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${RESULTS:?}" "${WEBAPP:?}" "${LOCK:?}"
exec 9>"$LOCK"
flock 9
export LOCK=/dev/null
OUT="$RESULTS/warm-150.jsonl" "$here/bench.sh" warm "${WARM_PAIRS:-20}"
OUT="$RESULTS/catchup-150.jsonl" "$here/bench.sh" catchup "${CATCHUP_ROUNDS:-8}"
node "$here/../driver/js-profile.mjs" --playwright "$PW" --app "$APP" --webapp "$WEBAPP" --profile "$JS_PROFILE" \
    --manifest "$STATE/manifest.json" >"$RESULTS/js-profile.json"
