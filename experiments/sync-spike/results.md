# matrix-rust-sdk sync spike: results and decision

## Decision: no-go

The gate from the speed plan: go only if (warm start to current is at least 2× faster than Aether after resumable
sliding sync (track S), **or** at least 80% of sync + crypto time leaves the renderer main thread) **and** the crypto
store carries over.

| Condition                                       | Native matrix-rust-sdk (measured here)                                                                                      | WASM matrix-rust-sdk in a worker (not built)                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Crypto store carries over                       | **No.** No IndexedDB → SQLite path exists; a migrator would have to be written (1–2 weeks plus a fenced one-way hand-over). | **Yes.** Same store schema (v107); checked on a real Aether store.              |
| Warm to current ≥ 2× faster than Aether after S | **No, about 1.5–2.2×** depending on whether Aether's UI boot is counted (below).                                            | Not measured; single-threaded WASM over IndexedDB cannot be faster than native. |
| ≥ 80% of sync + crypto off the main thread      | Yes by construction, but moot without the store.                                                                            | Plausible by construction, not measured.                                        |
| Catch-up                                        | **No gain** over Aether after S: 1.36 s vs a ≥ 1.28 s lower bound for Aether after S.                                       | Not measured.                                                                   |

The native engine fails the store condition outright. The WASM engine is the only one that can keep users' devices,
but its speed is unproven, and the main-thread win it would bring is small: sync and crypto are only about 10% of
Aether's renderer main-thread time during a warm start (26% counting the js-sdk's model updates). Track W can move that
work off the main thread inside matrix-js-sdk without rewriting the client. Today's large measured gap, 13× at warm
start, is almost entirely the full-account replay that track S removes.

Nothing in this folder ships. No integration proposal follows.

## Numbers

Same account, same homeserver, 150 ms added to every request, release/production builds, alternating pairs. 20 warm
pairs, 8 catch-up rounds. Machine load average during the runs: about 8 on 16 cores (other builds were running).
p50 / p95, milliseconds unless marked.

### Warm start (restart, no new messages)

| Milestone                               | Rust (native, SQLite) |     Aether today |
| --------------------------------------- | --------------------: | ---------------: |
| SDK started (store open / client start) |             209 / 230 |        622 / 835 |
| First live sync response                |             602 / 815 |      1304 / 1818 |
| 20 rooms present                        |             225 / 331 |      1531 / 2107 |
| All 500 rooms present                   |             225 / 331 |     7948 / 10990 |
| 20 target rooms at their newest event   |             575 / 747 |     7948 / 10990 |
| Sentinel decrypted                      |             591 / 761 |      3966 / 6052 |
| **Done (all of the above)**             |         **602 / 815** | **7948 / 10990** |
| CPU seconds to done, whole process tree |             0.2 / 0.2 |      14.4 / 18.4 |
| Renderer main-thread busy to done (s)   |                     – |       7.4 / 10.4 |
| Peak RSS, whole process tree (MiB)      |               42 / 44 |        908 / 920 |
| Requests / of them sync                 |                13 / 9 |          86 / 22 |
| Downloaded (KiB)                        |                   103 |             4004 |

Paired ratio Aether / Rust for done: median 13.1× (range 3.9–20.8×).

### Catch-up (400 offline messages into the 20 targets, 200 of them encrypted after a key rotation)

| Milestone                             | Rust (native, SQLite) |    Aether today |
| ------------------------------------- | --------------------: | --------------: |
| First live sync response              |           1249 / 1389 |     1283 / 1397 |
| 20 target rooms at their newest event |           1238 / 1378 |     2572 / 2611 |
| New sentinel decrypted                |           1362 / 1499 |     2783 / 2834 |
| All 500 rooms present                 |             229 / 261 |     6744 / 8820 |
| **Done**                              |       **1362 / 1499** | **6744 / 8820** |
| CPU seconds to done                   |             0.4 / 0.6 |     12.6 / 15.3 |
| Peak RSS (MiB)                        |               52 / 53 |       919 / 932 |
| Requests / downloaded KiB             |              11 / 113 |       84 / 4087 |

Paired ratio Aether / Rust: median 5.0× (3.6–6.6×). Every run of both arms reached every milestone; no missing,
duplicate or undecryptable target.

### First sign-in on a new device (one run each, 0 ms added latency, machine heavily loaded)

Both took 38.8 s until all 500 rooms were present. The first full sync is bound by the homeserver, not the client.

## Comparing against Aether after track S

S is not reachable yet (the open stack ends before the flag is added), so "Aether after S" could not be run. A resumed
start still has to boot the app and make at least one round trip, so today's **first live sync response** is a lower
bound for Aether after S: 1.30 s p50 / 1.82 s p95 warm, 1.28 / 1.40 s at catch-up. The sync part of it is already close
to Rust: sync start to first live response is 484 / 572 ms for Aether and 371 / 513 ms for Rust.

- **Rust on its own vs that bound:** warm 0.60 vs ≥ 1.30 s, at most about 2.2×. Catch-up 1.36 vs ≥ 1.28 s, no gain:
  Rust's RoomListService restarts its list at 20 rooms and grows it 100 rooms per round trip on every start, and the
  catch-up start adds a key query and to-device round trips.
- **Rust inside Aether:** the window still needs Aether's UI. The renderer reaches `client_starting` at 622 ms p50
  today; a Rust engine in a utility process could sync in parallel, but the room list then crosses IPC into the
  renderer before it can be shown. That puts "current on screen" at about 0.8–0.9 s at best, roughly 1.5× the bound.
- Because the bound is a lower bound, Aether after S will be somewhat slower than it (S also commits each response
  before acknowledging it). For an integrated Rust engine to be 2× faster, Aether after S would have to take 1.7 s or
  more at p50 for a warm start, 0.4 s above what it already spends today to reach its first live response.

## Where Aether's main-thread time goes

One profiled warm start (`driver/js-profile.mjs`, V8 sampling profile of the renderer main thread, attribution only):

| Category                                        | Share of busy time |
| ----------------------------------------------- | -----------------: |
| Aether UI and app code                          |              19.4% |
| Native work (layout, style, paint, `(program)`) |              17.7% |
| Other libraries                                 |              17.2% |
| js-sdk models and other js-sdk code             |              16.2% |
| React                                           |              14.3% |
| Crypto (WASM bindings + js-sdk glue)            |               5.9% |
| Sync (Aether sliding sync glue, cache, counts)  |               3.1% |
| Sync (js-sdk sliding sync)                      |               0.8% |
| Builtins, GC                                    |               5.5% |

Sync + crypto: 9.8% of 10.7 s busy (26% with the js-sdk model updates). Moving all of it to another thread or process
leaves most of the warm-start main-thread time in place; the replay itself (which S removes) is what keeps the UI code
busy for seconds.

## Crypto store

Full write-up with source references: [day1-crypto-store.md](./day1-crypto-store.md).

- Aether's crypto-wasm 18.9.0 uses `matrix-sdk-crypto` / `matrix-sdk-indexeddb` 0.19.1. matrix-sdk 0.21.0 uses 0.21.0.
  Same IndexedDB crypto schema (version 107), same database names, same key handling.
- `driver/store-carryover.mjs`: a keyed store written by 18.9.0 reopens in the 0.21.0 crates with identical identity
  keys, cross-signing keys, room keys and backup key, and still opens in 18.9.0 afterwards; a wrong key is refused.
- `driver/real-store-check.mjs` on the benchmark's Aether profile ([data/real-store-check.json](./data/real-store-check.json)):
  the 0.21.0 crates opened Aether's own store, its identity keys match the server's record of the device, all 50 room
  keys were there, a real encrypted event from the server decrypted, and the schema stayed at 107. (This profile was
  signed in with an access token, which skips the pickle key, so its store is unencrypted; the keyed path is covered
  by the first test.)
- A WASM matrix-sdk would pass the store in through `StoreConfig::crypto_store(IndexeddbCryptoStore::open_with_key(
  "matrix-js-sdk", key))`; the JS and Rust engines must never run on it at the same time.
- A native matrix-sdk cannot open it; see the write-up for the migration options.

## What an integration would still cost (for the record; not proposed)

- **Client rewrite.** 1,053 non-test files in `apps/web/src` import matrix-js-sdk, and Aether carries a 4,096-line
  patch to it (22 files). Its sliding sync manager and cache, the client-side notification count engine, Space
  roles/state, calls (MatrixRTC, the fast lane), widgets and the timeline all sit on js-sdk models. A Rust engine
  exposes room list and timeline diffs instead, so the UI's data layer would be replaced, not adapted.
- **Process boundary.** Native: a utility process with IPC for every room list, timeline and crypto call, plus sending,
  media and calls. WASM: a worker with the same message boundary, and a large WASM module to load at every start.
- **Store.** Native needs the IndexedDB → SQLite migrator and a one-way fenced hand-over (see the write-up), plus
  store encryption bound to the OS key store as today.
- **Packaging.** The harness binary is 60 MB stripped (22 MB gzipped) per platform before size tuning; each platform
  (Linux glibc floor, macOS universal, Windows) needs its own build in CI.
- **Web.** The browser build would need the WASM path anyway, so two engines or WASM only.
- **Behaviour.** RoomListService resets its list to 20 rooms on every start and grows 100 per round trip; Aether's
  Discord-style lists (per Space, channels, DMs) would need their own list configuration.

## Side findings worth acting on outside this spike

1. **Security:** matrix-rust-sdk 0.21.0 / crypto-wasm 19.3.1 (2026-12-17) fix four critical advisories
   (GHSA-f7mj-mq4w-h54w, GHSA-45gv-27rj-p9hg, GHSA-847h-2gmw-xp5h, GHSA-88h7-52fr-r3r8). Aether pins crypto-wasm
   18.9.0, and the 18.x line's 18.9.2 does not mention them. Whether they affect Aether's crypto-only use was not
   assessed; the store test shows an upgrade to 19.3.1 keeps existing stores.
2. **Own-profile polling:** every Aether start in these runs made 22–49 `GET /profile/<own user>` requests, about one every 200 ms
   while the account loaded.
3. **CORS preflights:** a web build at another origin sends an `OPTIONS` before most sync requests (14 preflights for
   10 sync POSTs in one warm start), adding a round trip each time. Worth checking what the desktop app's origin does.

## Limits of this measurement

- One machine, other builds running (load average about 8 during measured runs, far higher during the first sign-in).
  Pairs alternate order; the median of each arm did not depend on which ran first (Rust 623 vs 599 ms, Aether 8.2 vs
  7.8 s).
- The Rust arm has no UI; the JS arm is the whole app. Both are measured from their own start (process start;
  navigation start), browser launch excluded (p50 120 ms).
- Aether's build is the benchmark build (production mode, not minified). Neither arm's store was encrypted.
- The Rust arm uses matrix-sdk-ui's default room list (one list, timeline limit 1); Aether asks for more per room, so
  Rust downloaded less partly because it asked for less.
- Synapse with in-memory SQLite on loopback; matrix.org will be slower per request, which raises the cost of round
  trips for both arms.
- Not done in the time box: a WASM build of matrix-sdk, a cold start with an emptied cache, a run of Aether after S.
