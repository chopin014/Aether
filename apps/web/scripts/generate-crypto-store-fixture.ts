/**
 * Writes the crypto store fixture read by `src/utils/crypto/cryptoStoreUpgrade.test.ts`: a store as an older
 * `@matrix-org/matrix-sdk-crypto-wasm` leaves it, holding a device, cross-signing keys, a backup key and room keys.
 *
 * From apps/web, run it with the old version's package directory, for example after `npm pack` and unpacking:
 *
 *     node scripts/generate-crypto-store-fixture.ts /path/to/package src/utils/crypto/cryptoStoreUpgrade.fixture.json
 */

import "fake-indexeddb/auto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { argv } from "node:process";

import type * as CryptoWasm from "@matrix-org/matrix-sdk-crypto-wasm";
import { dumpIndexedDb } from "../src/test/indexedDbDump.ts";

// The prefix matrix-js-sdk gives its crypto databases unless told otherwise.
const STORE_PREFIX = "matrix-js-sdk";
const USER_ID = "@alice:example.org";
const DEVICE_ID = "ALICEDEVICE";
const OTHER_USER_ID = "@bob:example.org";
const OWN_ROOM_ID = "!own:example.org";
const IMPORTED_ROOM_ID = "!imported:example.org";
// Test-only store secrets: the key is how Aether opens the store, the passphrase is the older form some sessions use.
const STORE_KEY = new Uint8Array(32).map((_, i) => i + 1);
const STORE_PASSPHRASE = "aether-test-pickle-key";

const [packageDir, outFile] = argv.slice(2);
if (!packageDir || !outFile) throw new Error("Usage: generate-crypto-store-fixture.ts <package dir> <output file>");

const version = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")).version as string;
const cw: typeof CryptoWasm = await import(pathToFileURL(path.join(packageDir, "node.mjs")).href);
await cw.initAsync();

/** Encrypts one message in `roomId` as `machine`, returning the event as a homeserver would deliver it. */
async function encryptMessage(
    machine: CryptoWasm.OlmMachine,
    roomId: string,
    sender: string,
    body: string,
): Promise<{ event: object; body: string }> {
    const room = new cw.RoomId(roomId);
    await machine.shareRoomKey(room, [new cw.UserId(sender)], new cw.EncryptionSettings());
    const content = JSON.parse(await machine.encryptRoomEvent(room, "m.room.message", JSON.stringify({ body })));
    const event = {
        type: "m.room.encrypted",
        event_id: `$${body.replace(/\W/g, "")}`,
        room_id: roomId,
        sender,
        origin_server_ts: 1_700_000_000_000,
        content,
    };
    return { event, body };
}

async function writeStore(open: () => Promise<CryptoWasm.StoreHandle>): Promise<object> {
    const store = await open();
    const machine = await cw.OlmMachine.initFromStore(new cw.UserId(USER_ID), new cw.DeviceId(DEVICE_ID), store);

    // Mark the device keys as uploaded, as a signed-in session has them.
    for (const request of await machine.outgoingRequests()) {
        if (request.type === cw.RequestType.KeysUpload) {
            const response = { one_time_key_counts: { signed_curve25519: 50 } };
            await machine.markRequestAsSent(request.id!, request.type, JSON.stringify(response));
        }
    }

    await machine.bootstrapCrossSigning(true);
    const backupKey = cw.BackupDecryptionKey.createRandomKey();
    await machine.saveBackupDecryptionKey(backupKey, "1");

    // A room key this device created, and one imported from another user's device (as from a backup or export).
    const ownMessage = await encryptMessage(machine, OWN_ROOM_ID, USER_ID, "Sent from this device");
    const other = await cw.OlmMachine.initialize(new cw.UserId(OTHER_USER_ID), new cw.DeviceId("BOBDEVICE"));
    const importedMessage = await encryptMessage(other, IMPORTED_ROOM_ID, OTHER_USER_ID, "Sent by another user");
    await machine.importExportedRoomKeys(await other.exportRoomKeys(() => true), () => {});
    other.close();

    const crossSigning = (await machine.exportCrossSigningKeys())!;
    const roomKeys = JSON.parse(await machine.exportRoomKeys(() => true)) as Record<string, unknown>[];
    const expected = {
        deviceKeys: {
            ed25519: machine.identityKeys.ed25519.toBase64(),
            curve25519: machine.identityKeys.curve25519.toBase64(),
        },
        crossSigning: {
            master_key: crossSigning.masterKey,
            self_signing_key: crossSigning.self_signing_key,
            user_signing_key: crossSigning.userSigningKey,
        },
        backup: { key: backupKey.toBase64(), backup_version: "1" },
        roomKeys: roomKeys
            .map(({ room_id, session_id, sender_key, session_key }) => ({
                room_id,
                session_id,
                sender_key,
                session_key,
            }))
            .sort((a, b) => String(a.session_id).localeCompare(String(b.session_id))),
        messages: [ownMessage, importedMessage],
    };
    machine.close();
    store.free();

    const dump = await dumpIndexedDb(STORE_PREFIX);
    for (const database of dump.databases) {
        await new Promise((resolve) => (indexedDB.deleteDatabase(database.name).onsuccess = resolve));
    }
    return { expected, dump };
}

const fixture = {
    cryptoWasmVersion: version,
    userId: USER_ID,
    deviceId: DEVICE_ID,
    storeKey: Buffer.from(STORE_KEY).toString("base64"),
    storePassphrase: STORE_PASSPHRASE,
    withKey: await writeStore(() => cw.StoreHandle.openWithKey(STORE_PREFIX, STORE_KEY)),
    withPassphrase: await writeStore(() => cw.StoreHandle.open(STORE_PREFIX, STORE_PASSPHRASE)),
};
writeFileSync(outFile, JSON.stringify(fixture, null, 4) + "\n");
