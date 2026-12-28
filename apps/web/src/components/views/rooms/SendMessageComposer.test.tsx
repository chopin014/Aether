/*
Copyright 2024 New Vector Ltd.
Copyright 2020 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, waitFor } from "test-utils-rtl";
import { type MatrixClient, MsgType, type Room } from "matrix-js-sdk/src/matrix";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";
import userEvent from "@testing-library/user-event";
import { createTestClient, mkEvent, mkStubRoom, stubClient, mockPlatformPeg } from "test-utils";
import { addTextToComposer } from "./__mocks__/composer.ts";

import SendMessageComposer, { createMessageContent, isQuickReaction } from "./SendMessageComposer";
import MatrixClientContext from "../../../contexts/MatrixClientContext";
import { type RoomContextType, TimelineRenderingType, MainSplitContentType } from "../../../contexts/RoomContext";
import EditorModel from "../../../editor/model";
import { createPartCreator } from "../../../editor/__mocks__";
import { MatrixClientPeg } from "../../../MatrixClientPeg";
import defaultDispatcher from "../../../dispatcher/dispatcher";
import { Action } from "../../../dispatcher/actions";
import { ComposerType } from "../../../dispatcher/payloads/ComposerInsertPayload";
import DocumentOffset from "../../../editor/offset";
import { Layout } from "../../../settings/enums/Layout";
import { doMaybeLocalRoomAction } from "../../../utils/local-room";
import { ScopedRoomContextProvider } from "../../../contexts/ScopedRoomContext.tsx";
import { SDKContextClass } from "../../../contexts/SDKContextClass";
import { RoomUploadContextProvider } from "../../../viewmodels/room/RoomUploadViewModel.tsx";
import { MessageComposerUrlPreviewViewModel } from "../../../viewmodels/composer/MessageComposerUrlPreviewViewModel.ts";
import { SDKContext } from "../../../contexts/SDKContext.ts";
import { UrlPreviewApi } from "../../../modules/UrlPreviewApi.ts";
import { attachUrlPreviews } from "../../../utils/messages";
import { ROOM_SWITCH_MARK_PREFIX, type RoomSwitchMarksWindow } from "../../../performance/RoomSwitchPerformance";
import { composerKeyBuffer } from "../../../performance/ComposerKeyBuffer";

vi.mock("../../../utils/local-room", () => ({
    doMaybeLocalRoomAction: vi.fn(),
}));

// Wrapped rather than replaced: every other test relies on the real attach behaviour, only the
// cancellation test below overrides it.
vi.mock("../../../utils/messages", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../../utils/messages")>();
    return { ...actual, attachUrlPreviews: vi.fn(actual.attachUrlPreviews) };
});

describe("<SendMessageComposer/>", () => {
    const defaultRoomContext: RoomContextType = {
        roomViewStore: SDKContextClass.instance.roomViewStore,
        roomLoading: true,
        peekAndSummaryLoading: false,
        shouldPeek: true,
        membersLoaded: false,
        numUnreadMessages: 0,
        canPeek: false,
        showApps: false,
        isPeeking: false,
        showRightPanel: true,
        joining: false,
        atEndOfLiveTimeline: true,
        showTopUnreadMessagesBar: false,
        statusBarVisible: false,
        canReact: false,
        canSendMessages: false,
        layout: Layout.Group,
        lowBandwidth: false,
        alwaysShowTimestamps: false,
        showTwelveHourTimestamps: false,
        userTimezone: undefined,
        readMarkerInViewThresholdMs: 3000,
        readMarkerOutOfViewThresholdMs: 30000,
        showHiddenEvents: false,
        showReadReceipts: true,
        showRedactions: true,
        showJoinLeaves: true,
        showAvatarChanges: true,
        showDisplaynameChanges: true,
        showUrlPreview: false,
        matrixClientIsReady: false,
        timelineRenderingType: TimelineRenderingType.Room,
        mainSplitContentType: MainSplitContentType.Timeline,
        liveTimeline: undefined,
        canSelfRedact: false,
        resizing: false,
        narrow: false,
        msc3946ProcessDynamicPredecessor: false,
        promptAskToJoin: false,
        isRoomEncrypted: false,
    };
    describe("createMessageContent", () => {
        it("sends plaintext messages correctly", async () => {
            const model = new EditorModel([], createPartCreator());
            const documentOffset = new DocumentOffset(11, true);
            await model.update("hello world", "insertText", documentOffset);

            const content = createMessageContent("@alice:test", model, undefined, undefined);

            expect(content).toEqual({
                "body": "hello world",
                "msgtype": "m.text",
                "m.mentions": {},
            });
        });

        it("sends markdown messages correctly", async () => {
            const model = new EditorModel([], createPartCreator());
            const documentOffset = new DocumentOffset(13, true);
            await model.update("hello *world*", "insertText", documentOffset);

            const content = createMessageContent("@alice:test", model, undefined, undefined);

            expect(content).toEqual({
                "body": "hello *world*",
                "msgtype": "m.text",
                "format": "org.matrix.custom.html",
                "formatted_body": "hello <em>world</em>",
                "m.mentions": {},
            });
        });

        it("strips /me from messages and marks them as m.emote accordingly", async () => {
            const model = new EditorModel([], createPartCreator());
            const documentOffset = new DocumentOffset(22, true);
            await model.update("/me blinks __quickly__", "insertText", documentOffset);

            const content = createMessageContent("@alice:test", model, undefined, undefined);

            expect(content).toEqual({
                "body": "blinks __quickly__",
                "msgtype": "m.emote",
                "format": "org.matrix.custom.html",
                "formatted_body": "blinks <strong>quickly</strong>",
                "m.mentions": {},
            });
        });

        it("allows emoting with non-text parts", async () => {
            const model = new EditorModel([], createPartCreator());
            const documentOffset = new DocumentOffset(16, true);
            await model.update("/me ✨sparkles✨", "insertText", documentOffset);
            expect(model.parts.length).toEqual(4); // Emoji count as non-text

            const content = createMessageContent("@alice:test", model, undefined, undefined);

            expect(content).toEqual({
                "body": "✨sparkles✨",
                "msgtype": "m.emote",
                "m.mentions": {},
            });
        });

        it("allows sending double-slash escaped slash commands correctly", async () => {
            const model = new EditorModel([], createPartCreator());
            const documentOffset = new DocumentOffset(32, true);

            await model.update("//dev/null is my favourite place", "insertText", documentOffset);

            const content = createMessageContent("@alice:test", model, undefined, undefined);

            expect(content).toEqual({
                "body": "/dev/null is my favourite place",
                "msgtype": "m.text",
                "m.mentions": {},
            });
        });
    });

    describe("functions correctly mounted", () => {
        const mockClient = createTestClient();
        vi.spyOn(MatrixClientPeg, "get").mockReturnValue(mockClient);
        const mockRoom = mkStubRoom("myfakeroom", "myfakeroom", mockClient) as any;
        const mockEvent = mkEvent({
            type: "m.room.message",
            room: "myfakeroom",
            user: "myfakeuser",
            content: { msgtype: "m.text", body: "Replying to this" },
            event: true,
        });
        mockRoom.findEventById = vi.fn((eventId) => {
            return eventId === mockEvent.getId() ? mockEvent : null;
        });

        const spyDispatcher = vi.spyOn(defaultDispatcher, "dispatch");

        beforeEach(() => {
            localStorage.clear();
            // Note: unlike Jest, Vitest's mockReset() on a spy restores call-through to the
            // original implementation rather than stubbing it out, so re-apply a no-op
            // implementation to avoid a stray real dispatch crashing the test worker later.
            spyDispatcher.mockReset().mockImplementation(() => {});
        });

        const urlPreviewVm = new MessageComposerUrlPreviewViewModel({
            client: mockClient,
            visible: false,
            showTooltips: false,
            moduleUrlPreviewApi: new UrlPreviewApi(),
        });
        const defaultProps = {
            room: mockRoom,
            toggleStickerPickerOpen: vi.fn(),
        };
        const getRawComponent = (props = {}, roomContext = defaultRoomContext, client = mockClient) => (
            <MatrixClientContext.Provider value={client}>
                <ScopedRoomContextProvider room={mockRoom} {...roomContext}>
                    <RoomUploadContextProvider>
                        <SendMessageComposer {...defaultProps} {...props} urlPreviewVm={urlPreviewVm} />
                    </RoomUploadContextProvider>
                </ScopedRoomContextProvider>
            </MatrixClientContext.Provider>
        );
        const getComponent = (props = {}, roomContext = defaultRoomContext, client = mockClient) => {
            return render(getRawComponent(props, roomContext, client), {
                wrapper: ({ children }) => (
                    <SDKContext.Provider value={SDKContextClass.instance}>{children}</SDKContext.Provider>
                ),
            });
        };

        it("marks the room's composer ready for a page measuring room switches, but not a thread's", () => {
            const composerMarks = (): unknown[] =>
                performance
                    .getEntriesByName(ROOM_SWITCH_MARK_PREFIX + "composer", "mark")
                    .map((mark) => (mark as PerformanceMark).detail);
            (window as RoomSwitchMarksWindow).aetherRoomSwitchMarks = true;
            performance.clearMarks();
            try {
                const { unmount } = getComponent();
                expect(composerMarks()).toEqual([{ roomId: mockRoom.roomId }]);
                unmount();
                performance.clearMarks();

                getComponent({}, { ...defaultRoomContext, timelineRenderingType: TimelineRenderingType.Thread });

                expect(composerMarks()).toEqual([]);
            } finally {
                delete (window as RoomSwitchMarksWindow).aetherRoomSwitchMarks;
                performance.clearMarks();
            }
        });

        describe("keys typed before the room's composer was drawn", () => {
            const otherRoom = mkStubRoom("otherroom", "otherroom", mockClient) as any;
            const typeFor = (roomId: string, text: string): void => {
                composerKeyBuffer.expect(roomId);
                for (const key of text) expect(composerKeyBuffer.capture(key)).toBe(true);
                composerKeyBuffer.stopExpecting(roomId);
            };

            beforeEach(() => composerKeyBuffer.reset());

            it("adds them after the room's draft, once", () => {
                localStorage.setItem(
                    "mx_cider_state_myfakeroom",
                    JSON.stringify({ parts: [{ type: "plain", text: "Draft " }] }),
                );
                typeFor("myfakeroom", "hi");

                const first = getComponent();
                expect(first.container.textContent).toBe("Draft hi");
                first.unmount();

                // The next composer for the room has the draft with them, and does not add them again.
                expect(getComponent().container.textContent).toBe("Draft hi");
            });

            it("gives each room only its own keys through rapid switches from one room to another and back", () => {
                // A is opened and a key typed before its composer appears, then B, then A again.
                composerKeyBuffer.expect("myfakeroom");
                composerKeyBuffer.capture("a");
                composerKeyBuffer.stopExpecting("myfakeroom");
                composerKeyBuffer.expect("otherroom");
                composerKeyBuffer.capture("b");
                composerKeyBuffer.stopExpecting("otherroom");
                composerKeyBuffer.expect("myfakeroom");
                composerKeyBuffer.capture("c");
                composerKeyBuffer.stopExpecting("myfakeroom");

                const a = getComponent();
                expect(a.container.textContent).toBe("ac");
                a.unmount();
                const b = getComponent({ room: otherRoom });
                expect(b.container.textContent).toBe("b");
                b.unmount();
                expect(getComponent().container.textContent).toBe("ac");
            });

            it("sends keys typed into it while another room is being drawn to that room", () => {
                const { container } = getComponent();
                const editor = container.querySelector(".mx_BasicMessageComposer_input")!;
                composerKeyBuffer.expect("otherroom");

                const typed = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true });
                editor.dispatchEvent(typed);
                expect(typed.defaultPrevented).toBe(true);
                // A shortcut is still this composer's.
                const paste = new KeyboardEvent("keydown", {
                    key: "v",
                    ctrlKey: true,
                    bubbles: true,
                    cancelable: true,
                });
                editor.dispatchEvent(paste);
                expect(paste.defaultPrevented).toBe(false);

                composerKeyBuffer.stopExpecting("otherroom");
                expect(composerKeyBuffer.take("otherroom")).toBe("x");
                expect(composerKeyBuffer.take("myfakeroom")).toBe("");
                // Once no other room is awaited, keys are typed here as usual.
                const own = new KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true });
                editor.dispatchEvent(own);
                expect(own.defaultPrevented).toBe(false);
            });

            it("leaves them for the room's own composer, not a thread's", () => {
                typeFor("myfakeroom", "x");
                const thread = getComponent(
                    {},
                    { ...defaultRoomContext, timelineRenderingType: TimelineRenderingType.Thread },
                );
                expect(thread.container.textContent).toBe("");
                thread.unmount();
                expect(getComponent().container.textContent).toBe("x");
            });

            describe("while another room is being opened", () => {
                // As in a browser, keys, pastes and input method compositions go to whatever has focus.
                const focused = (): HTMLElement => (document.activeElement as HTMLElement | null) ?? document.body;
                // Lets a send started by a key reach the client, as it would after attachUrlPreviews.
                const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
                const clipboard = (text: string): DataTransfer =>
                    ({
                        types: ["text/plain"],
                        files: [],
                        getData: (type: string) => (type === "text/plain" ? text : ""),
                    }) as unknown as DataTransfer;

                /** Draws this room's composer with a draft and focus in it, then starts opening another room. */
                const leaveWithDraft = (draft: string): ReturnType<typeof getComponent> => {
                    vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                        <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>) => fn(roomId),
                    );
                    mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });
                    localStorage.setItem(
                        "mx_cider_state_myfakeroom",
                        JSON.stringify({ parts: [{ type: "plain", text: draft }] }),
                    );
                    const result = getComponent();
                    const editor = result.container.querySelector<HTMLElement>(".mx_BasicMessageComposer_input")!;
                    expect(document.activeElement).toBe(editor);
                    composerKeyBuffer.expect("otherroom");
                    return result;
                };

                beforeEach(() => vi.mocked(mockClient.sendMessage).mockClear());

                it("does not send this room's draft on Enter", async () => {
                    const { container } = leaveWithDraft("Draft");

                    await userEvent.keyboard("{Enter}");
                    // Not even should the key reach this composer.
                    const enter = fireEvent.keyDown(container.querySelector(".mx_BasicMessageComposer_input")!, {
                        key: "Enter",
                    });
                    await settle();

                    expect(mockClient.sendMessage).not.toHaveBeenCalled();
                    expect(enter).toBe(false);
                    expect(container.textContent).toBe("Draft");
                });

                it("applies Backspace to what is kept for the other room, not to this room's draft", async () => {
                    const { container } = leaveWithDraft("Draft");
                    const editor = container.querySelector<HTMLElement>(".mx_BasicMessageComposer_input")!;
                    composerKeyBuffer.capture("x");
                    composerKeyBuffer.capture("y");

                    await userEvent.keyboard("{Backspace}");
                    // Should the key reach this composer, it still goes to the other room, and the editor does not
                    // delete anything.
                    const backspace = fireEvent.keyDown(editor, { key: "Backspace" });

                    // Not prevented, its default action would delete the last character of this room's draft.
                    expect(backspace).toBe(false);
                    expect(container.textContent).toBe("Draft");
                    composerKeyBuffer.stopExpecting("otherroom");
                    expect(composerKeyBuffer.take("otherroom")).toBe("x");
                });

                it("keeps a paste for the other room, not in this room's draft", async () => {
                    const { container } = leaveWithDraft("Draft");

                    await userEvent.paste("pasted");
                    expect(container.textContent).toBe("Draft");
                    // Should the paste reach this composer, it goes to the other room as plain text.
                    fireEvent.paste(container.querySelector(".mx_BasicMessageComposer_input")!, {
                        clipboardData: clipboard("pasted"),
                    });

                    expect(container.textContent).toBe("Draft");
                    composerKeyBuffer.stopExpecting("otherroom");
                    expect(composerKeyBuffer.take("otherroom")).toBe("pasted");
                });

                it("does not let an input method composition land in this room's draft", async () => {
                    const { container } = leaveWithDraft("Draft");
                    const editor = container.querySelector<HTMLElement>(".mx_BasicMessageComposer_input")!;

                    // An input method composes into the element with focus: the editor, should it have kept it.
                    const compose = async (text: string): Promise<void> => {
                        const target = focused();
                        fireEvent.compositionStart(target);
                        if (target === editor) {
                            const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
                            let textNode = walker.nextNode() as Text;
                            while (walker.nextNode()) textNode = walker.currentNode as Text;
                            textNode.data += text;
                            document.getSelection()!.collapse(textNode, textNode.data.length);
                        }
                        fireEvent.compositionEnd(target);
                        await settle();
                    };
                    await compose("漢字");
                    // Nor can focus come back to it meanwhile.
                    editor.focus();
                    await compose("漢字");

                    expect(container.textContent).toBe("Draft");
                    expect(document.activeElement).not.toBe(editor);
                });

                it("adds a paste kept for the room with its line breaks when its composer is drawn", () => {
                    composerKeyBuffer.expect("myfakeroom");
                    composerKeyBuffer.insert("one\ntwo");
                    composerKeyBuffer.stopExpecting("myfakeroom");

                    const { container } = getComponent();

                    // One line each.
                    const lines = container.querySelector(".mx_BasicMessageComposer_input")!.children;
                    expect(Array.from(lines, (line) => line.textContent)).toEqual(["one", "two"]);
                });

                it("gives focus back should the other room not be opened after all", async () => {
                    const { container } = leaveWithDraft("Draft");
                    const editor = container.querySelector<HTMLElement>(".mx_BasicMessageComposer_input")!;
                    expect(document.activeElement).not.toBe(editor);

                    composerKeyBuffer.stopExpecting("otherroom");
                    await Promise.resolve();

                    expect(document.activeElement).toBe(editor);
                });
            });
        });

        it("renders text and placeholder correctly", () => {
            const { container } = getComponent({ placeholder: "placeholder string" });

            expect(container.querySelectorAll('[aria-label="placeholder string"]')).toHaveLength(1);

            addTextToComposer(container, "Test Text");

            expect(container.textContent).toBe("Test Text");
        });

        it("correctly persists state to and from localStorage", () => {
            const props = { replyToEvent: mockEvent };
            let { container, unmount } = getComponent(props);

            addTextToComposer(container, "Test Text");

            const key = "mx_cider_state_myfakeroom";

            expect(container.textContent).toBe("Test Text");
            expect(localStorage.getItem(key)).toBeNull();

            // ensure the right state was persisted to localStorage
            unmount();
            expect(JSON.parse(localStorage.getItem(key)!)).toStrictEqual({
                parts: [{ type: "plain", text: "Test Text" }],
                replyEventId: mockEvent.getId(),
            });

            // ensure the correct model is re-loaded
            ({ container, unmount } = getComponent(props));
            expect(container.textContent).toBe("Test Text");
            expect(spyDispatcher).toHaveBeenCalledWith({
                action: "reply_to_event",
                event: mockEvent,
                context: TimelineRenderingType.Room,
            });

            // now try with localStorage wiped out
            unmount();
            localStorage.removeItem(key);
            ({ container } = getComponent(props));
            expect(container.textContent).toBe("");
        });

        it("restores the draft when replaced by another composer for the same room in the same render", () => {
            const { container, rerender, unmount } = render(<div key="rightPanel">{getRawComponent()}</div>, {
                wrapper: ({ children }) => (
                    <SDKContext.Provider value={SDKContextClass.instance}>{children}</SDKContext.Provider>
                ),
            });
            addTextToComposer(container, "Notes from call");

            rerender(<div key="main">{getRawComponent()}</div>);
            expect(container.textContent).toBe("Notes from call");

            // the replacement composer should persist the draft again when it unmounts
            unmount();
            expect(JSON.parse(localStorage.getItem("mx_cider_state_myfakeroom")!)).toStrictEqual({
                parts: [{ type: "plain", text: "Notes from call" }],
            });
        });

        it("persists state correctly without replyToEvent onbeforeunload", () => {
            const { container } = getComponent();

            addTextToComposer(container, "Hello World");

            const key = "mx_cider_state_myfakeroom";

            expect(container.textContent).toBe("Hello World");
            expect(localStorage.getItem(key)).toBeNull();

            // ensure the right state was persisted to localStorage
            window.dispatchEvent(new Event("beforeunload"));
            expect(JSON.parse(localStorage.getItem(key)!)).toStrictEqual({
                parts: [{ type: "plain", text: "Hello World" }],
            });
        });

        it("persists to session history upon sending", async () => {
            mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });

            const { container } = getComponent({ replyToEvent: mockEvent });

            addTextToComposer(container, "This is a message");
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            await waitFor(() => {
                expect(spyDispatcher).toHaveBeenCalledWith({
                    action: "reply_to_event",
                    event: null,
                    context: TimelineRenderingType.Room,
                });
            });

            expect(container.textContent).toBe("");
            const str = sessionStorage.getItem(`mx_cider_history_${mockRoom.roomId}[0]`)!;
            expect(JSON.parse(str)).toStrictEqual({
                parts: [{ type: "plain", text: "This is a message" }],
                replyEventId: mockEvent.getId(),
            });
        });

        it("correctly sends a message", async () => {
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>, _client?: MatrixClient) => {
                    return fn(roomId);
                },
            );

            mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });
            const { container } = getComponent();

            addTextToComposer(container, "test message");
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            // sending awaits attachUrlPreviews, so the message goes out a tick after the keypress
            await waitFor(() =>
                expect(mockClient.sendMessage).toHaveBeenCalledWith("myfakeroom", null, {
                    "body": "test message",
                    "msgtype": MsgType.Text,
                    "m.mentions": {},
                }),
            );
        });

        it("sends a custom emoji chosen in the picker as other Matrix apps do", async () => {
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>, _client?: MatrixClient) => {
                    return fn(roomId);
                },
            );
            mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });
            const { container } = getComponent();

            addTextToComposer(container, "nice ");
            // The dispatcher is stubbed in these tests, so the payload goes through the real one directly.
            const dispatch = Object.getPrototypeOf(defaultDispatcher).dispatch as typeof defaultDispatcher.dispatch;
            dispatch.call(
                defaultDispatcher,
                {
                    action: Action.ComposerInsert,
                    text: ":gg:",
                    customEmoji: { shortcode: "gg", url: "mxc://hs/gg" },
                    timelineRenderingType: TimelineRenderingType.Room,
                    composerType: ComposerType.Send,
                },
                true,
            );
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            await waitFor(() =>
                expect(mockClient.sendMessage).toHaveBeenCalledWith("myfakeroom", null, {
                    "body": "nice :gg:",
                    "msgtype": MsgType.Text,
                    "format": "org.matrix.custom.html",
                    // The Markdown step writes the tag back out in its own spelling, which means the same.
                    "formatted_body":
                        'nice <img data-mx-emoticon="" src="mxc://hs/gg" alt=":gg:" title=":gg:" height="32">',
                    "m.mentions": {},
                }),
            );
        });

        // Attaching the previews can take a while in an encrypted room, and the user may cancel the
        // pending message in the meantime; the message must then not be sent after all.
        it("does not send the message when attaching the previews reports a cancellation", async () => {
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>, _client?: MatrixClient) => {
                    return fn(roomId);
                },
            );
            vi.mocked(attachUrlPreviews).mockResolvedValueOnce(true);

            const { container } = getComponent();

            addTextToComposer(container, "cancelled message");
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            await waitFor(() => expect(attachUrlPreviews).toHaveBeenCalled());
            // The client mock is shared across the suite, so look for this message specifically
            // rather than asserting that nothing at all was sent.
            expect(mockClient.sendMessage).not.toHaveBeenCalledWith(
                "myfakeroom",
                null,
                expect.objectContaining({ body: "cancelled message" }),
            );
        });

        it("correctly sends a reply using a slash command", async () => {
            stubClient();
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>, _client?: MatrixClient) => {
                    return fn(roomId);
                },
            );

            const replyToEvent = mkEvent({
                type: "m.room.message",
                user: "@bob:test",
                room: "!abc:test",
                content: { "m.mentions": {} },
                event: true,
            });

            mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });
            const { container } = getComponent({ replyToEvent });

            addTextToComposer(container, "/tableflip");
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            await waitFor(() =>
                expect(mockClient.sendMessage).toHaveBeenCalledWith("myfakeroom", null, {
                    "body": "(╯°□°）╯︵ ┻━┻",
                    "msgtype": MsgType.Text,
                    "m.mentions": {
                        user_ids: ["@bob:test"],
                    },
                    "m.relates_to": {
                        "m.in_reply_to": {
                            event_id: replyToEvent.getId(),
                        },
                    },
                }),
            );
        });

        it("shows chat effects on message sending", async () => {
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>, _client?: MatrixClient) => {
                    return fn(roomId);
                },
            );

            mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });
            const { container } = getComponent();

            addTextToComposer(container, "🎉");
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            await waitFor(() =>
                expect(mockClient.sendMessage).toHaveBeenCalledWith("myfakeroom", null, {
                    "body": "🎉",
                    "msgtype": MsgType.Text,
                    "m.mentions": {},
                }),
            );

            await waitFor(() =>
                expect(defaultDispatcher.dispatch).toHaveBeenCalledWith({ action: `effects.confetti` }),
            );
        });

        it("not to send chat effects on message sending for threads", async () => {
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T,>(roomId: string, fn: (actualRoomId: string) => Promise<T>, _client?: MatrixClient) => {
                    return fn(roomId);
                },
            );

            mockPlatformPeg({ overrideBrowserShortcuts: vi.fn().mockReturnValue(false) });
            const { container } = getComponent({
                relation: {
                    rel_type: "m.thread",
                    event_id: "$yolo",
                    is_falling_back: true,
                },
            });

            addTextToComposer(container, "🎉");
            fireEvent.keyDown(container.querySelector(".mx_SendMessageComposer")!, { key: "Enter" });

            await waitFor(() =>
                expect(mockClient.sendMessage).toHaveBeenCalledWith("myfakeroom", "$yolo", {
                    "body": "🎉",
                    "msgtype": MsgType.Text,
                    "m.mentions": {},
                    "m.relates_to": {
                        event_id: "$yolo",
                        is_falling_back: true,
                        rel_type: "m.thread",
                    },
                }),
            );

            expect(defaultDispatcher.dispatch).not.toHaveBeenCalledWith({ action: `effects.confetti` });
        });
    });

    describe("isQuickReaction", () => {
        it("correctly detects quick reaction", async () => {
            const model = new EditorModel([], createPartCreator());
            await model.update("+😊", "insertText", new DocumentOffset(3, true));

            const isReaction = isQuickReaction(model);

            expect(isReaction).toBeTruthy();
        });

        it("correctly detects quick reaction with space", async () => {
            const model = new EditorModel([], createPartCreator());
            await model.update("+ 😊", "insertText", new DocumentOffset(4, true));

            const isReaction = isQuickReaction(model);

            expect(isReaction).toBeTruthy();
        });

        it("correctly rejects quick reaction with extra text", async () => {
            const model = new EditorModel([], createPartCreator());
            const model2 = new EditorModel([], createPartCreator());
            const model3 = new EditorModel([], createPartCreator());
            const model4 = new EditorModel([], createPartCreator());
            await model.update("+😊hello", "insertText", new DocumentOffset(8, true));
            await model2.update(" +😊", "insertText", new DocumentOffset(4, true));
            await model3.update("+ 😊😊", "insertText", new DocumentOffset(6, true));
            await model4.update("+smiley", "insertText", new DocumentOffset(7, true));

            expect(isQuickReaction(model)).toBeFalsy();
            expect(isQuickReaction(model2)).toBeFalsy();
            expect(isQuickReaction(model3)).toBeFalsy();
            expect(isQuickReaction(model4)).toBeFalsy();
        });
    });

    describe("fetching missing encryption keys once a room is open", () => {
        const open = (
            memberCount: number,
            encrypted = true,
        ): { crypto: CryptoApi; unmount: () => void; room: Room } => {
            const cli = stubClient();
            cli.isRoomEncrypted = vi.fn().mockReturnValue(encrypted);
            const room = mkStubRoom("!roomId:server", "Room", cli);
            vi.mocked(room.getJoinedMemberCount).mockReturnValue(memberCount);
            const urlPreviewVm = new MessageComposerUrlPreviewViewModel({
                client: cli,
                visible: false,
                showTooltips: false,
                moduleUrlPreviewApi: new UrlPreviewApi(),
            });
            vi.useFakeTimers();
            const { unmount } = render(
                <MatrixClientContext.Provider value={cli}>
                    <ScopedRoomContextProvider
                        {...({ room, timelineRenderingType: TimelineRenderingType.Room } as unknown as RoomContextType)}
                    >
                        <RoomUploadContextProvider>
                            <SendMessageComposer
                                room={room}
                                toggleStickerPickerOpen={vi.fn()}
                                urlPreviewVm={urlPreviewVm}
                            />
                        </RoomUploadContextProvider>
                    </ScopedRoomContextProvider>
                </MatrixClientContext.Provider>,
                {
                    wrapper: ({ children }) => (
                        <SDKContext.Provider value={SDKContextClass.instance}>{children}</SDKContext.Provider>
                    ),
                },
            );
            return { crypto: cli.getCrypto()!, unmount, room };
        };
        afterEach(() => {
            vi.useRealTimers();
        });

        it("fetches them shortly after an encrypted room opens", () => {
            const { crypto, room } = open(10);
            expect(crypto.aetherFetchKeys).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1000);
            expect(crypto.aetherFetchKeys).toHaveBeenCalledExactlyOnceWith(room);
        });

        it("does not for a room only passed through", () => {
            const { crypto, unmount } = open(10);
            unmount();
            vi.advanceTimersByTime(1000);
            expect(crypto.aetherFetchKeys).not.toHaveBeenCalled();
        });

        it.each([
            ["a large room", 500, true],
            ["a room without encryption", 10, false],
        ])("does not for %s", (_what, memberCount, encrypted) => {
            const { crypto } = open(memberCount, encrypted);
            vi.advanceTimersByTime(1000);
            expect(crypto.aetherFetchKeys).not.toHaveBeenCalled();
        });
    });

    it("should call prepareToEncrypt when the user is typing", async () => {
        const cli = stubClient();
        const urlPreviewVm = new MessageComposerUrlPreviewViewModel({
            client: cli,
            visible: false,
            showTooltips: false,
            moduleUrlPreviewApi: new UrlPreviewApi(),
        });

        cli.isRoomEncrypted = vi.fn().mockReturnValue(true);
        const room = mkStubRoom("!roomId:server", "Room", cli);

        expect(cli.getCrypto()!.prepareToEncrypt).not.toHaveBeenCalled();

        const { container } = render(
            <MatrixClientContext.Provider value={cli}>
                <ScopedRoomContextProvider {...({ room } as unknown as RoomContextType)}>
                    <RoomUploadContextProvider>
                        <SendMessageComposer
                            room={room}
                            toggleStickerPickerOpen={vi.fn()}
                            urlPreviewVm={urlPreviewVm}
                        />
                    </RoomUploadContextProvider>
                </ScopedRoomContextProvider>
            </MatrixClientContext.Provider>,
            {
                wrapper: ({ children }) => (
                    <SDKContext.Provider value={SDKContextClass.instance}>{children}</SDKContext.Provider>
                ),
            },
        );

        const composer = container.querySelector<HTMLDivElement>(".mx_BasicMessageComposer_input")!;

        // Does not trigger on keydown as that'll cause false negatives for global shortcuts
        await userEvent.type(composer, "[ControlLeft>][KeyK][/ControlLeft]");
        expect(cli.getCrypto()!.prepareToEncrypt).not.toHaveBeenCalled();

        await userEvent.type(composer, "Hello");
        expect(cli.getCrypto()!.prepareToEncrypt).toHaveBeenCalled();
    });
});
