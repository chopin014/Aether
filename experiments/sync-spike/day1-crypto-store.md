# Day 1: can a matrix-rust-sdk build reuse Aether's crypto store?

Short answer: **yes for a WASM build that uses IndexedDB; no for a native build without new migration code.**

## What Aether has today

- Aether pins `@matrix-org/matrix-sdk-crypto-wasm` 18.9.0. Its `Cargo.lock` (tag `v18.9.0` upstream) and the crate
  paths compiled into the shipped `.wasm` both say `matrix-sdk-crypto` 0.19.1, `matrix-sdk-indexeddb` 0.19.1,
  `matrix-sdk-store-encryption` 0.19.1 and `vodozemac` 0.11.0.
- matrix-js-sdk opens the store with `StoreHandle.openWithKey("matrix-js-sdk", key)` (`src/rust-crypto/index.ts`,
  prefix from `src/rust-crypto/constants.ts`). That is `IndexeddbCryptoStore::open_with_key`, which creates the
  IndexedDB databases `matrix-js-sdk::matrix-sdk-crypto` (schema version 107) and `matrix-js-sdk::matrix-sdk-crypto-meta`.
- The key is Aether's 32-byte pickle key, base64-decoded (`apps/web/src/Lifecycle.ts`, `rustCryptoStoreKey`). The
  pickle key itself is kept in the `matrix-react-sdk` IndexedDB, `pickleKey` table, wrapped with a non-extractable
  AES-GCM WebCrypto key (`apps/web/src/utils/tokens/pickling.ts`); the desktop app gets it from the OS key store instead.
- Everything a device needs lives in that one store: the Olm account (device identity keys), Olm sessions, Megolm
  inbound and outbound sessions, tracked users and devices, cross-signing private keys, the backup decryption key and
  version, room settings, withheld and key-request state, the dehydrated-device pickle key.

## WASM + IndexedDB (matrix-sdk with the `indexeddb` feature): carries over

- matrix-sdk 0.21.0 depends on `matrix-sdk-indexeddb` 0.21.0. Its crypto store schema is the same as 0.19.1:
  `EXPECTED_SCHEMA_VERSION = 107` in both (`src/crypto_store/migrations/mod.rs`), `MAX_SUPPORTED_SCHEMA_VERSION = 199`,
  same database names, same `open_with_key` (it derives the store cipher from the key through HKDF; the code differs
  only in comment wrapping), same serializer apart from comments.
- matrix-sdk's convenience `ClientBuilder::indexeddb_store(name, passphrase)` only takes a passphrase, which Aether
  does not use. A client would instead pass the store in:
  `ClientBuilder::store_config(StoreConfig::new(..).crypto_store(IndexeddbCryptoStore::open_with_key("matrix-js-sdk", &key)))`
  plus its own state and event-cache stores (`StoreConfig::crypto_store` is public in matrix-sdk-base 0.21.0). The
  access token and device ID come from Aether's existing session storage, so `Client::restore_session` needs no login.
- Checked, not only read:
    1. `driver/store-carryover.mjs`, in headless Chromium: a store written by crypto-wasm 18.9.0 (crates 0.19.1)
       with a raw 32-byte key, holding an account, cross-signing keys, a Megolm session and a backup key, reopened by
       crypto-wasm 19.3.1 (crates 0.21.0, the same crates matrix-sdk 0.21.0 uses). Identity keys, cross-signing status,
       the exported room key and the backup key all came back identical. The database stayed at version 107, so 18.9.0
       can still open it afterwards (rollback works). A wrong key is refused ("An object failed to be decrypted while
       unpickling").
    2. `driver/real-store-check.mjs` on a real Aether session from the benchmark (see results.md): Aether's own
       pickle-key-encrypted store, opened by the 0.21.0 crates, has the device identity keys the server lists for the
       device and decrypts a real encrypted message from the server.
- Not checked: a full matrix-sdk (not only the crypto crate) built for `wasm32` opening the store. It goes through the
  same `IndexeddbCryptoStore::open_with_key` and `OlmMachine::with_store` path that was exercised, so the remaining risk
  is build and integration work, not data.
- Rule that must hold: the old and new engines must never both run on the store. Two `OlmMachine`s on one account
  fork Olm ratchets and reuse one-time keys. Hand-over must be one-way (stop the JS client, then open the Rust one), and
  a rollback must happen before the Rust engine has written anything a 0.19 store cannot read (today: nothing, the
  schema is unchanged).

## Native (matrix-sdk with SQLite, e.g. in the Electron main or a utility process): does not carry over today

- A native process cannot read Chromium's IndexedDB (LevelDB files in Chromium's own format), and matrix-sdk's
  IndexedDB builder is wasm-only (`build_indexeddb_store_config` panics on non-wasm targets in
  `src/client/builder/mod.rs`).
- No IndexedDB → SQLite migration exists in matrix-rust-sdk 0.21.0. The only migration API in crypto-wasm
  (`Migration.migrateBaseData` / `migrateOlmSessions` / `migrateMegolmSessions`) imports **libolm** pickles into a store;
  nothing exports a Rust store's Olm account or sessions. `exportRoomKeys` and the cross-signing/backup secrets can be
  exported, the Olm account (the device's identity) cannot.
- Ways forward, none free:
    1. **New device per user.** Needs a new login (on matrix.org with next-gen auth that means a browser consent per
       user, unless done through QR/device-grant sign-in from the old device), loses Olm sessions, needs megolm keys moved
       by key export/import or key backup, and the new device must be cross-signed (possible silently because the old
       device holds the private cross-signing keys). Every user sees a new session in their device list.
    2. **Write a store-to-store migrator.** A small wasm module (Aether's own crypto-wasm build) that reads every record
       through the `CryptoStore` trait from `IndexeddbCryptoStore` and a native importer that writes them to
       `SqliteCryptoStore` via `save_changes`/`save_pending_changes`, keeping the device ID and identity keys. This is the
       same shape as the existing libolm migration. Estimate: 1–2 weeks plus a crash-safe one-way hand-over (the
       IndexedDB copy must be destroyed or fenced after the import), and tests against every store version Aether ships.
- Gate reading: for a native engine the "crypto store carries over" condition is **not met** today; for a WASM engine
  in the renderer or a worker it is met.

## Side finding

crypto-wasm 19.3.1 / matrix-rust-sdk 0.21.0 (2026-12-17) fix four critical advisories (GHSA-f7mj-mq4w-h54w,
GHSA-45gv-27rj-p9hg, GHSA-847h-2gmw-xp5h, GHSA-88h7-52fr-r3r8). The 18.x line's latest, 18.9.2, does not mention them.
Aether is on 18.9.0. Whether the advisories affect the crypto-only build Aether uses was not assessed here; it should be
checked independently of this spike. The store test above shows an upgrade to 19.3.1 keeps the existing store.
