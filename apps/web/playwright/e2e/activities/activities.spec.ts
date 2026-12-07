/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { closeReleaseAnnouncementIfExists, rejectToast } from "@element-hq/element-web-playwright-common";
import { type Page } from "@playwright/test";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { test, expect } from "../../element-web-test";
import { type Bot } from "../../pages/bot";
import { type ElementAppPage } from "../../pages/ElementAppPage";

const EVENT_TYPE = "io.aether.activity";

test.use({
    displayName: "Janet",
    botCreateOpts: { displayName: "Bob" },
    config: { default_theme: "dark", features: { feature_desktop_shell: true, feature_activities: true } },
});

test.beforeEach(async ({ page, user }) => {
    await rejectToast(page, "Verify this device");
    await rejectToast(page, "Notifications");
    await closeReleaseAnnouncementIfExists(page, "Introducing Sections");
});

/** What another Aether client sends while its owner plays Factorio. */
function playing(startedAt: number): object {
    return {
        v: 1,
        ts: Date.now(),
        ttl_ms: 12 * 60 * 1000,
        activities: [
            {
                id: "detected:Q16972008:1",
                kind: 0,
                name: "Factorio",
                details: "Building the main bus",
                startedAt,
                origin: "rich-presence",
            },
        ],
    };
}

/** Send activity from the bot to every device of the user: Olm-encrypted like a real Aether client, or in the clear. */
async function sendActivity(bot: Bot, userId: string, content: object, encrypted = true): Promise<void> {
    await bot.evaluate(
        async (client, { userId, content, encrypted, type }) => {
            const crypto = client.getCrypto()!;
            const devices = await crypto.getUserDeviceInfo([userId], true);
            const targets = [...(devices.get(userId)?.keys() ?? [])].map((deviceId) => ({ userId, deviceId }));
            if (!encrypted) {
                await client.sendToDevice(
                    type,
                    new Map([[userId, new Map(targets.map(({ deviceId }) => [deviceId, content]))]]),
                );
                return;
            }
            const batch = await crypto.encryptToDeviceMessages(type, targets, content);
            await client.queueToDevice(batch);
        },
        { userId, content, encrypted, type: EVENT_TYPE },
    );
}

// Encryption keys are only tracked for people we share an encrypted room with, which is who activity can reach.
const ENCRYPTED = [{ type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } }];

/** A direct chat with the bot (which makes it a friend who may send activity) and a room to see its member row. */
async function createRooms(app: ElementAppPage, bot: Bot): Promise<string> {
    const botId = bot.credentials!.userId;
    const dmId = await app.client.createRoom({
        name: "Bob",
        invite: [botId],
        is_direct: true,
        initial_state: ENCRYPTED,
    });
    await app.client.evaluate(
        async (client: MatrixClient, { botId, dmId }) => {
            await client.setAccountData("m.direct" as never, { [botId]: [dmId] } as never);
        },
        { botId, dmId },
    );
    await bot.joinRoom(dmId);
    const groupId = await app.client.createRoom({ name: "Game night", invite: [botId], initial_state: ENCRYPTED });
    await bot.joinRoom(groupId);
    return groupId;
}

function bobRow(page: Page) {
    return page.getByRole("listbox", { name: "Member list", exact: true }).getByRole("option", { name: /Bob/ });
}

/**
 * Send an encrypted Aether presence signal. Rows show activity only for people who appear online, and sent after a
 * message under test, a change in it also shows that the message was handled.
 */
async function sendPresence(bot: Bot, userId: string, presence: string): Promise<void> {
    await bot.evaluate(
        async (client, { userId, presence }) => {
            const crypto = client.getCrypto()!;
            const devices = await crypto.getUserDeviceInfo([userId], true);
            const targets = [...(devices.get(userId)?.keys() ?? [])].map((deviceId) => ({ userId, deviceId }));
            const batch = await crypto.encryptToDeviceMessages("io.aether.presence", targets, {
                v: 1,
                presence,
                ttl_ms: 12 * 60 * 1000,
                ts: Date.now(),
            });
            await client.queueToDevice(batch);
        },
        { userId, presence },
    );
}

test("shows a friend's game on their member row and profile card, and takes it away when they stop", async ({
    page,
    app,
    bot,
    user,
}) => {
    test.setTimeout(90_000);
    const groupId = await createRooms(app, bot);
    await app.viewRoomById(groupId);
    await expect(bobRow(page)).toBeVisible();
    await sendPresence(bot, user.userId, "online");

    await sendActivity(bot, user.userId, playing(Date.now() - 5 * 60 * 1000));
    await expect(bobRow(page).getByText("Playing Factorio")).toBeAttached({ timeout: 30_000 });

    await bobRow(page).click();
    const card = page.getByRole("dialog", { name: "Profile", exact: true });
    const game = card.getByRole("region", { name: "Playing Factorio" });
    await expect(game).toBeVisible();
    await expect(game.getByText("Building the main bus")).toBeVisible();
    // Five minutes in, counting up.
    await expect(game.getByLabel(/^5:\d\d elapsed$/)).toBeVisible();
    await page.keyboard.press("Escape");

    // An empty update is how a client says the game closed or sharing was turned off.
    await sendActivity(bot, user.userId, { v: 1, ts: Date.now(), ttl_ms: 12 * 60 * 1000, activities: [] });
    await expect(bobRow(page).getByText("Playing Factorio")).toHaveCount(0, { timeout: 30_000 });
});

test("never shows activity that arrives unencrypted", async ({ page, app, bot, user }) => {
    test.setTimeout(90_000);
    const groupId = await createRooms(app, bot);
    await app.viewRoomById(groupId);
    await expect(bobRow(page)).toBeVisible();
    await sendPresence(bot, user.userId, "online");
    await sendActivity(bot, user.userId, {
        ...playing(Date.now()),
        activities: [{ id: "detected:Q2:1", kind: 0, name: "Hades", origin: "detected" }],
    });
    await expect(bobRow(page).getByText("Playing Hades")).toBeAttached({ timeout: 30_000 });

    // Anyone on the path could have written this one, so it is dropped and Hades stays.
    await sendActivity(bot, user.userId, playing(Date.now()), false);
    // To-device messages arrive in order: once the presence after it shows, the unencrypted one was handled.
    await sendPresence(bot, user.userId, "unavailable");
    await expect(bobRow(page).locator(".mx_PresenceIconView_unavailable")).toBeVisible({ timeout: 30_000 });
    await expect(bobRow(page).getByText("Playing Factorio")).toHaveCount(0);
    await expect(bobRow(page).getByText("Playing Hades")).toBeAttached();
});
