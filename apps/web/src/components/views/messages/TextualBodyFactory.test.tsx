/*
Copyright 2024 New Vector Ltd.
Copyright 2019-2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React, { type ComponentProps, type JSX, useEffect, useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach, type MockedObject } from "vitest";
import { type MatrixClient, type MatrixEvent, PushRuleKind, type Room } from "matrix-js-sdk/src/matrix";
import { act, fireEvent, render, screen, waitFor } from "test-utils-rtl";
import { PushProcessor } from "matrix-js-sdk/src/pushprocessor";
import { setMissingEntryGenerator } from "@element-hq/web-shared-components";

import { getMockClientWithEventEmitter, mkEvent, mkMessage, mkStubRoom, mockClientPushProcessor } from "test-utils";
import { getRoomContext } from "test-utils/room";
import DMRoomMap from "../../../utils/DMRoomMap";
import { TextualBodyFactory as TextualBody } from "./TextualBodyFactory";
import MatrixClientContext from "../../../contexts/MatrixClientContext";
import { MissingLinkPreviews } from "../../../link-previews/MissingLinkPreviews";
import RoomContext from "../../../contexts/RoomContext";
import { RoomPermalinkCreator } from "../../../utils/permalinks/Permalinks";
import { type MediaEventHelper } from "../../../utils/MediaEventHelper";
import { LinkPreviewCache } from "../../../link-previews/LinkPreviewCache";
import dis from "../../../dispatcher/dispatcher";
import { Action } from "../../../dispatcher/actions";

vi.mock("../../../hooks/useMediaVisible", () => ({
    __esModule: true,
    useMediaVisible: () => [true, vi.fn()],
}));

// Counts how often a message's body is derived (sanitised, linkified and highlighted), passing each call through.
const { bodyToNodeCalls } = vi.hoisted(() => ({ bodyToNodeCalls: { count: 0 } }));

vi.mock("../../../HtmlUtils", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../../HtmlUtils")>();
    return {
        ...actual,
        bodyToNode: (...args: Parameters<typeof actual.bodyToNode>) => {
            bodyToNodeCalls.count++;
            return actual.bodyToNode(...args);
        },
    };
});

const room1Id = "!room1:example.com";
const room2Id = "!room2:example.com";
const room2Name = "Room 2";

interface MkRoomTextMessageOpts {
    roomId?: string;
}

const mkRoomTextMessage = (body: string, mkRoomTextMessageOpts?: MkRoomTextMessageOpts): MatrixEvent => {
    return mkMessage({
        msg: body,
        room: mkRoomTextMessageOpts?.roomId ?? room1Id,
        user: "sender",
        event: true,
    });
};

const mkFormattedMessage = (body: string, formattedBody: string): MatrixEvent => {
    return mkMessage({
        msg: body,
        formattedMsg: formattedBody,
        format: "org.matrix.custom.html",
        room: room1Id,
        user: "sender",
        event: true,
    });
};

describe("<TextualBody />", () => {
    afterEach(() => {
        vi.spyOn(global.Math, "random").mockRestore();
        vi.restoreAllMocks();
    });

    let defaultRoom: Room;
    let otherRoom: Room;
    let defaultMatrixClient: MockedObject<MatrixClient>;

    const defaultEvent = mkEvent({
        type: "m.room.message",
        room: room1Id,
        user: "sender",
        content: {
            body: "winks",
            msgtype: "m.emote",
        },
        event: true,
    });

    const defaultProps: ComponentProps<typeof TextualBody> = {
        mxEvent: defaultEvent,
        highlights: [] as string[],
        highlightLink: "",
        onMessageAllowed: vi.fn(),
        mediaEventHelper: {} as MediaEventHelper,
    };

    beforeEach(() => {
        defaultMatrixClient = getMockClientWithEventEmitter({
            getRoom: (roomId: string | undefined) => {
                if (roomId === room1Id) return defaultRoom;
                if (roomId === room2Id) return otherRoom;
                return null;
            },
            getRooms: () => [defaultRoom, otherRoom],
            getAccountData: (): MatrixEvent | undefined => undefined,
            isGuest: () => false,
            mxcUrlToHttp: (s: string) => s,
            getUserId: () => "@user:example.com",
            fetchRoomEvent: () => {
                throw new Error("MockClient event not found");
            },
        });
        // @ts-expect-error
        defaultMatrixClient.pushProcessor = new PushProcessor(defaultMatrixClient);

        defaultRoom = mkStubRoom(room1Id, "test room", defaultMatrixClient);
        otherRoom = mkStubRoom(room2Id, room2Name, defaultMatrixClient);

        vi.mocked(defaultRoom).findEventById.mockImplementation((eventId: string) => {
            if (eventId === defaultEvent.getId()) return defaultEvent;
            return undefined;
        });
        vi.spyOn(global.Math, "random").mockReturnValue(0.123456);
    });

    const getComponent = (
        props = {},
        matrixClient: MatrixClient = defaultMatrixClient,
        renderingFn?: any,
        roomContextOverrides: Partial<ReturnType<typeof getRoomContext>> = {},
    ) => {
        const mergedProps = { ...defaultProps, ...props };
        const room = matrixClient.getRoom(mergedProps.mxEvent.getRoomId()) ?? defaultRoom;
        const finalProps = {
            ...mergedProps,
            permalinkCreator: mergedProps.permalinkCreator ?? new RoomPermalinkCreator(room),
        };
        return (renderingFn ?? render)(
            <MatrixClientContext.Provider value={matrixClient}>
                <RoomContext.Provider value={getRoomContext(room, roomContextOverrides)}>
                    <TextualBody {...finalProps} />
                </RoomContext.Provider>
            </MatrixClientContext.Provider>,
        );
    };

    it("renders m.emote correctly", () => {
        DMRoomMap.makeShared(defaultMatrixClient);

        const ev = mkEvent({
            type: "m.room.message",
            room: room1Id,
            user: "sender",
            content: {
                body: "winks",
                msgtype: "m.emote",
            },
            event: true,
        });

        const { container } = getComponent({ mxEvent: ev });
        expect(container).toHaveTextContent("* sender winks");
        const content = container.querySelector(".mx_EventTile_body");
        expect(content).toMatchSnapshot();
    });

    it("keeps edited emote bodies inline with the sender", () => {
        DMRoomMap.makeShared(defaultMatrixClient);

        const ev = mkEvent({
            type: "m.room.message",
            room: room1Id,
            user: "sender",
            content: {
                body: "winks",
                msgtype: "m.emote",
            },
            event: true,
        });
        vi.spyOn(ev, "replacingEventDate").mockReturnValue(new Date(1993, 7, 3));

        const { container } = getComponent({ mxEvent: ev, replacingEventId: ev.getId() });

        expect(container).toHaveTextContent("* sender winks(edited)");
    });

    it("updates the body kind when an edit changes msgtype to m.emote", async () => {
        DMRoomMap.makeShared(defaultMatrixClient);

        const ev = mkEvent({
            type: "m.room.message",
            room: room1Id,
            user: "sender",
            content: {
                body: "hello",
                msgtype: "m.text",
            },
            event: true,
        });

        const { container } = getComponent({ mxEvent: ev });
        expect(container).toHaveTextContent("hello");

        const edit = mkEvent({
            type: "m.room.message",
            room: room1Id,
            user: "sender",
            content: {
                "body": "* waves",
                "msgtype": "m.emote",
                "m.new_content": {
                    body: "waves",
                    msgtype: "m.emote",
                },
            },
            event: true,
        });
        act(() => {
            ev.makeReplaced(edit);
        });

        await waitFor(() => expect(container).toHaveTextContent("* sender waves(edited)"));
    });

    it("renders m.notice correctly", () => {
        DMRoomMap.makeShared(defaultMatrixClient);

        const ev = mkEvent({
            type: "m.room.message",
            room: room1Id,
            user: "bot_sender",
            content: {
                body: "this is a notice, probably from a bot",
                msgtype: "m.notice",
            },
            event: true,
        });

        const { container } = getComponent({ mxEvent: ev });
        expect(container).toHaveTextContent(ev.getContent().body);
        const content = container.querySelector(".mx_EventTile_body");
        expect(content).toMatchSnapshot();
    });

    it("derives a message's body once as it mounts", () => {
        DMRoomMap.makeShared(defaultMatrixClient);
        bodyToNodeCalls.count = 0;

        const { container } = getComponent({ mxEvent: mkRoomTextMessage("derived once") });

        expect(container).toHaveTextContent("derived once");
        expect(bodyToNodeCalls.count).toBe(1);
    });

    describe("renders plain-text m.text correctly", () => {
        beforeEach(() => {
            DMRoomMap.makeShared(defaultMatrixClient);
        });

        it("simple message renders as expected", () => {
            const ev = mkRoomTextMessage("this is a plaintext message");
            const { container } = getComponent({ mxEvent: ev });
            expect(container).toHaveTextContent(ev.getContent().body);
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        // If pills were rendered within a Portal/same shadow DOM then it'd be easier to test
        it("linkification get applied correctly into the DOM", () => {
            const ev = mkRoomTextMessage("Visit https://matrix.org/");
            const { container } = getComponent({ mxEvent: ev });
            expect(container).toHaveTextContent(ev.getContent().body);
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("should not pillify MXIDs", () => {
            const ev = mkRoomTextMessage("Chat with @user:example.com");
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML).toMatchSnapshot();
        });

        it("clicking a linkified MXID shows the user without navigating away from the room", () => {
            const dispatchSpy = vi.spyOn(dis, "dispatch").mockImplementation(() => {});
            const hash = window.location.hash;
            const ev = mkRoomTextMessage("Chat with @user:example.com");
            getComponent({ mxEvent: ev });

            fireEvent.click(screen.getByRole("link", { name: "@user:example.com" }));

            expect(dispatchSpy).toHaveBeenCalledWith({
                action: Action.ViewUser,
                member: expect.objectContaining({ userId: "@user:example.com" }),
            });
            expect(window.location.hash).toBe(hash);
        });

        it("should pillify an MXID permalink", () => {
            const ev = mkRoomTextMessage("Chat with https://matrix.to/#/@user:example.com");
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML).toMatchSnapshot();
        });

        it("should not pillify room aliases", () => {
            const ev = mkRoomTextMessage("Visit #room:example.com");
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML).toMatchSnapshot();
        });

        it("should pillify a room alias permalink", () => {
            const ev = mkRoomTextMessage("Visit https://matrix.to/#/#room:example.com");
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML).toMatchSnapshot();
        });

        it("should pillify a permalink to a message in the same room with the label »Message from Member«", () => {
            const ev = mkRoomTextMessage(`Visit https://matrix.to/#/${room1Id}/${defaultEvent.getId()}`);
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML.replace(defaultEvent.getId(), "%event_id%")).toMatchSnapshot();
        });

        it("should pillify a permalink to an unknown message in the same room with the label »Message«", () => {
            const ev = mkRoomTextMessage(`Visit https://matrix.to/#/${room1Id}/!abc123`);
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("should pillify a permalink to an event in another room with the label »Message in Room 2«", () => {
            const ev = mkRoomTextMessage(`Visit https://matrix.to/#/${room2Id}/${defaultEvent.getId()}`);
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML.replace(defaultEvent.getId(), "%event_id%")).toMatchSnapshot();
        });

        it("should pillify a keyword responsible for triggering a notification", () => {
            const ev = mkRoomTextMessage("foo bar baz");
            ev.setPushDetails(undefined, {
                actions: [],
                pattern: "bar",
                rule_id: "bar",
                default: false,
                enabled: true,
                kind: PushRuleKind.ContentSpecific,
            });
            const { container } = getComponent({ mxEvent: ev });
            const content = container.querySelector(".mx_EventTile_body");
            expect(content.innerHTML).toMatchSnapshot();
        });
    });

    describe("renders formatted m.text correctly", () => {
        let matrixClient: MatrixClient;
        beforeEach(() => {
            matrixClient = getMockClientWithEventEmitter({
                getRoom: vi.fn(),
                ...mockClientPushProcessor(),
                getAccountData: (): MatrixEvent | undefined => undefined,
                getUserId: () => "@me:my_server",
                getHomeserverUrl: () => "https://my_server/",
                on: (): void => undefined,
                removeListener: (): void => undefined,
                isGuest: () => false,
                mxcUrlToHttp: (s: string) => s,
            });
            vi.mocked(matrixClient.getRoom).mockReturnValue(mkStubRoom(room1Id, "room name", matrixClient));
            DMRoomMap.makeShared(defaultMatrixClient);
        });

        it("italics, bold, underline and strikethrough render as expected", () => {
            const ev = mkFormattedMessage(
                "foo *baz* __bar__ <del>del</del> <u>u</u>",
                "foo <em>baz</em> <strong>bar</strong> <del>del</del> <u>u</u>",
            );
            const { container } = getComponent({ mxEvent: ev }, matrixClient);
            expect(container).toHaveTextContent("foo baz bar del u");
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("spoilers get injected properly into the DOM", () => {
            const ev = mkFormattedMessage(
                "Hey [Spoiler for movie](mxc://someserver/somefile)",
                'Hey <span data-mx-spoiler="movie">the movie was awesome</span>',
            );
            const { container } = getComponent({ mxEvent: ev }, matrixClient);
            expect(container).toHaveTextContent("Hey (movie) the movie was awesome");
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("linkification is not applied to code blocks", () => {
            const ev = mkFormattedMessage(
                "Visit `https://matrix.org/`\n```\nhttps://matrix.org/\n```",
                "<p>Visit <code>https://matrix.org/</code></p>\n<pre>https://matrix.org/\n</pre>\n",
            );
            const { container } = getComponent({ mxEvent: ev }, matrixClient);
            expect(container).toHaveTextContent("Visit https://matrix.org/ 1https://matrix.org/");
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("should syntax highlight code blocks", async () => {
            const ev = mkFormattedMessage(
                "```py\n# Python Program to calculate the square root\n\n# Note: change this value for a different result\nnum = 8 \n\n# To take the input from the user\n#num = float(input('Enter a number: '))\n\nnum_sqrt = num ** 0.5\nprint('The square root of %0.3f is %0.3f'%(num ,num_sqrt))",
                "<pre><code class=\"language-py\"># Python Program to calculate the square root\n\n# Note: change this value for a different result\nnum = 8 \n\n# To take the input from the user\n#num = float(input('Enter a number: '))\n\nnum_sqrt = num ** 0.5\nprint('The square root of %0.3f is %0.3f'%(num ,num_sqrt))\n</code></pre>\n",
            );
            const { container } = getComponent({ mxEvent: ev }, matrixClient);
            await waitFor(() => expect(container.querySelector(".hljs-built_in")).toBeInTheDocument());
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        // If pills were rendered within a Portal/same shadow DOM then it'd be easier to test
        it("pills get injected correctly into the DOM", () => {
            const ev = mkFormattedMessage("Hey User", 'Hey <a href="https://matrix.to/#/@user:server">Member</a>');
            const { container } = getComponent({ mxEvent: ev }, matrixClient);
            expect(container).toHaveTextContent("Hey Member");
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("clicking a user pill shows the user without navigating away from the room", () => {
            const dispatchSpy = vi.spyOn(dis, "dispatch").mockImplementation(() => {});
            const hash = window.location.hash;
            const ev = mkFormattedMessage("Hey User", 'Hey <a href="https://matrix.to/#/@user:server">Member</a>');
            const { container } = getComponent({ mxEvent: ev }, matrixClient);

            // Click the anchor itself, as happy-dom follows links on clicks to their children before React can prevent it
            fireEvent.click(container.querySelector("a.mx_UserPill")!);

            expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewUser }));
            expect(window.location.hash).toBe(hash);
        });

        it("pills do not appear in code blocks", () => {
            const ev = mkFormattedMessage(
                "`@room`\n```\n@room\n```",
                "<p><code>@room</code></p>\n<pre><code>@room\n</code></pre>\n",
            );
            const { container } = getComponent({ mxEvent: ev });
            expect(container).toHaveTextContent("@room 1@room");
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("pills do not appear for event permalinks with a custom label", () => {
            const ev = mkFormattedMessage(
                "An [event link](https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com/" +
                    "$16085560162aNpaH:example.com?via=example.com) with text",
                'An <a href="https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com/' +
                    '$16085560162aNpaH:example.com?via=example.com">event link</a> with text',
            );
            const { asFragment, container } = getComponent({ mxEvent: ev }, matrixClient);
            expect(container).toHaveTextContent("An event link with text");
            expect(asFragment()).toMatchSnapshot();
        });

        it("pills appear for event permalinks without a custom label", () => {
            const ev = mkFormattedMessage(
                "See this message https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com/$16085560162aNpaH:example.com?via=example.com",
                'See this message <a href="https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com/$16085560162aNpaH:example.com?via=example.com">' +
                    "https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com/$16085560162aNpaH:example.com?via=example.com</a>",
            );
            const { asFragment } = getComponent({ mxEvent: ev }, matrixClient);
            expect(asFragment()).toMatchSnapshot();
        });

        it("pills appear for room links with vias", () => {
            const ev = mkFormattedMessage(
                "A [room link](https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com" +
                    "?via=example.com&via=bob.com) with vias",
                'A <a href="https://matrix.to/#/!ZxbRYPQXDXKGmDnJNg:example.com' +
                    '?via=example.com&amp;via=bob.com">room link</a> with vias',
            );
            const { asFragment, container } = getComponent({ mxEvent: ev }, matrixClient);
            expect(container).toHaveTextContent("A room name with vias");
            expect(asFragment()).toMatchSnapshot();
        });

        it("pills appear for an MXID permalink", () => {
            const ev = mkFormattedMessage(
                "Chat with [@user:example.com](https://matrix.to/#/@user:example.com)",
                'Chat with <a href="https://matrix.to/#/@user:example.com">@user:example.com</a>',
            );
            const { container } = getComponent({ mxEvent: ev }, matrixClient);
            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });

        it("renders formatted body without html correctly", () => {
            const ev = mkEvent({
                type: "m.room.message",
                room: "room_id",
                user: "sender",
                content: {
                    body: "escaped \\*markdown\\*",
                    msgtype: "m.text",
                    format: "org.matrix.custom.html",
                    formatted_body: "escaped *markdown*",
                },
                event: true,
            });

            const { container } = getComponent({ mxEvent: ev }, matrixClient);

            const content = container.querySelector(".mx_EventTile_body");
            expect(content).toMatchSnapshot();
        });
    });

    describe("links in an edited message", () => {
        let matrixClient: MatrixClient;

        beforeEach(() => {
            setMissingEntryGenerator((key) => key.split("|", 2)[1]);
            matrixClient = getMockClientWithEventEmitter({
                getRoom: vi.fn(),
                getUserId: vi.fn(),
                ...mockClientPushProcessor(),
                getAccountData: (): MatrixClient | undefined => undefined,
                getCachedCapabilities: () => ({}),
                getUrlPreview: (url: string) => new Promise(() => {}),
                isGuest: () => false,
                mxcUrlToHttp: (s: string) => s,
            });
            vi.mocked(matrixClient.getRoom).mockReturnValue(mkStubRoom("room_id", "room name", matrixClient));
            DMRoomMap.makeShared(defaultMatrixClient);
        });

        it("shows the links of the new version", () => {
            const ev = mkRoomTextMessage("Visit https://matrix.org/");
            const { container, rerender } = getComponent({ mxEvent: ev, showUrlPreview: true }, matrixClient);

            expect(container).toHaveTextContent(ev.getContent().body);
            expect(container.querySelector("a")).toHaveAttribute("href", "https://matrix.org/");

            // simulate an event edit and check the transition from the old URL preview to the new one
            const ev2 = mkEvent({
                type: "m.room.message",
                room: "room_id",
                user: "sender",
                content: {
                    "m.new_content": {
                        body: "Visit https://vector.im/ and https://riot.im/",
                        msgtype: "m.text",
                    },
                },
                event: true,
            });
            vi.spyOn(ev, "replacingEventDate").mockReturnValue(new Date(1993, 7, 3));
            ev.makeReplaced(ev2);

            getComponent({ mxEvent: ev, showUrlPreview: true, replacingEventId: ev.getId() }, matrixClient, rerender);

            expect(container).toHaveTextContent(ev2.getContent()["m.new_content"].body + "(edited)");

            const links = ["https://vector.im/", "https://riot.im/"];
            const anchorNodes = container.querySelectorAll("a");
            Array.from(anchorNodes).forEach((node, index) => {
                expect(node).toHaveAttribute("href", links[index]);
            });
        });
    });

    describe("link previews", () => {
        const link = "https://matrix.org/";
        const og = { "og:title": "Matrix", "og:description": "An open network", "og:type": "website" };
        const bundled = { "matrix:matched_url": link, "og:title": "Sent with it", "og:description": "About it" };
        let matrixClient: MockedObject<MatrixClient>;

        beforeEach(() => {
            LinkPreviewCache.instance.clear();
            matrixClient = getMockClientWithEventEmitter({
                getRoom: vi.fn(),
                getUserId: vi.fn(),
                ...mockClientPushProcessor(),
                getAccountData: (): MatrixEvent | undefined => undefined,
                getCachedCapabilities: vi.fn().mockReturnValue({}),
                getUrlPreview: vi.fn().mockResolvedValue(og),
                isGuest: () => false,
                mxcUrlToHttp: (s: string) => s,
            });
            vi.mocked(matrixClient.getRoom).mockReturnValue(mkStubRoom("room_id", "room name", matrixClient));
            DMRoomMap.makeShared(defaultMatrixClient);
        });

        const message = (content: object = {}): MatrixEvent =>
            mkEvent({
                type: "m.room.message",
                room: room1Id,
                user: "sender",
                content: { msgtype: "m.text", body: `Visit ${link}`, ...content },
                event: true,
            });
        const show = (mxEvent: MatrixEvent, isRoomEncrypted: boolean, props = {}): ReturnType<typeof render> =>
            getComponent({ mxEvent, showUrlPreview: true, ...props }, matrixClient, undefined, { isRoomEncrypted });

        it("has a preview that came with the message in the first frame, and asks nobody", () => {
            show(message({ "m.url_previews": [bundled] }), true);
            expect(screen.getByRole("link", { name: "Sent with it" })).toHaveAttribute("href", link);
            expect(matrixClient.getUrlPreview).not.toHaveBeenCalled();
        });

        it("keeps the link in the text above the preview", () => {
            show(message({ "m.url_previews": [bundled] }), true);
            expect(screen.getByRole("link", { name: link })).toBeInTheDocument();
        });

        it("asks the homeserver in a conversation that is not encrypted", async () => {
            show(message(), false);
            expect(screen.getByText("Loading the preview…")).toBeInTheDocument();
            await expect(screen.findByRole("link", { name: "Matrix" })).resolves.toHaveAttribute("href", link);
            expect(matrixClient.getUrlPreview).toHaveBeenCalledOnce();
        });

        it("never tells the homeserver about a link in an encrypted conversation by itself", () => {
            const mxEvent = message();
            show(mxEvent, true);
            // Only the link, while the message's buttons offer the rest.
            expect(screen.queryByRole("button")).toBeNull();
            expect(MissingLinkPreviews.instance.has(mxEvent)).toBe(true);
            expect(matrixClient.getUrlPreview).not.toHaveBeenCalled();
        });

        it("tells the message's buttons about its links only once it is drawn", () => {
            // The links of this one are known before its text is drawn.
            const mxEvent = message({ "m.url_previews": [{ "matrix:matched_url": link }] });
            const Buttons = (): JSX.Element => {
                const [changes, setChanges] = useState(0);
                useEffect(() => MissingLinkPreviews.instance.subscribe(() => setChanges((count) => count + 1)), []);
                return <span>Changed {changes}</span>;
            };
            const error = vi.spyOn(console, "error").mockImplementation(() => {});
            // React only complains about components of the same tree.
            const { rerender } = render(<Buttons />);
            const alongside = (tree: JSX.Element): void =>
                rerender(
                    <>
                        <Buttons />
                        {tree}
                    </>,
                );
            getComponent({ mxEvent, showUrlPreview: true }, matrixClient, alongside, { isRoomEncrypted: true });
            expect(screen.getByText("Changed 1")).toBeInTheDocument();
            // React complains when drawing one component changes another.
            expect(error).not.toHaveBeenCalled();
            error.mockRestore();
        });

        it("takes a conversation that may be encrypted for one that is", () => {
            getComponent({ mxEvent: message(), showUrlPreview: true }, matrixClient, undefined, {
                isRoomEncrypted: null,
            });
            expect(matrixClient.getUrlPreview).not.toHaveBeenCalled();
        });

        it("shows previews once they are turned on", async () => {
            const mxEvent = message();
            const { rerender } = show(mxEvent, false, { showUrlPreview: false });
            expect(matrixClient.getUrlPreview).not.toHaveBeenCalled();
            getComponent({ mxEvent, showUrlPreview: true }, matrixClient, rerender, { isRoomEncrypted: false });
            await expect(screen.findByRole("link", { name: "Matrix" })).resolves.toBeInTheDocument();
        });
    });
});
