# matrix-rust-sdk sync spike

A time-boxed experiment, not product code: nothing here is built, packaged or shipped with Aether, and the folder is
outside the pnpm workspace. It answers two questions:

1. Would matrix-rust-sdk (SyncService + RoomListService) bring an account up to date much faster than Aether's
   matrix-js-sdk + sliding sync path?
2. Can Aether move to it without every user signing in again, i.e. does the existing crypto store carry over?

Results and the go/no-go: [results.md](./results.md). The crypto store analysis: [day1-crypto-store.md](./day1-crypto-store.md).

## Layout

| Path                          | What it is                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| `Cargo.toml`, `Cargo.lock`    | Standalone crate pinned to matrix-sdk / matrix-sdk-ui 0.21.0 (SQLite stores, native).         |
| `src/main.rs`                 | `login`, `run` (the measured client) and `send` (a second crypto device that sends messages). |
| `tools/seed.py`               | Seeds a test homeserver: 500 rooms (50 encrypted), 15 messages each.                          |
| `tools/account.py`            | Manifest of what "current" means, plain catch-up messages, password logins.                   |
| `tools/latency_proxy.py`      | Reverse proxy that holds each request for a fixed delay and counts requests and bytes.        |
| `tools/bench.sh`              | Alternating pairs of both arms: warm starts, catch-up rounds.                                 |
| `driver/driver.mjs`           | Runs one start of either arm and prints one JSON line.                                        |
| `driver/probe.mjs`            | The in-page probe that watches Aether's client for the same milestones.                       |
| `driver/js-profile.mjs`       | Attribution only: CPU profile of Aether's main thread split by module.                        |
| `driver/store-carryover.mjs`  | Crypto store written by one crypto-wasm build, reopened by another.                           |
| `driver/real-store-check.mjs` | A real Aether session's crypto store opened by the matrix-rust-sdk 0.21 crypto crates.        |
| `data/`                       | Raw JSON lines of every measured run.                                                         |

## Method

- **Homeserver:** Synapse 1.165 in a virtualenv, in-memory SQLite, simplified sliding sync (MSC4186) enabled by
  default, generous rate limits. No containers. Both arms reach it through `tools/latency_proxy.py`, which holds every
  request 150 ms before forwarding it.
- **Account:** `spike`, 500 joined rooms; 450 unencrypted rooms with 15 plain messages each, 50 encrypted rooms with
  15 real `m.room.encrypted` messages each, sent by a second user's matrix-rust-sdk device after both measured devices
  had uploaded their keys. Each arm is its own device of the same account; stores are never shared between arms.
- **Targets:** 20 rooms (10 plain, 10 encrypted) spread over the account. A run counts as **current** when the client
  has (a) had a live sync response, (b) all 500 joined rooms, (c) the newest event of each target room as the server
  has it, and (d) the newest event of the first encrypted target decrypted to its expected text. `done` is the latest of
  these four. Login is excluded.
- **Rust arm:** `sync-spike run`, a release build, `SyncService` with `with_share_pos(true)` (the room list connection
  resumes from its saved position), SQLite state, event cache and crypto stores, no store passphrase. The clock starts
  at process start. Milestones come from the room list state, `Client::joined_rooms` and the event cache.
- **JS arm:** Aether's production web build (`CI_PACKAGE=true`, the program's benchmark build: production mode, not
  minified) served over HTTP, in headless Chromium with a persistent profile, so its IndexedDB stores (sliding sync
  cache, js-sdk store, crypto store) survive between runs as in the desktop app. The clock starts at navigation
  (`performance.timeOrigin`); browser launch is reported separately. Milestones come from a probe installed before the
  app loads, reading `mxMatrixClientPeg.get()` every 10 ms; the first live response is the first completed `/sync`
  request in Resource Timing. Signed in with an access token, so like the Rust arm its crypto store has no passphrase.
- **Warm start:** restart after a clean stop (3 s after `done`, so batched cache writes land), no new messages.
- **Catch-up:** with both arms stopped, `bot` sends 20 messages into each of the 20 targets (200 encrypted after
  discarding the outbound room key, 200 plain), then each arm starts and must reach the new newest events and decrypt
  the new sentinel.
- **Pairs:** each round runs both arms back to back, alternating which goes first. Runs hold the shared benchmark lock
  so no other benchmark on the machine overlaps them; the load average at each run is recorded, because other builds
  were running on the machine.
- **Resource numbers:** CPU seconds and peak RSS summed over the arm's whole process tree (`/proc`, sampled every
  50 ms); for the browser that includes the browser, GPU, network and renderer processes. Renderer main-thread time is
  Chromium's `TaskDuration` metric at `done`. Requests and bytes come from the proxy (response bytes include headers;
  CORS preflights count as requests).

## Reproduce

```sh
# Homeserver and proxy (own ports, own units), then seed (about 8 minutes)
python -m synapse.app.homeserver -c homeserver.yaml        # in-memory sqlite, port 18760
python tools/latency_proxy.py --listen 18761 --upstream 18760 --latency-ms 150
python3 -I tools/seed.py --hs http://127.0.0.1:18760 --secret <shared secret> --out $STATE

# Devices: the two measured ones, then the sender
python3 -I tools/account.py login --state $STATE --device-id RUSTDEVICE > $STATE/rust-session.json
python3 -I tools/account.py login --state $STATE --device-id JSDEVICE > $STATE/js-session.json
cargo build --release
target/release/sync-spike login --hs http://127.0.0.1:18760 --user bot --password spike-password \
    --device-id BOTSENDER --out $STATE/bot-session.json
# First start of each arm uploads its device keys (driver.mjs rust ..., driver.mjs js ... --login-token <token>)
target/release/sync-spike send --hs http://127.0.0.1:18760 --session $STATE/bot-session.json \
    --store $STATE/bot-store --rooms $STATE/encrypted_rooms.json --count 15 --prefix "enc seed"
python3 -I tools/account.py manifest --state $STATE --sentinel-body "enc seed 14"

# Measured runs
STATE=... BIN=... PW=... APP=... JS_PROFILE=... RUST_STORE=... OUT=data/warm-150.jsonl tools/bench.sh warm 20
STATE=... ... OUT=data/catchup-150.jsonl tools/bench.sh catchup 8
```
