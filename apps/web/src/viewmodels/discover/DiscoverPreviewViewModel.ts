/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type DiscoverEntry,
    type DiscoverPreviewChannel,
    type DiscoverPreviewViewActions,
    type DiscoverPreviewViewSnapshot,
} from "@element-hq/web-shared-components";
import { JoinRule, RoomType, type IPublicRoomsChunkRoom, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import defaultDispatcher, { type MatrixDispatcher } from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import SettingsStore from "../../settings/SettingsStore";
import { listServerChildren } from "../../utils/servers/serverChannels";

/** Where reports about crawled communities go, so the crawler can tell the room's server admins. */
export const CRAWLER_REPORT_URL = "https://api.matrixrooms.info/mod/report/";
/** Channels listed in the preview; the rest show once joined. */
const MAX_CHANNELS = 12;
/** The crawler refuses reports shorter than this. */
export const MIN_REPORT_LENGTH = 5;

/** A community the user opened from Discover without being a member. */
export interface DiscoverPreviewTarget {
    room: IPublicRoomsChunkRoom;
    entry: DiscoverEntry;
    /** Servers to join through. */
    viaServers: string[];
    /** Found by the federation crawler, which also takes reports. */
    fromCrawler: boolean;
}

interface Props {
    client: MatrixClient;
    target: DiscoverPreviewTarget;
    onFinished: () => void;
    dispatcher?: MatrixDispatcher;
    /** Sends a report to the crawler. */
    fetch?: typeof window.fetch;
}

/**
 * Backs the preview of a public community: what it is, the channels inside a Space, and buttons to join, look
 * around without joining, or report it.
 */
export class DiscoverPreviewViewModel
    extends BaseViewModel<DiscoverPreviewViewSnapshot, Props>
    implements DiscoverPreviewViewActions
{
    private readonly dispatcher: MatrixDispatcher;

    public constructor(props: Props) {
        const { room, entry } = props.target;
        const isSpace = room.room_type === RoomType.Space;
        super(props, {
            entry,
            isSpace,
            topic: room.topic?.trim() || undefined,
            channels: [],
            moreChannels: 0,
            channelsStatus: isSpace ? "loading" : "ready",
            canLookAround: room.world_readable,
            askToJoin: room.join_rule === JoinRule.Knock,
            report: "closed",
            reportReason: "",
        });
        this.dispatcher = props.dispatcher ?? defaultDispatcher;
        if (isSpace) void this.loadChannels();
    }

    private async loadChannels(): Promise<void> {
        const { client, target } = this.props;
        try {
            const { channels, subservers } = await listServerChildren(client, target.room.room_id);
            if (this.isDisposed) return;
            const all: DiscoverPreviewChannel[] = [
                ...channels.map((channel) => ({ roomId: channel.roomId, name: channel.name, kind: channel.kind })),
                ...subservers.map((server) => ({ roomId: server.roomId, name: server.name, kind: "space" as const })),
            ];
            this.snapshot.merge({
                channels: all.slice(0, MAX_CHANNELS),
                moreChannels: Math.max(0, all.length - MAX_CHANNELS),
                channelsStatus: all.length ? "ready" : "unavailable",
            });
        } catch (error) {
            // Servers that are not in the Space often cannot list its channels; joining still works.
            logger.info("Could not list the channels of a public Space", error);
            if (!this.isDisposed) this.snapshot.merge({ channelsStatus: "unavailable" });
        }
    }

    private view(extra: Partial<ViewRoomPayload>): void {
        const { room, viaServers } = this.props.target;
        this.dispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: room.room_id,
            room_alias: room.canonical_alias,
            via_servers: viaServers,
            oob_data: { name: room.name, avatarUrl: room.avatar_url, roomType: room.room_type },
            metricsTrigger: "RoomDirectory",
            ...extra,
        });
        this.props.onFinished();
    }

    public join = (): void => {
        if (this.snapshot.current.askToJoin) {
            // Rooms that need approval open on their request form instead of joining.
            this.view({ should_peek: false });
            if (SettingsStore.getValue("feature_ask_to_join"))
                this.dispatcher.dispatch({ action: Action.PromptAskToJoin });
            return;
        }
        this.view({ auto_join: true });
    };

    public lookAround = (): void => {
        if (!this.snapshot.current.canLookAround) return;
        this.view({ should_peek: true });
    };

    public close = (): void => this.props.onFinished();

    public startReport = (): void => {
        this.snapshot.merge({ report: "editing" });
    };

    public cancelReport = (): void => {
        this.snapshot.merge({ report: "closed", reportReason: "" });
    };

    public setReportReason = (reportReason: string): void => {
        this.snapshot.merge({ reportReason });
    };

    /**
     * Reports the community to the user's homeserver and, for crawled ones, to the crawler, which passes it to the
     * room's server admins. It counts as sent when either accepts it.
     */
    public sendReport = async (): Promise<void> => {
        const reason = this.snapshot.current.reportReason.trim();
        if (reason.length < MIN_REPORT_LENGTH || this.snapshot.current.report === "sending") return;
        this.snapshot.merge({ report: "sending" });
        const { client, target } = this.props;
        const roomId = target.room.room_id;
        const sends: Promise<unknown>[] = [client.reportRoom(roomId, reason)];
        if (target.fromCrawler) {
            const send = this.props.fetch ?? window.fetch.bind(window);
            sends.push(
                send(CRAWLER_REPORT_URL + encodeURIComponent(roomId), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ reason, no_msc1929: false }),
                }).then((response) => {
                    if (!response.ok) throw new Error(`The crawler refused the report (${response.status})`);
                }),
            );
        }
        const results = await Promise.allSettled(sends);
        if (this.isDisposed) return;
        for (const result of results) {
            if (result.status === "rejected") logger.warn("A report about a public community failed", result.reason);
        }
        this.snapshot.merge({ report: results.some((result) => result.status === "fulfilled") ? "sent" : "failed" });
    };
}
