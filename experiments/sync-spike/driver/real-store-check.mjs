// Opens the crypto store that Aether (matrix-sdk-crypto-wasm 18.9.0, crates 0.19.1) wrote in a real signed-in
// profile with another build of the crypto crates, the way a matrix-rust-sdk based client would open it, and checks
// that the device and its room keys came across: same identity keys as the server lists for the device, and a real
// encrypted event from the server decrypts. Works on pickle-key encrypted and unencrypted stores.
//
//   node real-store-check.mjs --playwright <index.mjs> --profile <dir> --origin <Aether's origin> --wasm <package dir>
//       --session <js-session.json> --hs <homeserver> --room <room id> --event <event id> --body <expected body>
//
// Aether must not be running on the profile. Nothing is written to the profile except what opening the store does.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) opts[argv[i].slice(2)] = argv[i + 1];
const session = JSON.parse(readFileSync(opts.session, "utf8"));
const auth = { "authorization": `Bearer ${session.access_token}`, "content-type": "application/json" };

// What the server says about the device, and the raw encrypted event, fetched outside the browser.
const keys = await (
    await fetch(`${opts.hs}/_matrix/client/v3/keys/query`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ device_keys: { [session.user_id]: [session.device_id] } }),
    })
).json();
const serverDevice = keys.device_keys[session.user_id][session.device_id];
const rawEvent = await (
    await fetch(
        `${opts.hs}/_matrix/client/v3/rooms/${encodeURIComponent(opts.room)}/event/${encodeURIComponent(opts.event)}`,
        { headers: auth },
    )
).json();

const { chromium } = await import(opts.playwright);
const context = await chromium.launchPersistentContext(opts.profile, { headless: true });
const types = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm" };
await context.route(`${opts.origin}/__wasm/**`, (route) => {
    const rel = new URL(route.request().url()).pathname.replace(/^\/__wasm\//, "");
    if (rel === "blank.html")
        return route.fulfill({ body: "<!doctype html><title>check</title>", contentType: "text/html" });
    const file = path.join(opts.wasm, rel);
    if (!existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({
        body: readFileSync(file),
        contentType: types[path.extname(file)] ?? "application/octet-stream",
    });
});
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(`${opts.origin}/__wasm/blank.html`);
const result = await page.evaluate(
    async ({ userId, deviceId, rawEvent, roomId }) => {
        const out = {};
        const idb = await new Promise((resolve, reject) => {
            const req = indexedDB.open("matrix-react-sdk");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const data = await new Promise((resolve, reject) => {
            const req = idb.transaction("pickleKey").objectStore("pickleKey").get([userId, deviceId]);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        idb.close();
        // A session signed in through the login form has a pickle key and an encrypted store; one signed in with
        // an access token (as the benchmark device was) has neither.
        let pickleKey = null;
        if (data) {
            const ad = new TextEncoder().encode(`${userId}|${deviceId}`);
            pickleKey = new Uint8Array(
                await crypto.subtle.decrypt(
                    { name: "AES-GCM", iv: data.iv, additionalData: ad },
                    data.cryptoKey,
                    data.encrypted,
                ),
            );
        }
        out.storeEncrypted = Boolean(pickleKey);
        out.databases = (await indexedDB.databases()).map((d) => `${d.name}@${d.version}`).sort();

        const sdk = await import("/__wasm/index.mjs");
        await sdk.initAsync();
        out.cryptoCrateVersion = sdk.getVersions().matrix_sdk_crypto;
        const store = pickleKey
            ? await sdk.StoreHandle.openWithKey("matrix-js-sdk", pickleKey)
            : await sdk.StoreHandle.open("matrix-js-sdk");
        const olm = await sdk.OlmMachine.initFromStore(new sdk.UserId(userId), new sdk.DeviceId(deviceId), store);
        out.identity = {
            curve25519: olm.identityKeys.curve25519.toBase64(),
            ed25519: olm.identityKeys.ed25519.toBase64(),
        };
        out.roomKeyCount = JSON.parse(await olm.exportRoomKeys(() => true)).length;
        const settings = new sdk.DecryptionSettings(sdk.TrustRequirement.Untrusted);
        try {
            const decrypted = await olm.decryptRoomEvent(JSON.stringify(rawEvent), new sdk.RoomId(roomId), settings);
            out.decryptedBody = JSON.parse(decrypted.event).content.body;
        } catch (e) {
            out.decryptError = String(e);
        }
        olm.close();
        store.free();
        out.databasesAfter = (await indexedDB.databases()).map((d) => `${d.name}@${d.version}`).sort();
        return out;
    },
    { userId: session.user_id, deviceId: session.device_id, rawEvent, roomId: opts.room },
);
await context.close();
const serverIdentity = {
    curve25519: serverDevice.keys[`curve25519:${session.device_id}`],
    ed25519: serverDevice.keys[`ed25519:${session.device_id}`],
};
console.log(
    JSON.stringify({
        ...result,
        serverIdentity,
        identityMatchesServer: JSON.stringify(serverIdentity) === JSON.stringify(result.identity),
        decryptsRealEvent: result.decryptedBody === opts.body,
    }),
);
