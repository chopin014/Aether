import { type Page } from "@playwright/test";

import { test, expect } from "../../element-web-test";

const PREVIEW_URL_PATTERN = /.*\/_matrix\/(client\/v1\/media|media\/v3)\/preview_url.*/;
const LINK = "https://example.org/page";

/**
 * Serves the homeserver's previews.
 * @returns the links it was asked about.
 */
async function mockHomeserverPreviews(page: Page): Promise<string[]> {
    const asked: string[] = [];
    await page.route(PREVIEW_URL_PATTERN, (route, request) => {
        asked.push(new URL(request.url()).searchParams.get("url")!);
        return route.fulfill({ json: { "og:title": "From the homeserver", "og:site_name": "example.org" } });
    });
    return asked;
}

test.describe("Link previews", () => {
    test.use({ displayName: "Alice" });

    test("shows what the homeserver knows about a link, below the link itself", async ({ page, app, user }) => {
        const asked = await mockHomeserverPreviews(page);
        const roomId = await app.client.createRoom({ name: "Test room" });
        await app.viewRoomById(roomId);
        await app.client.sendMessage(roomId, `Look at ${LINK}`);

        const tile = page.locator(".mx_EventTile").last();
        await expect(tile.getByRole("link", { name: "From the homeserver" })).toHaveAttribute("href", LINK);
        await expect(tile.getByRole("link", { name: LINK, exact: true })).toBeVisible();
        expect(asked).toEqual([LINK]);
    });

    test.describe("in an encrypted room", () => {
        test.use({
            room: async ({ app, user }, use) => {
                const roomId = await app.client.createRoom({
                    name: "Private",
                    initial_state: [
                        { type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } },
                    ],
                });
                await use({ roomId });
            },
        });

        test("shows the preview that came with a message, and tells nobody", async ({ page, app, room }) => {
            const asked = await mockHomeserverPreviews(page);
            await app.viewRoomById(room.roomId);
            await app.client.sendMessage(room.roomId, {
                "msgtype": "m.text",
                "body": `Look at ${LINK}`,
                "com.beeper.linkpreviews": [{ "matched_url": LINK, "og:url": LINK, "og:title": "From the sender" }],
            });

            const tile = page.locator(".mx_EventTile").last();
            await expect(tile.getByRole("link", { name: "From the sender" })).toBeVisible();
            expect(asked).toEqual([]);
        });

        test("asks before it tells the homeserver about a link", async ({ page, app, room }) => {
            const asked = await mockHomeserverPreviews(page);
            await app.viewRoomById(room.roomId);
            await app.client.sendMessage(room.roomId, `Look at ${LINK}`);

            const tile = page.locator(".mx_EventTile").last();
            await tile.hover();
            const show = tile.getByRole("button", { name: "Show preview" });
            await expect(show).toBeVisible();
            expect(asked).toEqual([]);

            await show.click();
            await expect(tile.getByRole("link", { name: "From the homeserver" })).toBeVisible();
            expect(asked).toEqual([LINK]);
        });
    });
});
