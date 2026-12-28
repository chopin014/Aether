/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useContext, useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { MsgType } from "matrix-js-sdk/src/matrix";
import {
    EventContentBodyView,
    LinkPreviewsView,
    TextualBodyView,
    type TextualBodyContentElement,
    useCreateAutoDisposedViewModel,
    useViewModel,
} from "@element-hq/web-shared-components";

import { type IBodyProps } from "./IBodyProps";
import RoomContext from "../../../contexts/RoomContext";
import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";
import { useMediaVisible } from "../../../hooks/useMediaVisible";
import { TextualBodyViewModel } from "../../../viewmodels/room/timeline/event-tile/body/TextualBodyViewModel";
import { EventContentBodyViewModel } from "../../../viewmodels/message-body/EventContentBodyViewModel";
import { getParentEventId } from "../../../utils/Reply";
import PosthogTrackers from "../../../PosthogTrackers";
import { devicePreviews } from "../../../link-previews/devicePreview";
import { findLinks } from "../../../link-previews/findLinks";
import { useMissingPreviewPolicy } from "../../../link-previews/missingPreviewPolicy";
import { LinkPreviewsViewModel } from "../../../viewmodels/room/timeline/event-tile/body/LinkPreviewsViewModel";
import { EditMessageComposerWrapper } from "../rooms/EditMessageComposerWrapper";
import { ModuleApi } from "../../../modules/Api";

function getTextualBodyClassName(msgtype: MsgType | undefined): string {
    if (msgtype === MsgType.Notice) {
        return "mx_MNoticeBody mx_EventTile_content";
    }

    if (msgtype === MsgType.Emote) {
        return "mx_MEmoteBody mx_EventTile_content";
    }

    if ([MsgType.Image, MsgType.File, MsgType.Audio, MsgType.Video].includes(msgtype as MsgType)) {
        return "mx_MTextBody mx_EventTile_caption";
    }

    return "mx_MTextBody mx_EventTile_content";
}

export function TextualBodyFactory(props: Readonly<IBodyProps>): JSX.Element {
    const roomContext = useContext(RoomContext);
    const client = useMatrixClientContext();
    const [mediaVisible] = useMediaVisible(props.mxEvent);
    const content = props.mxEvent.getContent();
    const isEmote = content.msgtype === MsgType.Emote;
    const willHaveWrapper = !!props.replacingEventId || !!props.isSeeingThroughMessageHiddenForModeration || isEmote;
    const stripReply = !props.mxEvent.replacingEvent() && !!getParentEventId(props.mxEvent);
    const contentRef = useRef<TextualBodyContentElement>(null);

    // An encrypted message is one even in a room that is not known to be encrypted yet.
    const encrypted = roomContext.isRoomEncrypted !== false || props.mxEvent.isEncrypted();
    const visible = props.showUrlPreview ?? false;
    const missing = useMissingPreviewPolicy(client, props.mxEvent.getRoomId(), encrypted, visible);
    const linkPreviewsProps = {
        mxEvent: props.mxEvent,
        visible,
        mediaVisible,
        encrypted,
        missing,
        device: devicePreviews(),
    };

    const textualBodyVm = useCreateAutoDisposedViewModel(
        () =>
            new TextualBodyViewModel({
                id: props.id,
                mxEvent: props.mxEvent,
                highlightLink: props.highlightLink,
                replacingEventId: props.replacingEventId,
                isSeeingThroughMessageHiddenForModeration: props.isSeeingThroughMessageHiddenForModeration,
                timelineRenderingType: roomContext.timelineRenderingType,
            }),
    );

    const eventContentBodyVm = useCreateAutoDisposedViewModel(
        () =>
            new EventContentBodyViewModel({
                as: willHaveWrapper ? "span" : "div",
                includeDir: false,
                mxEvent: props.mxEvent,
                content,
                stripReply,
                linkify: true,
                highlights: props.highlights,
                renderTooltipsForAmbiguousLinks: true,
                renderKeywordPills: true,
                renderMentionPills: true,
                renderCodeBlocks: true,
                renderSpoilers: true,
                client: roomContext.room?.client ?? client ?? null,
            }),
    );

    const linkPreviewsVm = useCreateAutoDisposedViewModel(
        () =>
            new LinkPreviewsViewModel({
                ...linkPreviewsProps,
                client,
                modulePreviews: ModuleApi.instance.urlPreviews,
            }),
    );
    const { items: linkPreviews } = useViewModel(linkPreviewsVm);

    useEffect(() => {
        textualBodyVm.setId(props.id);
    }, [props.id, textualBodyVm]);

    useEffect(() => {
        textualBodyVm.setEvent(props.mxEvent);
    }, [props.mxEvent, textualBodyVm]);

    useEffect(() => {
        textualBodyVm.setHighlightLink(props.highlightLink);
    }, [props.highlightLink, textualBodyVm]);

    useEffect(() => {
        textualBodyVm.setReplacingEventId(props.replacingEventId);
    }, [props.replacingEventId, textualBodyVm]);

    useEffect(() => {
        textualBodyVm.setIsSeeingThroughMessageHiddenForModeration(props.isSeeingThroughMessageHiddenForModeration);
    }, [props.isSeeingThroughMessageHiddenForModeration, textualBodyVm]);

    useEffect(() => {
        textualBodyVm.setTimelineRenderingType(roomContext.timelineRenderingType);
    }, [roomContext.timelineRenderingType, textualBodyVm]);

    useEffect(() => {
        eventContentBodyVm.setEventContent(props.mxEvent, content);
    }, [content, props.mxEvent, eventContentBodyVm]);

    useEffect(() => {
        eventContentBodyVm.setStripReply(stripReply);
    }, [stripReply, eventContentBodyVm]);

    useEffect(() => {
        eventContentBodyVm.setAs(willHaveWrapper ? "span" : "div");
    }, [willHaveWrapper, eventContentBodyVm]);

    useEffect(() => {
        eventContentBodyVm.setHighlights(props.highlights);
    }, [props.highlights, eventContentBodyVm]);

    // The links are read from the message as it was drawn. Drawing again before it is painted puts the previews that
    // are known already in the same frame as the text, so that the message never grows on screen.
    const [, drawAgain] = useReducer((count: number) => count + 1, 0);
    useLayoutEffect(() => {
        const before = linkPreviewsVm.getSnapshot();
        const element = contentRef.current;
        linkPreviewsVm.setContent(element, element ? findLinks(element) : []);
        if (linkPreviewsVm.getSnapshot() !== before) drawAgain();
    }, [
        props.mxEvent,
        props.highlights,
        props.replacingEventId,
        props.isSeeingThroughMessageHiddenForModeration,
        props.editState,
        linkPreviewsVm,
    ]);

    useLayoutEffect(() => {
        linkPreviewsVm.setProps(linkPreviewsProps);
        // The object is made anew each time; its contents are what counts.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [...Object.values(linkPreviewsProps), linkPreviewsVm]);

    useEffect(() => {
        const shown = linkPreviews.filter(({ state }) => state === "ready");
        if (shown.length === 0) return;
        PosthogTrackers.instance.trackUrlPreview(
            props.mxEvent.getId()!,
            props.mxEvent.isEncrypted(),
            shown.map(({ picture }) => ({ image: picture })),
        );
    }, [props.mxEvent, linkPreviews]);

    if (props.editState) {
        return (
            <EditMessageComposerWrapper
                editState={props.editState}
                className="mx_EventTile_content"
                mxClient={client}
            />
        );
    }

    return (
        <TextualBodyView
            vm={textualBodyVm}
            body={<EventContentBodyView vm={eventContentBodyVm} as={willHaveWrapper ? "span" : "div"} />}
            bodyRef={contentRef}
            urlPreviews={<LinkPreviewsView vm={linkPreviewsVm} className="mx_TextualBody_urlPreviews" />}
            className={getTextualBodyClassName(content.msgtype as MsgType | undefined)}
        />
    );
}
