/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { act, render, screen } from "test-utils-rtl";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import type { I18nApi } from "@element-hq/element-web-module-api";
import {
    getMockClientWithEventEmitter,
    getRoomContext,
    mkEvent,
    mkRoom,
    mockClientMethodsUser,
    mockPlatformPeg,
    unmockPlatformPeg,
} from "test-utils";

import MatrixClientContext from "../../../contexts/MatrixClientContext";
import { ScopedRoomContextProvider } from "../../../contexts/ScopedRoomContext";
import EditorStateTransfer from "../../../utils/EditorStateTransfer";
import BasePlatform from "../../../BasePlatform";
import SettingsStore from "../../../settings/SettingsStore";
import type { ModuleApi } from "../../../modules/Api";
import { type RoomMessageEventContent } from "matrix-js-sdk/src/types";
import { EditMessageComposerWrapper } from "./EditMessageComposerWrapper";

const LINK = "https://example.org/bundled";
const BUNDLE_ENTRY = {
    "matrix:matched_url": LINK,
    "og:title": "Bundled preview",
    "og:description": "Came from the event",
};

/**
 * The props each composer was last rendered with. The wrapper's only job is to wire the URL
 * preview view model into whichever composer is in use, so the tests drive the callbacks it
 * hands down rather than a real composer. Each stand-in keeps the textbox role its real
 * counterpart has so the tests can find it the way a user would.
 */
interface ComposerProps {
    updateUrlPreviews?: (arg: never) => void;
    attachBundles?: (content: RoomMessageEventContent) => Promise<boolean>;
    isUrlPreviewsModified?: boolean;
}
const plainComposerProps = vi.fn<(props: ComposerProps) => void>();
const wysiwygComposerProps = vi.fn<(props: ComposerProps) => void>();

const PLAIN_COMPOSER_LABEL = "Edit message";
const WYSIWYG_COMPOSER_LABEL = "Edit message with rich text";

vi.mock("./EditMessageComposer", () => ({
    default: (props: ComposerProps) => {
        plainComposerProps(props);
        return <div role="textbox" aria-label="Edit message" />;
    },
}));

vi.mock("./wysiwyg_composer", () => ({
    EditWysiwygComposer: (props: ComposerProps) => {
        wysiwygComposerProps(props);
        return <div role="textbox" aria-label="Edit message with rich text" />;
    },
}));

function lastProps(composer: typeof plainComposerProps): ComposerProps {
    expect(composer).toHaveBeenCalled();
    return composer.mock.lastCall![0];
}

describe("<EditMessageComposerWrapper />", () => {
    let client: MatrixClient;
    let originalMxModuleApi: ModuleApi;
    /** Settings enabled for the duration of a single test. */
    let enabledSettings: string[];

    beforeEach(() => {
        enabledSettings = [];
        plainComposerProps.mockClear();
        wysiwygComposerProps.mockClear();

        originalMxModuleApi = window.mxModuleApi;
        window.mxModuleApi = { i18n: {} as I18nApi } as ModuleApi;

        client = getMockClientWithEventEmitter({
            ...mockClientMethodsUser(),
            getRoom: vi.fn().mockReturnValue(null),
        });

        const realGetValue = SettingsStore.getValue;
        vi.spyOn(SettingsStore, "getValue").mockImplementation((settingName, roomId, excludeDefault) => {
            if (enabledSettings.includes(settingName)) return true;
            return realGetValue(settingName, roomId, excludeDefault);
        });
    });

    afterEach(() => {
        window.mxModuleApi = originalMxModuleApi;
        unmockPlatformPeg();
        vi.restoreAllMocks();
    });

    function renderWrapper(content: object = { msgtype: "m.text", body: "original message" }): void {
        const editState = new EditorStateTransfer(
            mkEvent({ event: true, type: "m.room.message", user: "@alice:server.org", content }),
        );
        const room = mkRoom(client, "!foo:bar");
        vi.mocked(client.getRoom).mockReturnValue(room);
        render(<EditMessageComposerWrapper mxClient={client} editState={editState} />, {
            wrapper: ({ children }) => (
                <MatrixClientContext.Provider value={client}>
                    <ScopedRoomContextProvider roomId="!foo:bar" {...getRoomContext(room, { showUrlPreview: true })}>
                        {children}
                    </ScopedRoomContextProvider>
                </MatrixClientContext.Provider>
            ),
        });
    }

    it("should render the plain composer by default", () => {
        renderWrapper();
        expect(screen.getByRole("textbox", { name: PLAIN_COMPOSER_LABEL })).toBeInTheDocument();
        expect(screen.queryByRole("textbox", { name: WYSIWYG_COMPOSER_LABEL })).not.toBeInTheDocument();
        expect(lastProps(plainComposerProps).isUrlPreviewsModified).toBe(false);
    });

    it("should render the wysiwyg composer when that composer is enabled", () => {
        enabledSettings.push("feature_wysiwyg_composer");
        renderWrapper();
        expect(screen.getByRole("textbox", { name: WYSIWYG_COMPOSER_LABEL })).toBeInTheDocument();
        expect(screen.queryByRole("textbox", { name: PLAIN_COMPOSER_LABEL })).not.toBeInTheDocument();
        expect(lastProps(wysiwygComposerProps).isUrlPreviewsModified).toBe(false);
    });

    const attached = async (body: string): Promise<unknown> => {
        const newContent = { msgtype: "m.text", body } as RoomMessageEventContent;
        await expect(lastProps(plainComposerProps).attachBundles!(newContent)).resolves.toBe(false);
        return (newContent as unknown as Record<string, unknown>)["m.url_previews"];
    };
    const sent = { "msgtype": "m.text", "body": `Look at ${LINK}`, "m.url_previews": [BUNDLE_ENTRY] };

    it("shows the previews that the message was sent with", () => {
        renderWrapper(sent);
        expect(screen.getByText("Bundled preview")).toBeInTheDocument();
        expect(lastProps(plainComposerProps).isUrlPreviewsModified).toBe(false);
    });

    it("sends them again as they were", async () => {
        renderWrapper(sent);
        await expect(attached(`See ${LINK}`)).resolves.toEqual([BUNDLE_ENTRY]);
    });

    it("sends the message without a preview that was removed", async () => {
        renderWrapper(sent);
        act(() => screen.getByRole("button", { name: "Send without the preview" }).click());
        expect(screen.queryByText("Bundled preview")).not.toBeInTheDocument();
        expect(lastProps(plainComposerProps).isUrlPreviewsModified).toBe(true);
        await expect(attached(sent.body)).resolves.toEqual([]);
    });

    it("sends the message without the preview of a link that was deleted", async () => {
        renderWrapper(sent);
        act(() => lastProps(plainComposerProps).updateUrlPreviews!({ contentPlainText: "No link" } as never));
        expect(screen.queryByText("Bundled preview")).not.toBeInTheDocument();
        await expect(attached("No link")).resolves.toEqual([]);
    });

    it("says nothing about previews in a message that did not", async () => {
        renderWrapper({ msgtype: "m.text", body: LINK });
        await expect(attached(LINK)).resolves.toBeUndefined();
    });

    it("makes a preview for a link that is new, from what the rich text editor reports", async () => {
        const body = new TextEncoder().encode(
            "<html><head><title>A new page to read</title></head><body></body></html>",
        );
        vi.spyOn(BasePlatform.prototype, "canFetchLinkPreviews", "get").mockReturnValue(true);
        mockPlatformPeg({
            fetchForLinkPreview: vi.fn(async (url, kind) =>
                kind === "page"
                    ? { status: 200, url, contentType: "text/html", body }
                    : { status: 404, url, contentType: "", body: new Uint8Array() },
            ),
        });
        enabledSettings.push("feature_wysiwyg_composer");
        renderWrapper();
        act(() => lastProps(wysiwygComposerProps).updateUrlPreviews!("<p>https://example.org/new</p>" as never));
        await expect(screen.findByText("A new page to read")).resolves.toBeInTheDocument();
    });
});
