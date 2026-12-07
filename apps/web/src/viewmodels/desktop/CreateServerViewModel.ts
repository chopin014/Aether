/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type CreateServerAudience,
    type CreateServerViewActions,
    type CreateServerViewSnapshot,
    type DiscordImportPreview,
    type DiscordImportPreviewCategory,
} from "@element-hq/web-shared-components";
import { logger } from "matrix-js-sdk/src/logger";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type ViewDiscoverPayload } from "../../dispatcher/payloads/ViewDiscoverPayload";
import { _t } from "../../languageHandler";
import { OwnProfileStore } from "../../stores/OwnProfileStore";
import type SpaceStore from "../../stores/spaces/SpaceStore";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { createServer as defaultCreateServer } from "../../utils/servers/createServer";
import { parseServerInvite } from "../../utils/servers/parseServerInvite";
import { showServerNotListedToast } from "../../toasts/ServerNotListedToast";
import { parseDiscordTemplateCode } from "../../utils/servers/discord/discordTemplateLink";
import {
    type LoadDiscordTemplateFailure,
    loadDiscordTemplate as defaultLoadTemplate,
} from "../../utils/servers/discord/loadDiscordTemplate";
import {
    type DiscordChannelSource,
    type DiscordImportPlan,
    planDiscordImport,
} from "../../utils/servers/discord/discordImportPlan";
import { DiscordImportTooLargeError, makeDiscordImportRecord } from "../../utils/servers/discord/discordImportRecord";
import {
    continueDiscordImport as defaultContinueImport,
    type DiscordImportProgress,
    type DiscordImportResult,
    startDiscordImport as defaultStartImport,
} from "../../utils/servers/discord/discordImport";

interface Props {
    client: MatrixClient;
    /** Closes the dialog. */
    onFinished: () => void;
    /** Whether the user may create a community server, which anyone can join. */
    canChooseAudience: boolean;
    /** Creates the server and its channels. */
    createServer?: typeof defaultCreateServer;
    /** Switches to the new server once it exists. */
    spaceStore?: Pick<SpaceStore, "setActiveSpace">;
    /** A server whose Discord import stopped part way: the flow opens on its progress and finishes it. */
    resumeImport?: Room;
    /** Loads a Discord template. */
    loadTemplate?: typeof defaultLoadTemplate;
    /** Creates a server from a Discord template. */
    startImport?: typeof defaultStartImport;
    /** Finishes a Discord import that stopped part way. */
    continueImport?: typeof defaultContinueImport;
}

/** What Discord called a channel that Aether turns into another kind, shown beside it in the preview. */
function convertedFrom(source: DiscordChannelSource): string | undefined {
    switch (source) {
        case "announcement":
            return _t("desktop|create_server|discord|converted_announcement");
        case "forum":
            return _t("desktop|create_server|discord|converted_forum");
        case "media":
            return _t("desktop|create_server|discord|converted_media");
        case "stage":
            return _t("desktop|create_server|discord|converted_stage");
        default:
            return undefined;
    }
}

/** Why a template could not be loaded, in words. */
function loadFailureMessage(failure: LoadDiscordTemplateFailure): string {
    switch (failure) {
        case "not_found":
            return _t("desktop|create_server|discord|not_found");
        case "rate_limited":
            return _t("desktop|create_server|discord|rate_limited");
        case "failed":
            return _t("desktop|create_server|discord|load_failed");
    }
}

/** The preview of a planned import: its channels as the channel list will show them, and what changes or is left. */
export function previewDiscordImport(plan: DiscordImportPlan): DiscordImportPreview {
    const channelsIn = (category: string | null): DiscordImportPreviewCategory["channels"] =>
        plan.channels
            .filter((channel) => channel.category === category)
            .map((channel) => ({
                key: channel.key,
                name: channel.name,
                kind: channel.kind,
                private: channel.private,
                readOnly: channel.readOnly,
                convertedFrom: convertedFrom(channel.source),
            }));
    const top = channelsIn(null);
    const categories: DiscordImportPreviewCategory[] = [
        ...(top.length > 0 ? [{ key: "", channels: top }] : []),
        ...plan.categories.map((category) => ({
            key: category.key,
            name: category.name,
            channels: channelsIn(category.key),
        })),
    ];

    const count = (test: (channel: DiscordImportPlan["channels"][0]) => boolean): number =>
        plan.channels.filter(test).length;
    const announcement = count((c) => c.source === "announcement");
    const forum = count((c) => c.source === "forum" || c.source === "media");
    const stage = count((c) => c.source === "stage");
    const readOnly = count((c) => c.readOnly && c.source !== "announcement");
    const privateChannels = count((c) => c.private);
    const { skipped } = plan;
    // Only the lines with something to say; each is a literal call so the strings can be found for translation.
    const lines = (entries: [number, () => string][]): string[] =>
        entries.filter(([number]) => number > 0).map(([, text]) => text());

    const changes = lines([
        [announcement, () => _t("desktop|create_server|discord|change_announcement", { count: announcement })],
        [forum, () => _t("desktop|create_server|discord|change_forum", { count: forum })],
        [stage, () => _t("desktop|create_server|discord|change_stage", { count: stage })],
        [readOnly, () => _t("desktop|create_server|discord|change_read_only", { count: readOnly })],
        [privateChannels, () => _t("desktop|create_server|discord|change_private", { count: privateChannels })],
    ]);

    const roleCount = plan.roles.filter((role) => role.id !== "0" && role.name !== "@everyone").length;
    const notImported = [
        _t("desktop|create_server|discord|not_imported_look"),
        _t("desktop|create_server|discord|not_imported_content"),
        roleCount > 0
            ? _t("desktop|create_server|discord|not_imported_roles")
            : _t("desktop|create_server|discord|not_imported_permissions"),
        _t("desktop|create_server|discord|not_imported_settings"),
        ...lines([
            [
                skipped.slowMode,
                () => _t("desktop|create_server|discord|skipped_slow_mode", { count: skipped.slowMode }),
            ],
            [
                skipped.ageRestricted,
                () => _t("desktop|create_server|discord|skipped_age_restricted", { count: skipped.ageRestricted }),
            ],
            [
                skipped.userLimit,
                () => _t("desktop|create_server|discord|skipped_user_limit", { count: skipped.userLimit }),
            ],
            [skipped.bitrate, () => _t("desktop|create_server|discord|skipped_bitrate", { count: skipped.bitrate })],
            [
                skipped.unsupported,
                () => _t("desktop|create_server|discord|skipped_unsupported", { count: skipped.unsupported }),
            ],
        ]),
    ];

    return { categories, channelCount: plan.channels.length, roleCount, changes, notImported };
}

/**
 * Drives the Discord-style "add a server" flow: create a server with a text and a voice channel, or join one with an
 * invite. Joining goes through the usual room view, which then offers the server's channels.
 */
export class CreateServerViewModel
    extends BaseViewModel<CreateServerViewSnapshot, Props>
    implements CreateServerViewActions
{
    private avatar?: File;
    /** The Discord import planned from the loaded template. */
    private plan?: DiscordImportPlan;
    /** The imported server's Space, once it exists, to carry on with after a failure. */
    private importSpaceId?: string;
    /** Stops a running import when the flow closes. */
    private readonly importAbort = new AbortController();
    /** Counts down a wait for the homeserver's rate limit. */
    private waitTimer?: ReturnType<typeof setInterval>;

    public constructor(props: Props) {
        const ownName = OwnProfileStore.instance.displayName || props.client.getUserIdLocalpart() || "";
        super(props, {
            step: props.resumeImport ? "importing" : "start",
            canChooseAudience: props.canChooseAudience,
            canExplore: false,
            audience: "friends",
            name: ownName ? _t("desktop|create_server|default_name", { name: ownName }) : "",
            joinAddress: "",
            importLink: "",
            busy: false,
        });
        this.disposables.track(() => this.revokeAvatarUrl());
        // Closing the flow pauses an import between two requests; the server's menu offers to finish it.
        this.disposables.track(() => this.importAbort.abort(new DOMException("The flow closed", "AbortError")));
        this.disposables.track(() => clearInterval(this.waitTimer));
        void this.checkExplore();
        if (props.resumeImport) {
            this.importSpaceId = props.resumeImport.roomId;
            void this.retryImport();
        }
    }

    /** Public servers can only be listed by homeservers that filter the directory by room type. */
    private async checkExplore(): Promise<void> {
        const { client } = this.props;
        try {
            const canExplore =
                (await client.isVersionSupported("v1.4")) ||
                (await client.doesServerSupportUnstableFeature("org.matrix.msc3827.stable"));
            if (!this.isDisposed) this.snapshot.merge({ canExplore });
        } catch (error) {
            logger.warn("Could not check whether public servers can be listed", error);
        }
    }

    private revokeAvatarUrl(): void {
        const { avatarUrl } = this.snapshot.current;
        if (avatarUrl) URL.revokeObjectURL(avatarUrl);
    }

    public startCreate = (): void => {
        this.snapshot.merge({ step: this.props.canChooseAudience ? "audience" : "customise", error: undefined });
    };

    public startJoin = (): void => {
        this.snapshot.merge({ step: "join", error: undefined });
    };

    public chooseAudience = (audience: CreateServerAudience): void => {
        this.snapshot.merge({ audience, step: "customise", error: undefined });
    };

    public back = (): void => {
        const { step } = this.snapshot.current;
        if (this.snapshot.current.busy || step === "importing") return;
        const previous =
            step === "customise" && this.props.canChooseAudience
                ? "audience"
                : step === "importPreview"
                  ? "import"
                  : "start";
        this.snapshot.merge({ step: previous, error: undefined });
    };

    public setName = (name: string): void => {
        this.snapshot.merge({ name });
    };

    public setAvatar = (file: File): void => {
        this.revokeAvatarUrl();
        this.avatar = file;
        this.snapshot.merge({ avatarUrl: URL.createObjectURL(file) });
    };

    public create = async (): Promise<void> => {
        const { name, audience, busy } = this.snapshot.current;
        if (busy || !name.trim()) return;
        const { client, createServer = defaultCreateServer } = this.props;

        this.snapshot.merge({ busy: true, error: undefined, progress: _t("desktop|create_server|creating_server") });
        try {
            const server = await createServer(client, { name: name.trim(), audience, avatar: this.avatar }, (step) => {
                if (this.isDisposed) return;
                this.snapshot.merge({
                    progress:
                        step === "server"
                            ? _t("desktop|create_server|creating_server")
                            : _t("desktop|create_server|creating_channels"),
                });
            });
            (this.props.spaceStore ?? SDKContextClass.instance.spaceStore).setActiveSpace(server.spaceId, false);
            if (server.listing === "refused") showServerNotListedToast(client, server.spaceId, name.trim());
            defaultDispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: server.textChannelId,
                metricsTrigger: undefined,
            });
            this.props.onFinished();
        } catch (error) {
            logger.error("Failed to create a server", error);
            if (!this.isDisposed) {
                this.snapshot.merge({ busy: false, progress: undefined, error: _t("desktop|create_server|error") });
            }
        }
    };

    public setJoinAddress = (joinAddress: string): void => {
        this.snapshot.merge({ joinAddress, error: undefined });
    };

    public join = (): void => {
        const invite = parseServerInvite(this.snapshot.current.joinAddress);
        if (!invite) {
            this.snapshot.merge({ error: _t("desktop|create_server|invalid_invite") });
            return;
        }
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: invite.roomId,
            room_alias: invite.roomAlias,
            via_servers: invite.viaServers,
            auto_join: true,
            metricsTrigger: undefined,
        });
        this.props.onFinished();
    };

    public startImport = (): void => {
        this.snapshot.merge({ step: "import", error: undefined });
    };

    public setImportLink = (importLink: string): void => {
        this.snapshot.merge({ importLink, error: undefined });
    };

    public loadImport = async (): Promise<void> => {
        const { importLink, busy } = this.snapshot.current;
        if (busy) return;
        const code = parseDiscordTemplateCode(importLink);
        if (!code) {
            this.snapshot.merge({ error: _t("desktop|create_server|discord|invalid_link") });
            return;
        }

        this.snapshot.merge({
            busy: true,
            error: undefined,
            progress: _t("desktop|create_server|discord|loading_template"),
        });
        const { template, failure } = await (this.props.loadTemplate ?? defaultLoadTemplate)(code);
        if (this.isDisposed) return;
        if (!template) {
            this.snapshot.merge({ busy: false, progress: undefined, error: loadFailureMessage(failure) });
            return;
        }

        const plan = planDiscordImport(template);
        try {
            // Refuse a template too large to record before anything is created, not after the server exists.
            makeDiscordImportRecord(plan, "friends", new Map());
        } catch (error) {
            if (!(error instanceof DiscordImportTooLargeError)) throw error;
            this.snapshot.merge({
                busy: false,
                progress: undefined,
                error: _t("desktop|create_server|discord|too_large"),
            });
            return;
        }
        this.plan = plan;
        this.snapshot.merge({
            step: "importPreview",
            busy: false,
            progress: undefined,
            name: plan.name || this.snapshot.current.name,
            importPreview: previewDiscordImport(plan),
        });
    };

    public setAudience = (audience: CreateServerAudience): void => {
        if (audience === "community" && !this.props.canChooseAudience) return;
        this.snapshot.merge({ audience });
    };

    public runImport = async (): Promise<void> => {
        const { name, audience, busy } = this.snapshot.current;
        if (busy || !this.plan || !name.trim()) return;
        const plan = this.plan;
        this.beginImport(plan.channels.length);
        await this.finishImport(() =>
            (this.props.startImport ?? defaultStartImport)(
                this.props.client,
                plan,
                { name: name.trim(), audience: this.props.canChooseAudience ? audience : "friends" },
                this.onImportProgress,
                this.importAbort.signal,
            ),
        );
    };

    public retryImport = async (): Promise<void> => {
        if (this.snapshot.current.busy) return;
        if (!this.importSpaceId) {
            // The server itself was never created: start again.
            return this.runImport();
        }
        const space = this.props.client.getRoom(this.importSpaceId);
        this.beginImport(this.snapshot.current.importTotal);
        await this.finishImport(async () => {
            if (!space) throw new Error("The imported server is not known to this client");
            return (this.props.continueImport ?? defaultContinueImport)(
                this.props.client,
                space,
                this.onImportProgress,
                this.importAbort.signal,
            );
        });
    };

    private beginImport(total: number | undefined): void {
        this.snapshot.merge({
            step: "importing",
            busy: true,
            error: undefined,
            canRetryImport: false,
            importDone: 0,
            importTotal: total,
            progress: _t("desktop|create_server|creating_server"),
        });
    }

    private async finishImport(run: () => Promise<DiscordImportResult>): Promise<void> {
        try {
            const { spaceId, firstTextChannelId } = await run();
            clearInterval(this.waitTimer);
            (this.props.spaceStore ?? SDKContextClass.instance.spaceStore).setActiveSpace(spaceId, false);
            defaultDispatcher.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: firstTextChannelId ?? spaceId,
                metricsTrigger: undefined,
            });
            this.props.onFinished();
        } catch (error) {
            clearInterval(this.waitTimer);
            if (this.isDisposed || this.importAbort.signal.aborted) return;
            logger.error("Failed to import a server from Discord", error);
            this.snapshot.merge({
                busy: false,
                progress: undefined,
                canRetryImport: true,
                error: _t("desktop|create_server|discord|import_failed"),
            });
        }
    }

    private readonly onImportProgress = (progress: DiscordImportProgress): void => {
        if (this.isDisposed) return;
        if (progress.spaceId) this.importSpaceId = progress.spaceId;
        clearInterval(this.waitTimer);
        const message = (): string => {
            if (progress.waitingUntil !== undefined) {
                const seconds = Math.max(1, Math.ceil((progress.waitingUntil - Date.now()) / 1000));
                return _t("desktop|create_server|discord|waiting", { count: seconds });
            }
            if (progress.creatingServer) return _t("desktop|create_server|creating_server");
            if (progress.channel === undefined) return _t("desktop|create_server|discord|finishing");
            return _t("desktop|create_server|discord|creating_channel", {
                current: progress.done + 1,
                total: progress.total,
                name: progress.channel,
            });
        };
        this.snapshot.merge({ importDone: progress.done, importTotal: progress.total, progress: message() });
        if (progress.waitingUntil !== undefined) {
            // Count the wait down, so a long one does not look stuck.
            this.waitTimer = setInterval(() => this.snapshot.merge({ progress: message() }), 1000);
        }
    };

    public explore = (): void => {
        defaultDispatcher.dispatch<ViewDiscoverPayload>({ action: Action.ViewDiscover, section: "spaces" });
        this.props.onFinished();
    };
}
