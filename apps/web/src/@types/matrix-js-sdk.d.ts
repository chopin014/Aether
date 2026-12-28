/*
Copyright 2024, 2025 New Vector Ltd.
Copyright 2024 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import type { IWidget } from "matrix-widget-api";
import type { BLURHASH_FIELD } from "../utils/image-media";
import type { JitsiCallMemberEventType, JitsiCallMemberContent } from "../call-types";
import type { ILayoutStateEvent, WIDGET_LAYOUT_EVENT_TYPE } from "../stores/widgets/types";
import type { EncryptedFile } from "matrix-js-sdk/src/types";
import type { EmptyObject, IContent } from "matrix-js-sdk/src/matrix";
import type { DeviceClientInformation } from "../utils/device/types.ts";
import type { UserWidget } from "../utils/WidgetUtils-types.ts";
import { type MediaPreviewConfig } from "./media_preview.ts";
import { type INVITE_RULES_ACCOUNT_DATA_TYPE, type InviteConfigAccountData } from "./invite-rules.ts";
import type { StoredSound } from "../audio/soundboard/Soundboard";
import type { PublishedVoiceStateContent } from "../utils/call/publishedVoiceState";
import type { VoiceMoveContent } from "../utils/call/voiceMove";
import type { ServerVoiceMuteContent } from "../utils/call/serverVoiceMute";
import type { MemberNickContent, ServerNicknamesContent } from "../utils/serverNickname";
import type { ActivitySettingsContent } from "../activities/MatrixActivitySource";

// Extend Matrix JS SDK types via Typescript declaration merging to support unspecced event fields and types
declare module "matrix-js-sdk/src/@types/state_events" {
    export interface SpaceChildEventContent {
        // Whether the Space's members can join the child at once, see stores/spaces/joinableChild.ts
        "io.aether.joinable"?: boolean;
    }
}

declare module "matrix-js-sdk/src/types" {
    export interface FileInfo {
        /**
         * @see https://github.com/matrix-org/matrix-spec-proposals/pull/2448
         */
        [BLURHASH_FIELD]?: string;
    }

    export interface ImageInfo {
        /**
         * @see https://github.com/matrix-org/matrix-spec-proposals/pull/4230
         */
        "org.matrix.msc4230.is_animated"?: boolean;
    }

    export interface StateEvents {
        "io.aether.soundboard.sound": Partial<StoredSound>;
        // A server's channel layout, read defensively by stores/space-layout/SpaceLayout.ts
        "io.aether.space.category": { v?: number; name?: string; order?: string } | EmptyObject;
        "io.aether.space.channel": { v?: number; category?: string | null; order?: string } | EmptyObject;
        "io.aether.space.category.deleted": { v?: number } | EmptyObject;
        // A server's Discord import and the template's roles. The full shape lives in
        // utils/servers/discord/discordImportRecord, which checks every field when reading.
        "io.aether.import.discord": { v?: number; status?: "running" | "done" } | EmptyObject;
        "io.aether.call.voice_state": PublishedVoiceStateContent | EmptyObject;
        // A moderator moving someone to another voice channel, followed by models/VoiceMoveFollower.ts
        "io.aether.voice.move": VoiceMoveContent;
        // A moderator muting or deafening someone in a server's voice channels, see utils/call/serverVoiceMute.ts
        "io.aether.voice.server_mute": ServerVoiceMuteContent;
        // A moderator's nickname for someone in a server, see utils/serverNickname.ts
        "io.aether.member.nick": MemberNickContent;
        // Jitsi-backed video room state events
        [JitsiCallMemberEventType]: JitsiCallMemberContent;

        // Unstable widgets state events
        "im.vector.modular.widgets": IWidget | EmptyObject;
        [WIDGET_LAYOUT_EVENT_TYPE]: ILayoutStateEvent;

        // Element custom state events
        "im.vector.web.settings": Record<string, any>;
        "org.matrix.room.preview_urls": { disable: boolean };

        // XXX unspecced usages of `m.room.*` events
        "m.room.plumbing": {
            status: string;
        };
        "m.room.bot.options": IContent;
    }

    export interface RoomAccountDataEvents {
        // A person's sidebar preferences for one server, see stores/space-layout/SpaceLayoutStore.ts
        "io.aether.space.sidebar": { v?: number; hide_muted?: boolean };
        // How a room was muted and when that ends, see stores/notifications/TimedMutes.ts
        "io.aether.mute": { v?: number; until?: number; restore?: string; by?: string } | EmptyObject;
        // The channels of a server a person was already offered, see stores/spaces/NewChannelJoiner.ts
        "io.aether.space.known_channels": { v?: number; since?: number; rooms?: string[] };
        // A person's notification level for a whole server, see stores/notifications/ServerNotifications.ts
        "io.aether.space.notifications": {
            v?: number;
            level?: string;
            muted?: { until?: number };
            muted_categories?: Record<string, { until?: number }>;
        };
    }

    export interface TimelineEvents {
        "io.aether.soundboard.play": {
            library_id: string;
            sound_id: string;
            sound?: StoredSound;
        };
        "io.element.performance_metric": {
            "io.element.performance_metrics": {
                forEventId: string;
                responseTs: number;
                kind: "send_time";
            };
        };
    }
    export interface AccountDataEvents {
        // The user's per-server nicknames, see utils/serverNickname.ts
        "io.aether.server_nicknames": ServerNicknamesContent;
        // The user's activity sharing choices, see activities/MatrixActivitySource.ts
        "io.aether.activity_settings": ActivitySettingsContent;
        // Emoji and sticker packs, read defensively by stores/image-packs/imagePackEvents.ts
        "m.image_pack.rooms": { rooms?: Record<string, Record<string, object>> };
        "im.ponies.emote_rooms": { rooms?: Record<string, Record<string, object>> };
        "im.ponies.user_emotes": { pack?: object; images?: Record<string, object> };
        // Analytics account data event
        "im.vector.analytics": {
            id: string;
            pseudonymousAnalyticsOptIn?: boolean;
        };
        // Device client information account data event
        [key: `io.element.matrix_client_information.${string}`]: DeviceClientInformation;
        // Element settings account data events
        "im.vector.setting.breadcrumbs": { recent_rooms: string[] };
        "im.vector.setting.integration_provisioning": { enabled: boolean };
        "im.vector.riot.breadcrumb_rooms": { rooms: string[] };
        "im.vector.web.settings": Record<string, any>;

        // URL preview account data event
        "org.matrix.preview_urls": { disable: boolean };

        // This is not yet in the Matrix spec yet is being used as if it was
        "m.widgets": {
            [widgetId: string]: UserWidget;
        };

        // This is not in the Matrix spec yet seems to use an `m.` prefix
        "m.accepted_terms": {
            accepted: string[];
        };

        // MSC4155: Invite filtering
        [INVITE_RULES_ACCOUNT_DATA_TYPE]: InviteConfigAccountData;

        "io.element.msc4278.media_preview_config": MediaPreviewConfig;

        // Indicate whether recovery is enabled or disabled
        "io.element.recovery": { enabled: boolean };
    }

    export interface AudioContent {
        // MSC1767 + Ideals of MSC2516 as MSC3245
        // https://github.com/matrix-org/matrix-doc/pull/3245
        "org.matrix.msc1767.text"?: string;
        "org.matrix.msc1767.file"?: {
            url?: string;
            file?: EncryptedFile;
            name: string;
            mimetype: string;
            size: number;
        };
        "org.matrix.msc1767.audio"?: {
            duration: number;
            // https://github.com/matrix-org/matrix-doc/pull/3246
            waveform?: number[];
        };
        "org.matrix.msc3245.voice"?: EmptyObject;
    }
}
