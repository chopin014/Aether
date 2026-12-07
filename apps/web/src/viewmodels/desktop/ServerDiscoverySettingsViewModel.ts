/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ServerDiscoverySettingsViewActions,
    type ServerDiscoverySettingsViewSnapshot,
} from "@element-hq/web-shared-components";
import {
    EventType,
    JoinRule,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomStateEvent,
    Visibility,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { getTopic } from "../../hooks/room/useTopic";
import { htmlSerializeFromMdIfNeeded } from "../../editor/serialize";
import { giveServerAddress, publishServer } from "../../utils/servers/listServer";
import {
    askCrawlerToDiscover,
    hasCrawlerNoIndex,
    topicWithoutCrawlerTag,
    withCrawlerNoIndex,
} from "../../utils/servers/crawler";

/** How long to wait before the crawler may be asked about the same homeserver again. */
export const CRAWL_COOLDOWN_MS = 60 * 60 * 1000;

/** matrix.org curates its directory by hand and takes requests through this form. */
const MATRIX_ORG_DIRECTORY_FORM = "https://matrix.org/homeserver/room-directory/";

const crawlStorageKey = (homeserver: string): string => `aether_crawler_asked_${homeserver}`;

/** When the crawler was last asked about a homeserver from this device, if storage can tell. */
function readCrawlAskedAt(homeserver: string): number | undefined {
    try {
        const value = Number(window.localStorage.getItem(crawlStorageKey(homeserver)));
        return value > 0 ? value : undefined;
    } catch {
        // Storage can be unavailable or blocked; the cooldown is a courtesy, not a guarantee.
        return undefined;
    }
}

function rememberCrawlAskedAt(homeserver: string, askedAt: number): void {
    try {
        window.localStorage.setItem(crawlStorageKey(homeserver), String(askedAt));
    } catch {
        // See readCrawlAskedAt: without storage the cooldown only lasts while the page is open.
    }
}

/**
 * Whether someone may manage how a server is found. Homeservers let people list a room in their directory when they
 * may change its main address, so the same power decides who sees the Discovery page.
 */
export function canManageServerDiscovery(space: Room, client: MatrixClient): boolean {
    return space.currentState.mayClientSendStateEvent(EventType.RoomCanonicalAlias, client);
}

/** Inputs for the Discovery page of a server's settings. */
export interface ServerDiscoverySettingsViewModelProps {
    client: MatrixClient;
    /** The server (Space) being set up for discovery. */
    space: Room;
    /** Opens the settings page where the server's icon and description are edited. */
    onEditProfile: () => void;
}

type RoomFacts = Pick<
    ServerDiscoverySettingsViewSnapshot,
    "canEdit" | "address" | "hasIcon" | "hasDescription" | "isPublic" | "hiddenFromCrawlers"
>;

/**
 * Shows whether a public server can be found in its homeserver's directory and on matrixrooms.info, and fixes what
 * it can in place: the address, the directory listing and the crawler opt-out.
 */
export class ServerDiscoverySettingsViewModel
    extends BaseViewModel<ServerDiscoverySettingsViewSnapshot, ServerDiscoverySettingsViewModelProps>
    implements ServerDiscoverySettingsViewActions
{
    private readonly homeserver: string;
    /** An address created here, shown until the server's state catches up with it. */
    private createdAddress?: string;
    private cooldownTimer?: ReturnType<typeof setTimeout>;

    public constructor(props: ServerDiscoverySettingsViewModelProps) {
        const homeserver = props.client.getDomain() ?? "";
        const askedAt = readCrawlAskedAt(homeserver);
        super(props, {
            ...ServerDiscoverySettingsViewModel.roomFacts(props),
            homeserver,
            listing: "checking",
            directoryApplicationUrl: homeserver === "matrix.org" ? MATRIX_ORG_DIRECTORY_FORM : undefined,
            crawlRequest: "idle",
            crawlCoolingDown: askedAt !== undefined && Date.now() - askedAt < CRAWL_COOLDOWN_MS,
        });
        this.homeserver = homeserver;

        // Listen on the client rather than the Space's current state, which is replaced when its timeline resets.
        // trackListener takes untyped callbacks, so the typed handler is cast to fit.
        this.disposables.trackListener(props.client, RoomStateEvent.Events, this.onStateEvent as () => void);
        this.disposables.track(() => clearTimeout(this.cooldownTimer));
        this.endCooldownLater(askedAt);
        void this.refresh();
    }

    private static roomFacts(
        { client, space }: ServerDiscoverySettingsViewModelProps,
        createdAddress?: string,
    ): RoomFacts {
        const topic = getTopic(space)?.text;
        return {
            canEdit: canManageServerDiscovery(space, client),
            address: space.getCanonicalAlias() ?? createdAddress,
            hasIcon: !!space.getMxcAvatarUrl(),
            hasDescription: topicWithoutCrawlerTag(topic) !== "",
            isPublic: space.getJoinRule() === JoinRule.Public,
            hiddenFromCrawlers: hasCrawlerNoIndex(topic),
        };
    }

    private onStateEvent = (event: MatrixEvent): void => {
        if (event.getRoomId() !== this.props.space.roomId) return;
        this.snapshot.merge(ServerDiscoverySettingsViewModel.roomFacts(this.props, this.createdAddress));
    };

    /** Re-enables the crawler button once an hour has passed since it was last used. */
    private endCooldownLater(askedAt: number | undefined): void {
        if (askedAt === undefined) return;
        const remaining = askedAt + CRAWL_COOLDOWN_MS - Date.now();
        if (remaining <= 0) return;
        clearTimeout(this.cooldownTimer);
        this.cooldownTimer = setTimeout(() => this.snapshot.merge({ crawlCoolingDown: false }), remaining);
    }

    public refresh = async (): Promise<void> => {
        this.snapshot.merge({ listing: "checking" });
        try {
            const { visibility } = await this.props.client.getRoomDirectoryVisibility(this.props.space.roomId);
            if (this.isDisposed) return;
            this.snapshot.merge({ listing: visibility === Visibility.Public ? "listed" : "not_listed" });
        } catch (error) {
            logger.warn("Could not read whether the server is listed", error);
            if (!this.isDisposed) this.snapshot.merge({ listing: "unknown" });
        }
    };

    public createAddress = async (): Promise<void> => {
        if (this.snapshot.current.busy) return;
        this.snapshot.merge({ busy: "address", error: undefined });
        const { client, space } = this.props;
        const address = await giveServerAddress(client, space.roomId, space.name);
        if (this.isDisposed) return;
        this.createdAddress = address;
        this.snapshot.merge({
            busy: undefined,
            error: address ? undefined : "address",
            address: space.getCanonicalAlias() ?? address,
        });
    };

    public setListed = async (listed: boolean): Promise<void> => {
        if (this.snapshot.current.busy) return;
        this.snapshot.merge({ busy: "listing", error: undefined });
        const { client, space } = this.props;
        if (listed) {
            // publishServer reads the listing back, because Synapse can accept a public room and still leave it out.
            const result = await publishServer(client, space.roomId);
            if (this.isDisposed) return;
            if (result === "unknown") {
                this.snapshot.merge({ busy: undefined, error: "listing" });
            } else {
                this.snapshot.merge({ busy: undefined, listing: result });
            }
            return;
        }
        try {
            await client.setRoomDirectoryVisibility(space.roomId, Visibility.Private);
            if (!this.isDisposed) this.snapshot.merge({ busy: undefined, listing: "not_listed" });
        } catch (error) {
            logger.warn("Could not remove the server from the directory", error);
            if (!this.isDisposed) this.snapshot.merge({ busy: undefined, error: "listing" });
        }
    };

    public setHiddenFromCrawlers = async (hidden: boolean): Promise<void> => {
        if (this.snapshot.current.busy) return;
        const { client, space } = this.props;
        const topic = getTopic(space)?.text ?? "";
        const nextTopic = withCrawlerNoIndex(topic, hidden);
        if (nextTopic === topic) return;
        this.snapshot.merge({ busy: "noindex", error: undefined });
        try {
            // Rebuild the formatted topic from the new text, as the topic editor in General does.
            const html = htmlSerializeFromMdIfNeeded(nextTopic, { forceHTML: false });
            await client.setRoomTopic(space.roomId, nextTopic, html);
            if (!this.isDisposed) this.snapshot.merge({ busy: undefined, hiddenFromCrawlers: hidden });
        } catch (error) {
            logger.warn("Could not change the crawler opt-out in the server's topic", error);
            if (!this.isDisposed) this.snapshot.merge({ busy: undefined, error: "noindex" });
        }
    };

    public askCrawler = async (): Promise<void> => {
        const { crawlRequest, crawlCoolingDown } = this.snapshot.current;
        if (crawlRequest === "sending" || crawlCoolingDown || !this.homeserver) return;
        this.snapshot.merge({ crawlRequest: "sending" });
        const accepted = await askCrawlerToDiscover(this.homeserver);
        // The crawler limits requests per address, so wait an hour whatever the answer.
        const askedAt = Date.now();
        rememberCrawlAskedAt(this.homeserver, askedAt);
        if (this.isDisposed) return;
        this.snapshot.merge({ crawlRequest: accepted ? "sent" : "failed", crawlCoolingDown: true });
        this.endCooldownLater(askedAt);
    };

    public editProfile = (): void => this.props.onEditProfile();
}
