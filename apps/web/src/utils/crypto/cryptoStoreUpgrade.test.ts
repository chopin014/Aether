// @vitest-environment happy-dom
// (In the plain node environment the crypto library finds no IndexedDB and reports "Unsupported environment".)

import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import {
    createClient,
    decodeBase64,
    encodeUnpaddedBase64,
    type MatrixClient,
    MatrixEvent,
} from "matrix-js-sdk/src/matrix";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";

import { type IndexedDbDump, restoreIndexedDb } from "../../test/indexedDbDump";
import fixture from "./cryptoStoreUpgrade.fixture.json";

// A crypto store written by an older @matrix-org/matrix-sdk-crypto-wasm (see `cryptoStoreUpgrade.fixture.json`;
// `scripts/generate-crypto-store-fixture.ts` writes it). Opening it the way Aether does must give back the same
// device, cross-signing keys, backup key and room keys, so a library upgrade does not sign anyone out of their
// encrypted history.

interface StoreCase {
    expected: {
        deviceKeys: { ed25519: string; curve25519: string };
        crossSigning: { master_key: string; self_signing_key: string; user_signing_key: string };
        backup: { key: string; backup_version: string };
        roomKeys: { room_id: string; session_id: string; sender_key: string; session_key: string }[];
        messages: { event: object; body: string }[];
    };
    dump: IndexedDbDump;
}

describe(`crypto store written by crypto-wasm ${fixture.cryptoWasmVersion}`, () => {
    let client: MatrixClient | undefined;

    afterEach(() => {
        client?.stopClient();
        client = undefined;
    });

    async function openStore(
        store: StoreCase,
        secret: { storageKey: Uint8Array } | { storagePassword: string },
    ): Promise<CryptoApi> {
        await restoreIndexedDb(store.dump);
        client = createClient({
            baseUrl: "https://example.org",
            userId: fixture.userId,
            deviceId: fixture.deviceId,
            accessToken: "token",
            // Nothing answers: the store alone must hold everything checked here.
            fetchFn: async () => new Response(JSON.stringify({ errcode: "M_NOT_FOUND" }), { status: 404 }),
        });
        await client.initRustCrypto(secret);
        return client.getCrypto()!;
    }

    async function expectStoreCarriedOver(store: StoreCase, crypto: CryptoApi): Promise<void> {
        const { expected } = store;

        expect(await crypto.getOwnDeviceKeys()).toEqual(expected.deviceKeys);

        // The private cross-signing keys and the backup key are still cached, and the user's own identity still
        // counts as verified.
        const secrets = await crypto.exportSecretsBundle!();
        expect(secrets.cross_signing).toEqual(expected.crossSigning);
        expect(secrets.backup).toEqual(expect.objectContaining(expected.backup));
        const backupKey = await crypto.getSessionBackupPrivateKey();
        expect(backupKey && encodeUnpaddedBase64(backupKey)).toEqual(
            encodeUnpaddedBase64(decodeBase64(expected.backup.key)),
        );
        expect((await crypto.getUserVerificationStatus(fixture.userId)).isCrossSigningVerified()).toBe(true);

        const roomKeys = (await crypto.exportRoomKeys())
            .map(({ room_id, session_id, sender_key, session_key }) => ({
                room_id,
                session_id,
                sender_key,
                session_key,
            }))
            .sort((a, b) => a.session_id.localeCompare(b.session_id));
        expect(roomKeys).toEqual(expected.roomKeys);

        for (const message of expected.messages) {
            const event = new MatrixEvent(message.event);
            await client!.decryptEventIfNeeded(event);
            expect(event.isDecryptionFailure()).toBe(false);
            expect(event.getClearContent()).toEqual({ body: message.body });
        }
    }

    it("opens with the pickle key", async () => {
        const store = fixture.withKey as StoreCase;
        const crypto = await openStore(store, { storageKey: decodeBase64(fixture.storeKey) });
        await expectStoreCarriedOver(store, crypto);
    });

    it("opens with a legacy pickle key used as a passphrase", async () => {
        const store = fixture.withPassphrase as StoreCase;
        const crypto = await openStore(store, { storagePassword: fixture.storePassphrase });
        await expectStoreCarriedOver(store, crypto);
    });

    it("cannot be opened with the wrong pickle key", async () => {
        const store = fixture.withKey as StoreCase;
        await expect(openStore(store, { storageKey: new Uint8Array(32) })).rejects.toThrow(/failed to be decrypted/);
    });
});
