// Opens a crypto store written by one matrix-sdk-crypto-wasm build with another build, in headless Chromium.
// usage: node store-carryover.mjs <playwright index.mjs> <old pkg dir> <new pkg dir>
import fs from "node:fs";
import path from "node:path";
const [, , pwPath, oldDir, newDir] = process.argv;
const { chromium } = await import(pwPath);
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const types = {
    ".mjs": "text/javascript",
    ".js": "text/javascript",
    ".wasm": "application/wasm",
    ".html": "text/html",
};
await context.route("http://spike.test/**", (route) => {
    const url = new URL(route.request().url());
    const [, which, ...rest] = url.pathname.split("/");
    if (which === "" || which === "index.html")
        return route.fulfill({ body: "<!doctype html><title>t</title>", contentType: "text/html" });
    const base = which === "old" ? oldDir : newDir;
    const file = path.join(base, ...rest);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404 });
    route.fulfill({
        body: fs.readFileSync(file),
        contentType: types[path.extname(file)] ?? "application/octet-stream",
    });
});

async function step(which, mode) {
    const page = await context.newPage();
    page.on("console", (m) => {
        if (m.type() === "error") console.error(`[${which}] ${m.text()}`);
    });
    await page.goto("http://spike.test/index.html");
    const out = await page.evaluate(
        async ({ which, mode }) => {
            const sdk = await import(`/${which}/index.mjs`);
            await sdk.initAsync();
            const key = new Uint8Array(32).map((_, i) => i * 7 + 3);
            const user = new sdk.UserId("@alice:spike.test");
            const device = new sdk.DeviceId("SPIKEDEVICE");
            const room = new sdk.RoomId("!room:spike.test");
            const result = { which, mode, version: sdk.getVersions().matrix_sdk_crypto };
            let store;
            try {
                store = await sdk.StoreHandle.openWithKey(
                    "matrix-js-sdk",
                    mode === "wrongkey" ? new Uint8Array(32) : key,
                );
            } catch (e) {
                result.openError = String(e);
                return result;
            }
            let olm;
            try {
                olm = await sdk.OlmMachine.initFromStore(user, device, store);
            } catch (e) {
                result.initError = String(e);
                return result;
            }
            if (mode === "create") {
                await olm.bootstrapCrossSigning(true);
                const settings = new sdk.EncryptionSettings();
                await olm.shareRoomKey(room, [user], settings);
                const backupKey = sdk.BackupDecryptionKey.createRandomKey();
                await olm.saveBackupDecryptionKey(backupKey, "7");
            }
            result.identity = {
                curve25519: olm.identityKeys.curve25519.toBase64(),
                ed25519: olm.identityKeys.ed25519.toBase64(),
            };
            const cs = await olm.crossSigningStatus();
            result.crossSigning = { master: cs.hasMaster, self: cs.hasSelfSigning, user: cs.hasUserSigning };
            const exported = JSON.parse(await olm.exportRoomKeys(() => true));
            result.roomKeys = exported.map((k) => `${k.room_id}/${k.session_id}`).sort();
            const backup = await olm.getBackupKeys();
            result.backup = { version: backup.backupVersion, key: backup.decryptionKeyBase64 };
            olm.close();
            store.free();
            result.dbs = (await indexedDB.databases()).map((d) => `${d.name}@${d.version}`).sort();
            return result;
        },
        { which, mode },
    );
    await page.close();
    return out;
}

const created = await step("old", "create");
const reopenedNew = await step("new", "reopen");
const reopenedOld = await step("old", "reopen");
const wrongKey = await step("new", "wrongkey");
console.log(JSON.stringify({ created, reopenedNew, reopenedOld, wrongKey }, null, 2));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
console.log(
    JSON.stringify({
        identitySame: same(created.identity, reopenedNew.identity),
        crossSigningSame: same(created.crossSigning, reopenedNew.crossSigning),
        roomKeysSame: same(created.roomKeys, reopenedNew.roomKeys) && created.roomKeys.length > 0,
        backupSame: same(created.backup, reopenedNew.backup),
        downgradeStillOpens: same(created.identity, reopenedOld.identity),
        wrongKeyRejected: Boolean(wrongKey.openError || wrongKey.initError),
    }),
);
await browser.close();
