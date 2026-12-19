/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type Locator, type Page, type Request } from "@playwright/test";
import { closeReleaseAnnouncementIfExists, rejectToast } from "@element-hq/element-web-playwright-common";

import { test as base, expect } from "../../element-web-test";
import type { ElementAppPage } from "../../pages/ElementAppPage";
import type { Bot } from "../../pages/bot";

const test = base.extend<{
    testRoom: { roomId: string; name: string };
    joinedBot: Bot;
}>({
    testRoom: async ({ user, app }, use) => {
        const name = "Test Room";
        const roomId = await app.client.createRoom({ name });
        await use({ roomId, name });
    },
    joinedBot: async ({ app, bot, testRoom }, use) => {
        const roomId = testRoom.roomId;
        await bot.prepareClient();
        const bobUserId = await bot.evaluate((client) => client.getSafeUserId());
        await app.client.evaluate(
            async (client, { bobUserId, roomId }) => {
                await client.invite(roomId, bobUserId);
            },
            { bobUserId, roomId },
        );
        await bot.joinRoom(roomId);
        await use(bot);
    },
});

test.describe("Sliding Sync", () => {
    const checkOrder = async (wantOrder: string[], page: Page) => {
        await expect(page.getByTestId("room-list").getByTestId("room-name")).toHaveText(wantOrder);
    };

    const bumpRoom = async (roomId: string, app: ElementAppPage) => {
        // Send a message into the given room, this should bump the room to the top
        console.log("sendEvent", app.client.sendEvent);
        await app.client.sendEvent(roomId, null, "m.room.message", {
            body: "Hello world",
            msgtype: "m.text",
        });
    };

    function getPrimaryFilters(page: Page): Locator {
        return page.getByTestId("primary-filters");
    }

    function getRoomOptionsMenu(page: Page): Locator {
        return page.getByRole("button", { name: "Room Options" });
    }

    test.use({
        config: {
            features: {
                feature_simplified_sliding_sync: true,
            },
        },
    });

    // Load the user fixture for all tests
    test.beforeEach(async ({ app, page, user }) => {
        await rejectToast(page, "Verify this device");
        await rejectToast(page, "Notifications");
        await closeReleaseAnnouncementIfExists(page, "Introducing Sections");
    });

    test("should render the Rooms list in reverse chronological order by default and allowing sorting A-Z", async ({
        page,
        app,
        testRoom,
    }) => {
        // create rooms and check room names are correct
        for (const fruit of ["Apple", "Pineapple", "Orange"]) {
            await app.client.createRoom({ name: fruit });
            await expect(page.getByRole("option", { name: `Open room ${fruit}` })).toBeVisible();
        }
        const roomList = page.getByTestId("room-list");
        // Check count, 3 fruits + 1 testRoom = 4
        await expect(roomList.getByRole("option")).toHaveCount(4);
        await checkOrder(["Orange", "Pineapple", "Apple", "Test Room"], page);

        await getRoomOptionsMenu(page).click();
        await page.getByRole("menuitemradio", { name: "A-Z" }).click();

        await checkOrder(["Apple", "Orange", "Pineapple", "Test Room"], page);
    });

    test("shows the rooms saved on this device before the server answers on the next start", async ({
        page,
        app,
        testRoom,
    }) => {
        for (const fruit of ["Apple", "Orange"]) {
            await app.client.createRoom({ name: fruit });
            await expect(page.getByRole("option", { name: `Open room ${fruit}` })).toBeVisible();
        }
        await page.getByRole("option", { name: "Open room Test Room" }).click();
        await app.client.sendMessage(testRoom.roomId, "Saved for the next start");
        await expect(page.getByText("Saved for the next start")).toBeVisible();
        // Changes are written in batches, a moment after they arrive.
        await page.waitForTimeout(3000);

        // Hold every sliding sync response back for a while on the next start.
        const release = Promise.withResolvers<void>();
        await page.route("**/org.matrix.simplified_msc3575/sync**", async (route) => {
            await release.promise;
            await route.continue();
        });
        await page.reload();
        const roomList = page.getByTestId("room-list");
        await expect(roomList.getByRole("option", { name: "Open room Apple" })).toBeVisible({ timeout: 10_000 });
        await expect(roomList.getByRole("option", { name: "Open room Orange" })).toBeVisible();
        await expect(page.getByText("Saved for the next start")).toBeVisible();

        // Once the server answers, the room keeps working live.
        release.resolve();
        await app.client.sendMessage(testRoom.roomId, "Arrived after the server answered");
        await expect(page.getByText("Arrived after the server answered")).toBeVisible();
    });

    test("shows the unread counts saved on this device before the server answers on the next start", async ({
        page,
        user,
        joinedBot: bob,
        testRoom,
    }) => {
        await bob.sendMessage(testRoom.roomId, "Hello World");
        await bob.sendMessage(testRoom.roomId, `Hello ${user.displayName}`);
        const unread = "Open room Test Room with 2 unread mentions.";
        await expect(page.getByRole("option", { name: unread })).toBeVisible();
        // Changes are written in batches, a moment after they arrive.
        await page.waitForTimeout(3000);

        // Hold every sliding sync response back for a while on the next start.
        const release = Promise.withResolvers<void>();
        await page.route("**/org.matrix.simplified_msc3575/sync**", async (route) => {
            await release.promise;
            await route.continue();
        });
        await page.reload();
        const room = page.getByRole("option", { name: unread });
        await expect(room).toBeVisible({ timeout: 10_000 });
        await expect(room.getByTestId("notification-decoration")).toHaveText("2");

        // The server's answer agrees, and reading the room clears it.
        release.resolve();
        await room.click();
        await expect(
            page.getByRole("option", { name: "Open room Test Room" }).getByTestId("notification-decoration"),
        ).not.toBeAttached();
    });

    test("lists the channels of a Space someone opens, and keeps syncing", async ({ page, app, user }) => {
        // Opening a Space used to ask the server for lists filtered by Space, which Synapse cannot do: every sync
        // request failed from then on.
        const addChild = (spaceId: string, roomId: string): Promise<unknown> =>
            app.client.sendStateEvent(spaceId, "m.space.child", { via: [user.homeServer] }, roomId);
        const spaceId = await app.client.createSpace({ name: "Guild" });
        for (const name of ["Channel A", "Channel B", "Channel C"]) {
            await addChild(spaceId, await app.client.createRoom({ name }));
        }
        await (await app.getSpacePanelButton("Guild")).click();
        const names = page.getByTestId("room-list").getByTestId("room-name");
        for (const name of ["Channel A", "Channel B", "Channel C"]) {
            await expect(names.filter({ hasText: name })).toBeVisible();
        }

        // Sync keeps working: creating a room waits for it to arrive through sync.
        await app.client.createRoom({ name: "Elsewhere" });
    });

    test("shows the topic in the settings of a Space nobody has opened", async ({ page, app }) => {
        // The server rail lists Spaces with only part of their state, without their topic: their settings ask for
        // the rest.
        await app.client.createSpace({ name: "Garden", topic: "Plants and trees" });
        await (await app.getSpacePanelButton("Garden")).click({ button: "right" });
        await page.getByRole("menuitem", { name: "Settings" }).click();

        const dialog = page.getByRole("dialog", { name: "Settings - Garden" });
        await expect(dialog.getByRole("textbox", { name: "Description" })).toHaveValue("Plants and trees");
        await expect(dialog.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true");
    });

    test("continues from where this device left off on the next start, with resuming turned on", async ({
        page,
        app,
        testRoom,
    }) => {
        // Resuming is kept on this device only, and applies from the next start.
        await page.evaluate(() => localStorage.setItem("mx_labs_feature_feature_sliding_sync_resume", "true"));
        await page.reload();
        await page.getByRole("option", { name: "Open room Test Room" }).click();
        await app.client.sendMessage(testRoom.roomId, "Before the restart");
        await expect(page.getByText("Before the restart")).toBeVisible();
        // Each answer is saved before the next request acknowledges it: let a few go by.
        await page.waitForTimeout(3000);

        const firstRequest = page.waitForRequest("**/org.matrix.simplified_msc3575/sync**");
        await page.reload();
        const request = await firstRequest;
        // The first request continues the saved connection instead of starting afresh.
        expect(new URL(request.url()).searchParams.get("pos")).toBeTruthy();
        expect(request.postDataJSON().conn_id).toBe("aether-resume-v1");
        await expect(page.getByText("Before the restart")).toBeVisible();

        // It keeps syncing from there.
        await app.client.sendMessage(testRoom.roomId, "After the restart");
        await expect(page.getByText("After the restart")).toBeVisible();
    });

    for (const newTimeline of [false, true]) {
        test.describe(newTimeline ? "on the new timeline" : "on the legacy timeline", () => {
            test.use({
                config: { features: { feature_simplified_sliding_sync: true, feature_new_timeline: newTimeline } },
            });

            test("reads a resumed room's history past the events saved on this device", async ({
                page,
                app,
                testRoom,
            }) => {
                test.slow();
                await page.evaluate(() => localStorage.setItem("mx_labs_feature_feature_sliding_sync_resume", "true"));
                await page.reload();
                await page.getByRole("option", { name: "Open room Test Room" }).click();
                // More than the 30 events saved for each room, so the saved timeline loses its history token.
                for (let i = 1; i <= 40; i++) {
                    await app.client.sendMessage(testRoom.roomId, `Message ${i}`);
                }
                await expect(page.getByText("Message 40", { exact: true })).toBeVisible();
                await page.waitForTimeout(3000);

                const firstRequest = page.waitForRequest("**/org.matrix.simplified_msc3575/sync**");
                // Paging back, which the timeline may start by itself to fill the screen, finds the token again from
                // the oldest saved event, then reads on from it.
                const context = page.waitForRequest("**/context/**");
                await page.reload();
                expect(new URL((await firstRequest).url()).searchParams.get("pos")).toBeTruthy();
                await expect(page.getByText("Message 40", { exact: true })).toBeVisible();

                await expect(async () => {
                    await app.timeline.scrollToTop();
                    await expect(page.getByText("Message 1", { exact: true })).toBeAttached({ timeout: 1000 });
                }).toPass();
                await context;
            });
        });
    }

    test.describe("in the desktop shell", () => {
        test.use({ config: { features: { feature_simplified_sliding_sync: true, feature_desktop_shell: true } } });

        test("shows the topic in the settings of a channel nobody has opened", async ({ page, app }) => {
            await app.client.createRoom({ name: "Greenhouse", topic: "Seedlings" });
            await page.getByRole("option", { name: /^Open room Greenhouse/ }).click({ button: "right" });
            await page.getByRole("menu").getByRole("menuitem", { name: "Edit channel" }).click();

            const settings = page.getByRole("dialog", { name: "Channel settings for Greenhouse" });
            await expect(settings.getByRole("textbox", { name: /topic/i })).toHaveValue("Seedlings");
        });
    });

    test("keeps the state read about rooms nobody has opened", async ({ app, user }) => {
        // Only state a request asks for arrives: these are read for rooms in the list, such as which members are
        // bots or where the widgets sit, so the list asks for them.
        const roomId = await app.client.createRoom({ name: "Unopened" });
        const state: Array<[string, object]> = [
            ["im.vector.web.settings", { "aether.example": true }],
            ["io.element.functional_members", { service_members: [`@bot:${user.homeServer}`] }],
            ["io.element.widgets.layout", { widgets: {} }],
            ["org.matrix.room.preview_urls", { disable: true }],
        ];
        for (const [type, content] of state) await app.client.sendStateEvent(roomId, type, content, "");

        await expect
            .poll(() =>
                app.client.evaluate(
                    (client, { roomId, types }) =>
                        types.filter((type) => !client.getRoom(roomId)?.currentState.getStateEvents(type, "")),
                    { roomId, types: state.map(([type]) => type) },
                ),
            )
            .toEqual([]);
    });

    test("should move rooms around as new events arrive", async ({ page, app, testRoom }) => {
        // create rooms and check room names are correct
        const roomIds: string[] = [];
        for (const fruit of ["Apple", "Pineapple", "Orange"]) {
            const id = await app.client.createRoom({ name: fruit });
            roomIds.push(id);
            await expect(page.getByRole("option", { name: `Open room ${fruit}` })).toBeVisible();
        }

        // Select the Test Room
        await page.getByRole("option", { name: "Open room Test Room" }).click();
        const [apple, pineapple, orange] = roomIds;
        await checkOrder(["Orange", "Pineapple", "Apple", "Test Room"], page);
        await bumpRoom(apple, app);
        await checkOrder(["Apple", "Orange", "Pineapple", "Test Room"], page);
        await bumpRoom(orange, app);
        await checkOrder(["Orange", "Apple", "Pineapple", "Test Room"], page);
        await bumpRoom(orange, app);
        await checkOrder(["Orange", "Apple", "Pineapple", "Test Room"], page);
        await bumpRoom(pineapple, app);
        await checkOrder(["Pineapple", "Orange", "Apple", "Test Room"], page);
    });

    test("should not move the selected room: it should be sticky", async ({ page, app, testRoom }) => {
        // create rooms and check room names are correct
        const roomIds: string[] = [];
        for (const fruit of ["Apple", "Pineapple", "Orange"]) {
            const id = await app.client.createRoom({ name: fruit });
            roomIds.push(id);
            await expect(page.getByRole("option", { name: `Open room ${fruit}` })).toBeVisible();
        }

        // Given a list of Orange, Pineapple, Apple - if Pineapple is active and a message is sent in Apple, the list should
        // turn into Apple, Pineapple, Orange - the index position of Pineapple never changes even though the list should technically
        // be Apple, Orange Pineapple - only when you click on a different room do things reshuffle.

        // Select the Pineapple room
        await page.getByRole("option", { name: "Open room Pineapple" }).click();
        await checkOrder(["Orange", "Pineapple", "Apple", "Test Room"], page);

        // Move Apple
        await bumpRoom(roomIds[0], app);
        await checkOrder(["Apple", "Pineapple", "Orange", "Test Room"], page);

        // Select the Test Room
        await page.getByRole("option", { name: "Open room Test Room" }).click();

        // the rooms reshuffle to match reality
        await checkOrder(["Apple", "Orange", "Pineapple", "Test Room"], page);
    });

    test("should count unread messages and mentions", async ({ page, user, joinedBot: bob, testRoom }) => {
        const room = page.getByRole("option", { name: /^Open room Test Room/ });

        // Synapse sends no real counts over sliding sync: these are worked out by the client.
        await bob.sendMessage(testRoom.roomId, "Hello World");
        await expect(room.getByTestId("notification-decoration")).toHaveText("1");
        await expect(room).toHaveAccessibleName("Open room Test Room with 1 unread message.");

        // A mention highlights the room.
        await bob.sendMessage(testRoom.roomId, `Hello ${user.displayName}`);
        await expect(room.getByTestId("notification-decoration")).toHaveText("2");
        await expect(room).toHaveAccessibleName("Open room Test Room with 2 unread mentions.");

        // Opening the room reads it.
        await room.click();
        await expect(room.getByTestId("notification-decoration")).not.toBeAttached();

        // Read stays read when the client starts again and works the counts out afresh.
        await page.reload();
        await expect(page.getByRole("option", { name: "Open room Test Room" })).toBeVisible();
        await expect(room.getByTestId("notification-decoration")).not.toBeAttached();
    });

    test("should show unread indicators", async ({ page, app, joinedBot: bot, testRoom }) => {
        // create a new room so we know when the message has been received as it'll re-shuffle the room list
        await app.client.createRoom({ name: "Dummy" });

        await checkOrder(["Dummy", "Test Room"], page);

        await bot.sendMessage(testRoom.roomId, "Do you read me?");

        // wait for this message to arrive, tell by the room list resorting
        await checkOrder(["Test Room", "Dummy"], page);

        await expect(
            page.getByRole("option", { name: "Open room Test Room" }).getByTestId("notification-decoration"),
        ).toBeAttached();
    });

    test("should update user settings promptly", async ({ page, app }) => {
        await app.settings.openUserSettings("Language & time");
        const locator = page.getByRole("switch", { name: "Show timestamps in 12 hour format" });
        await expect(locator).toBeVisible();
        await locator.check();
    });

    test("should send subscribe_rooms on room switch if room not already subscribed", async ({ page, app }) => {
        // create rooms and check room names are correct
        const roomIds: string[] = [];
        for (const fruit of ["Apple", "Pineapple", "Orange"]) {
            const id = await app.client.createRoom({ name: fruit });
            roomIds.push(id);
            await expect(page.getByRole("option", { name: `Open room ${fruit}` })).toBeVisible();
        }
        const [roomAId, roomPId] = roomIds;

        const matchRoomSubRequest = (subRoomId: string) => (request: Request) => {
            if (!request.url().includes("/sync")) return false;
            const body = request.postDataJSON();
            return body.room_subscriptions?.[subRoomId];
        };

        // Select the Test Room and wait for playwright to get the request
        const [request] = await Promise.all([
            page.waitForRequest(matchRoomSubRequest(roomAId)),
            page.getByRole("option", { name: "Open room Apple", exact: true }).click(),
        ]);
        const roomSubscriptions = request.postDataJSON().room_subscriptions;
        expect(roomSubscriptions, "room_subscriptions is object").toBeDefined();

        // Switch to another room and wait for playwright to get the request
        await Promise.all([
            page.waitForRequest(matchRoomSubRequest(roomPId)),
            page.getByRole("option", { name: "Open room Pineapple", exact: true }).click(),
        ]);
    });

    test("should show and be able to accept/reject/rescind invites", async ({
        page,
        app,
        joinedBot: bot,
        testRoom,
    }) => {
        const clientUserId = await app.client.evaluate((client) => client.getSafeUserId());

        // invite bot into 3 rooms:
        // - roomJoin: will join this room
        // - roomReject: will reject the invite
        // - roomRescind: will make Bob rescind the invite
        const roomNames = ["Room to Join", "Room to Reject", "Room to Rescind"];
        const roomRescind = await bot.evaluate(
            async (client, { roomNames, clientUserId }) => {
                // Create rooms & invite sequentially as the invites are ordered by recency
                const roomIds: string[] = [];
                for (const name of roomNames) {
                    const { room_id: roomId } = await client.createRoom({ name });
                    await client.invite(roomId, clientUserId);
                    roomIds.push(roomId);
                }
                return roomIds[2];
            },
            { roomNames, clientUserId },
        );

        // Expand the Invites section inline rather than via `viewInvitedRoomByName`, because the count below
        // must be asserted before a room tile is opened: an open tile renders extra hover menu buttons.
        await page.getByRole("button", { name: "Toggle Invites section" }).click();
        // Invite + chats section headers + 3 invites + Test Room = 6
        await expect(page.getByTestId("room-list").getByRole("button")).toHaveCount(6);

        // Select the room to join
        await page.getByRole("button", { name: "Open room Room to Join" }).click();

        // Accept the invite
        await page.locator(".mx_RoomView").getByRole("button", { name: "Accept" }).click();

        await checkOrder(["Room to Rescind", "Room to Reject", "Room to Join", "Test Room"], page);

        // Select the room to reject
        await page.getByRole("button", { name: "Open room Room to Reject" }).click();

        // Decline the invite
        await page.locator(".mx_RoomView").getByRole("button", { name: "Decline", exact: true }).click();

        // Invite + chats section headers + 1 invites + Test Room + Room to Join = 5
        await expect(page.getByTestId("room-list").getByRole("button")).toHaveCount(5);

        // Open the invite before rescinding it. Once the rescind syncs, the room leaves the Invites
        // section, so clicking its tile afterwards would race the room list update.
        await page.getByRole("button", { name: "Open room Room to Rescind" }).click();
        await expect(page.locator(".mx_RoomView").getByRole("button", { name: "Accept" })).toBeVisible();

        // now rescind the invite
        await bot.evaluate(
            async (client, { roomRescind, clientUserId }) => {
                await client.kick(roomRescind, clientUserId);
            },
            { roomRescind, clientUserId },
        );

        await page.locator(".mx_RoomView").getByRole("button", { name: "Forget this room", exact: true }).click();

        // Wait for the rescind to take effect and check the joined list once more
        await expect(page.getByTestId("room-list").getByRole("option")).toHaveCount(2);

        await checkOrder(["Room to Join", "Test Room"], page);
    });

    test("should show a favourite DM only in the favourite section", async ({ page, app }) => {
        const roomId = await app.client.createRoom({
            name: "Favourite DM",
            is_direct: true,
        });
        await app.client.evaluate(async (client, roomId) => {
            await client.setRoomTag(roomId, "m.favourite", { order: 0.5 });
        }, roomId);

        await expect(page.getByRole("button", { name: "Favourite DM" })).toBeVisible();

        const primaryFilters = getPrimaryFilters(page);
        await primaryFilters.getByRole("option", { name: "People" }).click();

        await expect(page.getByRole("option", { name: "Favourite DM" })).not.toBeAttached();
    });

    // Regression test for a bug in SS mode, but would be useful to have in non-SS mode too.
    // This ensures we are setting RoomViewStore state correctly.
    test("should clear the reply to field when swapping rooms", async ({ page, app, testRoom }) => {
        await app.client.createRoom({ name: "Other Room" });
        await expect(page.getByRole("option", { name: "Open room Other Room" })).toBeVisible();
        await app.client.sendMessage(testRoom.roomId, "Hello world");

        // select the room
        await page.getByRole("option", { name: "Open room Test Room" }).click();

        await expect(page.locator(".mx_ReplyPreview")).not.toBeAttached();

        // click reply-to on the Hello World message
        const locator = page.locator(".mx_EventTile").last();
        await locator.getByText("Hello world").hover();
        await locator.getByRole("button", { name: "Reply", exact: true }).click({});

        // check it's visible
        await expect(page.locator(".mx_ReplyPreview")).toBeVisible();

        // now click Other Room
        await page.getByRole("option", { name: "Open room Other Room" }).click();

        // ensure the reply-to disappears
        await expect(page.locator(".mx_ReplyPreview")).not.toBeAttached();

        // click back
        await page.getByRole("option", { name: "Open room Test Room" }).click();

        // ensure the reply-to reappears
        await expect(page.locator(".mx_ReplyPreview")).toBeVisible();
    });

    // Regression test for https://github.com/vector-im/element-web/issues/21462
    test("should not cancel replies when permalinks are clicked", async ({ page, app, testRoom }) => {
        // we require a first message as you cannot click the permalink text with the avatar in the way
        await app.client.sendMessage(testRoom.roomId, "First message");
        await app.client.sendMessage(testRoom.roomId, "Permalink me");
        await app.client.sendMessage(testRoom.roomId, "Reply to me");

        // select the room
        await page.getByRole("option", { name: "Open room Test Room" }).click();
        await expect(page.locator(".mx_ReplyPreview")).not.toBeAttached();

        // click reply-to on the Reply to me message
        const locator = page.locator(".mx_EventTile").last();
        await locator.getByText("Reply to me").hover();
        await locator.getByRole("button", { name: "Reply", exact: true }).click();

        // check it's visible
        await expect(page.locator(".mx_ReplyPreview")).toBeVisible();

        // now click on the permalink for Permalink me
        const tile = page.locator(".mx_EventTile").filter({ hasText: "Permalink me" });
        await tile.hover();
        await tile.locator("a").dispatchEvent("click");

        // make sure it is now selected with the little green marker
        await expect(tile).toBeVisible();
        await expect
            .poll(() => tile.locator(".mx_EventTile_line").evaluate((line) => getComputedStyle(line).boxShadow))
            .not.toBe("none");

        // ensure the reply-to does not disappear
        await expect(page.locator(".mx_ReplyPreview")).toBeVisible();
    });
});
