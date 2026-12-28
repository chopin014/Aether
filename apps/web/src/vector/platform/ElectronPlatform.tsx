/*
Copyright 2024-2025 New Vector Ltd.
Copyright 2022 Šimon Brandner <simon.bra.ag@gmail.com>
Copyright 2018-2021 New Vector Ltd
Copyright 2019 Michael Telatynski <7t3chguy@gmail.com>
Copyright 2016 Aviral Dasgupta
Copyright 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
    type MatrixClient,
    type Room,
    type MatrixEvent,
    type OAuthRegistrationRequest,
} from "matrix-js-sdk/src/matrix";
import React from "react";
import { logger } from "matrix-js-sdk/src/logger";
import { CallStore } from "../../stores/CallStore";
import { uniqueId } from "lodash";

import { installDesktopAudioCapture } from "../../audio/desktop/DesktopAudioCapture";
import { DesktopVoicePipeline } from "../../audio/desktop/DesktopVoicePipeline";

import BasePlatform, { type MediaSession, UpdateCheckStatus, type UpdateStatus } from "../../BasePlatform";
import type BaseEventIndexManager from "../../indexing/BaseEventIndexManager";
import dis from "../../dispatcher/dispatcher";
import SdkConfig from "../../SdkConfig";
import { type IConfigOptions } from "../../IConfigOptions";
import * as rageshake from "../../rageshake/rageshake";
import Modal from "../../Modal";
import InfoDialog from "../../components/views/dialogs/InfoDialog";
import Spinner from "../../components/views/elements/Spinner";
import { Action } from "../../dispatcher/actions";
import { type ActionPayload } from "../../dispatcher/payloads";
import { showDesktopUpdateToast } from "../../toasts/UpdateToast";
import { type CheckUpdatesPayload } from "../../dispatcher/payloads/CheckUpdatesPayload";
import ToastStore from "../../stores/ToastStore";
import GenericExpiringToast from "../../components/views/toasts/GenericExpiringToast";
import { BreadcrumbsStore } from "../../stores/BreadcrumbsStore";
import { UPDATE_EVENT } from "../../stores/AsyncStore";
import { avatarUrlForRoom, getInitialLetter } from "../../Avatar";
import { DesktopCapturerSourcePicker } from "../../components/views/elements/DesktopCapturerSourcePicker";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { SeshatIndexManager } from "./SeshatIndexManager";
import { IPCManager } from "./IPCManager";
import { watchWindowControlsTheme } from "./watchWindowControlsTheme";
import { openMatrixLink } from "./openMatrixLink";
import { serverVersionsForMedia } from "./serverVersionsForMedia";
import { _t } from "../../languageHandler";
import { BadgeOverlayRenderer } from "../../favicon";
import { GenericToast } from "@element-hq/web-shared-components";
import {
    type DesktopUpdateState,
    type DiscordTemplateFetchResult,
    type LinkPreviewFetchKind,
    type LinkPreviewFetchResult,
} from "shared-types";

interface SquirrelUpdate {
    releaseNotes: string;
    releaseName: string;
    releaseDate: Date;
    updateURL: string;
}

const SSO_ID_KEY = "element-desktop-ssoid";

function platformFriendlyName(): string {
    // used to use window.process but the same info is available here
    if (navigator.userAgent.includes("Macintosh")) {
        return "macOS";
    } else if (navigator.userAgent.includes("FreeBSD")) {
        return "FreeBSD";
    } else if (navigator.userAgent.includes("OpenBSD")) {
        return "OpenBSD";
    } else if (navigator.userAgent.includes("SunOS")) {
        return "SunOS";
    } else if (navigator.userAgent.includes("Windows")) {
        return "Windows";
    } else if (navigator.userAgent.includes("Linux")) {
        return "Linux";
    } else {
        return "Unknown";
    }
}

function getUpdateCheckStatus(status: boolean | string): UpdateStatus {
    if (status === true) {
        return { status: UpdateCheckStatus.Downloading };
    } else if (status === false) {
        return { status: UpdateCheckStatus.NotAvailable };
    } else {
        return {
            status: UpdateCheckStatus.Error,
            detail: status,
        };
    }
}

export default class ElectronPlatform extends BasePlatform {
    private readonly ipc = new IPCManager("ipcCall", "ipcReply");
    private readonly eventIndexManager: BaseEventIndexManager = new SeshatIndexManager();
    public readonly initialised: Promise<void>;
    private readonly electron: Electron;
    private protocol!: string;
    private sessionId!: string;
    private badgeOverlayRenderer?: BadgeOverlayRenderer;
    private config!: IConfigOptions;
    private supportedSettings?: Record<string, boolean>;
    private clientStartedPromiseWithResolvers = Promise.withResolvers<void>();
    private updateStateRevision = 0;
    private updateStateSnapshotRequest = 0;
    private hasReceivedDesktopUpdateState = false;
    private lastToastedReadyVersion?: string;

    public constructor() {
        super();

        if (!window.electron) {
            throw new Error("Cannot instantiate ElectronPlatform, window.electron is not set");
        }
        this.electron = window.electron;

        /*
            IPC Call `check_updates` returns:
            true if there is an update available
            false if there is not
            or the error if one is encountered
         */
        this.electron.on("check_updates", (event, status) => {
            dis.dispatch<CheckUpdatesPayload>({
                action: Action.CheckUpdates,
                ...getUpdateCheckStatus(status),
            });
            if (!this.hasReceivedDesktopUpdateState) this.applyLegacyCheckStatus(status);
        });
        this.electron.on("aether:update-state", this.onDesktopUpdateState);

        // `userAccessToken` (IPC) is requested by the main process when appending authentication
        // to media downloads. A reply is sent over the same channel.
        this.electron.on("userAccessToken", () => {
            this.electron.send("userAccessToken", MatrixClientPeg.get()?.getAccessToken());
        });

        // `homeserverUrl` (IPC) is requested by the main process. A reply is sent over the same channel.
        this.electron.on("homeserverUrl", () => {
            this.electron.send("homeserverUrl", MatrixClientPeg.get()?.getHomeserverUrl());
        });

        // `serverSupportedVersions` is requested by the main process when it needs to know if the
        // server supports a particular version. This is primarily used to detect authenticated media
        // support. A reply is sent over the same channel.
        this.electron.on("serverSupportedVersions", async () => {
            this.electron.send("serverSupportedVersions", await serverVersionsForMedia());
        });

        // The page starts without a session, whatever the page before it had.
        this.setMediaSession(undefined);

        this.electron.on("before-quit", async () => {
            logger.log("element-desktop closing");
            await Promise.allSettled([this.leaveCallsBeforeQuit(), Promise.resolve().then(() => rageshake.flush())]);
            this.electron.send("quit-ready");
        });

        this.electron.on("update-downloaded", this.onUpdateDownloaded);

        this.electron.on("preferences", () => {
            dis.fire(Action.ViewUserSettings);
        });

        // A matrix: link opened while the app runs; the desktop host has already checked it.
        this.electron.on("openMatrixLink", (ev, hash) => openMatrixLink(hash));

        this.electron.on("userDownloadCompleted", (ev, { id, name }) => {
            const key = `DOWNLOAD_TOAST_${id}`;

            const onAccept = (): void => {
                this.electron.send("userDownloadAction", { id, open: true });
                ToastStore.sharedInstance().dismissToast(key);
            };

            const onDismiss = (): void => {
                this.electron.send("userDownloadAction", { id });
            };

            ToastStore.sharedInstance().addOrReplaceToast({
                key,
                title: _t("download_completed"),
                props: {
                    description: name,
                    primaryLabel: _t("action|open"),
                    onPrimaryClick: onAccept,
                    dismissLabel: _t("action|dismiss"),
                    onDismiss,
                    numSeconds: 10,
                },
                component: GenericExpiringToast,
                priority: 99,
            });
        });

        if (this.electron.desktopAudio) installDesktopAudioCapture(this.electron.desktopAudio);

        this.electron.on("openDesktopCapturerSourcePicker", async () => {
            const { finished } = Modal.createDialog(DesktopCapturerSourcePicker);
            const [source] = await finished;
            // Deny cancelled requests explicitly so Electron aborts capture without opening an invalid source.
            await this.ipc.call(
                "callDisplayMediaCallback",
                source ?? null,
                !!source && DesktopVoicePipeline.instance.getScreenShareQuality().includeSystemAudio,
            );
        });

        this.electron.on("showToast", async (ev, { title, description, priority = 40 }) => {
            await this.clientStartedPromiseWithResolvers.promise;

            const key = uniqueId("electron_showToast_");
            const onPrimaryClick = (): void => {
                ToastStore.sharedInstance().dismissToast(key);
            };

            ToastStore.sharedInstance().addOrReplaceToast({
                key,
                title,
                props: {
                    description,
                    primaryLabel: _t("action|dismiss"),
                    onPrimaryClick,
                },
                component: GenericToast,
                priority,
            });
        });

        BreadcrumbsStore.instance.on(UPDATE_EVENT, this.onBreadcrumbsUpdate);

        this.initialised = this.initialise();
        void this.getDesktopUpdateState().catch((error) => {
            logger.warn("Unable to read desktop update state", error);
        });
    }

    protected onAction(payload: ActionPayload): void {
        super.onAction(payload);
        // Whitelist payload actions, no point sending most across
        if (["call_state"].includes(payload.action)) {
            this.electron.send("app_onAction", payload);
        }

        if (payload.action === Action.ClientStarted) {
            this.clientStartedPromiseWithResolvers.resolve();
        }
    }

    private async initialise(): Promise<void> {
        const { protocol, sessionId, config, supportedSettings, supportsBadgeOverlay } =
            await this.electron.initialise();
        this.protocol = protocol;
        this.sessionId = sessionId;
        this.config = config;
        this.supportedSettings = supportedSettings;
        if (config.features?.feature_desktop_shell) {
            watchWindowControlsTheme((color, symbolColor) => {
                void this.ipc.call("setWindowControlsTheme", color, symbolColor).catch((error) => {
                    logger.warn("Could not update native window colours", error);
                });
            });
        }
        if (supportsBadgeOverlay) {
            this.badgeOverlayRenderer = new BadgeOverlayRenderer();
        }
    }

    public setMediaSession(session: MediaSession | undefined): void {
        this.electron.send("mediaSession", session);
    }

    public async getConfig(): Promise<IConfigOptions | undefined> {
        await this.initialised;
        return this.config;
    }

    private onBreadcrumbsUpdate = (): void => {
        const rooms = BreadcrumbsStore.instance.rooms.slice(0, 7).map((r) => ({
            roomId: r.roomId,
            avatarUrl: avatarUrlForRoom(
                r,
                Math.floor(60 * window.devicePixelRatio),
                Math.floor(60 * window.devicePixelRatio),
                "crop",
            ),
            initial: getInitialLetter(r.name),
        }));
        void this.ipc.call("breadcrumbs", rooms);
    };

    private onUpdateDownloaded = (ev: Event, { releaseName }: SquirrelUpdate): void => {
        dis.dispatch<CheckUpdatesPayload>({
            action: Action.CheckUpdates,
            status: UpdateCheckStatus.Ready,
        });
        if (this.hasReceivedDesktopUpdateState) return;
        this.updateStateRevision++;
        this.applyDesktopUpdateState({
            ...this.currentDesktopUpdateState,
            status: "ready",
            version: releaseName,
        });
    };

    private onDesktopUpdateState = (_ev: Event, state: DesktopUpdateState): void => {
        this.updateStateRevision++;
        this.hasReceivedDesktopUpdateState = true;
        this.applyDesktopUpdateState(state);
    };

    private applyDesktopUpdateState(state: DesktopUpdateState): void {
        this.publishDesktopUpdateState(state);
        if (state.status !== "ready" || !state.version) return;

        if (this.isUpdateDeferred(state.version) || state.version === this.lastToastedReadyVersion) return;

        this.lastToastedReadyVersion = state.version;
        showDesktopUpdateToast(state.version);
    }

    private applyLegacyCheckStatus(status: boolean | string): void {
        this.updateStateRevision++;
        const current = this.currentDesktopUpdateState;
        if (status === true) {
            this.publishDesktopUpdateState({ ...current, status: "downloading" });
        } else if (status === false) {
            this.publishDesktopUpdateState({ ...current, status: "idle", lastChecked: Date.now() });
        } else {
            this.publishDesktopUpdateState({ ...current, status: "error" });
        }
    }

    public getHumanReadableName(): string {
        return "Electron Platform"; // no translation required: only used for analytics
    }

    /**
     * Return true if platform supports multi-language
     * spell-checking, otherwise false.
     */
    public supportsSpellCheckSettings(): boolean {
        return true;
    }

    public allowOverridingNativeContextMenus(): boolean {
        return true;
    }

    public setNotificationCount(count: number): void {
        if (this.notificationCount === count) return;
        super.setNotificationCount(count);
        if (this.badgeOverlayRenderer) {
            this.badgeOverlayRenderer
                .render(count)
                .then((buffer) => {
                    this.electron.send("setBadgeCount", count, buffer);
                })
                .catch((ex) => {
                    logger.warn("Unable to generate badge overlay", ex);
                });
        } else {
            this.electron.send("setBadgeCount", count);
        }
    }

    public setErrorStatus(errorDidOccur: boolean): void {
        if (!this.badgeOverlayRenderer) {
            super.setErrorStatus(errorDidOccur);
            return;
        }
        // Check before calling super so we don't override the previous state.
        if (this.errorDidOccur !== errorDidOccur) {
            super.setErrorStatus(errorDidOccur);
            let promise: Promise<ArrayBuffer | null>;
            if (errorDidOccur) {
                promise = this.badgeOverlayRenderer.render(this.notificationCount || "×", "#f00");
            } else {
                promise = this.badgeOverlayRenderer.render(this.notificationCount);
            }
            promise
                .then((buffer) => {
                    this.electron.send("setBadgeCount", this.notificationCount, buffer, errorDidOccur);
                })
                .catch((ex) => {
                    logger.warn("Unable to generate badge overlay", ex);
                });
        }
    }

    public supportsNotifications(): boolean {
        return true;
    }

    public maySendNotifications(): boolean {
        return true;
    }

    public displayNotification(
        title: string,
        msg: string,
        avatarUrl: string,
        room: Room,
        ev?: MatrixEvent,
    ): Notification {
        // GNOME notification spec parses HTML tags for styling...
        // Electron Docs state all supported linux notification systems follow this markup spec
        // https://github.com/electron/electron/blob/master/docs/tutorial/desktop-environment-integration.md#linux
        // maybe we should pass basic styling (italics, bold, underline) through from MD
        // we only have to strip out < and > as the spec doesn't include anything about things like &amp;
        // so we shouldn't assume that all implementations will treat those properly. Very basic tag parsing is done.
        if (navigator.userAgent.includes("Linux")) {
            msg = msg.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        }

        const notification = super.displayNotification(title, msg, avatarUrl, room, ev);

        const handler = notification.onclick as () => void;
        notification.onclick = (): void => {
            handler?.();
            void this.ipc.call("focusWindow");
        };

        return notification;
    }

    public loudNotification(ev: MatrixEvent, room: Room): void {
        this.electron.send("loudNotification");
    }

    public needsUrlTooltips(): boolean {
        return true;
    }

    public async getAppVersion(): Promise<string> {
        return this.ipc.call("getAppVersion");
    }

    public supportsSetting(settingName?: string): boolean {
        if (settingName === undefined) return true;
        return this.supportedSettings?.[settingName] === true;
    }

    public async getSettingValue(settingName: string): Promise<any> {
        await this.initialised;
        return this.electron.getSettingValue(settingName);
    }

    public async setSettingValue(settingName: string, value: any): Promise<void> {
        await this.initialised;
        return this.electron.setSettingValue(settingName, value);
    }

    public async canSelfUpdate(): Promise<boolean> {
        const feedUrl = await this.ipc.call("getUpdateFeedUrl");
        return Boolean(feedUrl);
    }

    public override async getDesktopUpdateState(): Promise<DesktopUpdateState> {
        const request = ++this.updateStateSnapshotRequest;
        const revision = this.updateStateRevision;
        const state = (await this.ipc.call("getDesktopUpdateState")) as DesktopUpdateState;
        if (request === this.updateStateSnapshotRequest && revision === this.updateStateRevision) {
            this.hasReceivedDesktopUpdateState = true;
            this.applyDesktopUpdateState(state);
        }
        return { ...this.currentDesktopUpdateState };
    }

    public override deferUpdate(newVersion: string): void {
        super.deferUpdate(newVersion);
        if (this.lastToastedReadyVersion === newVersion) this.lastToastedReadyVersion = undefined;
    }

    public startUpdateCheck(): void {
        if (!["ready", "downloading", "unsupported"].includes(this.currentDesktopUpdateState.status)) {
            this.updateStateRevision++;
            this.publishDesktopUpdateState({ ...this.currentDesktopUpdateState, status: "checking" });
        }
        super.startUpdateCheck();
        this.electron.send("check_updates");
    }

    private async leaveCallsBeforeQuit(): Promise<void> {
        await Promise.allSettled([...CallStore.instance.connectedCalls].map((call) => call.disconnect()));
    }

    public async installUpdate(): Promise<void> {
        await this.leaveCallsBeforeQuit();
        // IPC to the main process to install the update, since quitAndInstall
        // doesn't fire the before-quit event so the main process needs to know
        // it should exit.
        this.electron.send("install_update");
    }

    public getDefaultDeviceDisplayName(): string {
        const brand = SdkConfig.get().brand;
        return _t("desktop_default_device_name", {
            brand,
            platformName: platformFriendlyName(),
        });
    }

    public requestNotificationPermission(): Promise<string> {
        return Promise.resolve("granted");
    }

    public reload(): void {
        window.location.reload();
    }

    public getEventIndexingManager(): BaseEventIndexManager | null {
        return this.eventIndexManager;
    }

    /** Reads the operating system preferences rather than Chromium’s default language. */
    public async getSystemLanguages(): Promise<string[]> {
        return this.ipc.call("getSystemLanguages");
    }

    /** Reads input idle time for the whole computer, so using another app does not count as being away. */
    public async getSystemIdleTime(): Promise<number | null> {
        try {
            const seconds: unknown = await this.ipc.call("getSystemIdleTime");
            return typeof seconds === "number" && Number.isFinite(seconds) ? seconds * 1000 : null;
        } catch {
            // A desktop host from before this call existed answers with an error.
            return null;
        }
    }

    /** Has the desktop host's main process fetch the template, with its own size and time limits. */
    public async fetchDiscordTemplate(code: string): Promise<DiscordTemplateFetchResult> {
        return this.ipc.call("fetchDiscordTemplate", code);
    }

    /** Asks for one folder, where the desktop host then saves each of the files. */
    public async prepareDownloads(): Promise<((name: string) => Promise<void>) | undefined> {
        let folder: number | null;
        try {
            folder = await this.ipc.call("pickDownloadFolder");
        } catch {
            // A desktop host from before this call existed answers with an error. Each file then asks where to go.
            return async () => {};
        }
        if (folder === null) return undefined;
        return async (name) => {
            await this.ipc.call("expectDownload", folder, name);
        };
    }

    public get canFetchLinkPreviews(): boolean {
        return true;
    }

    /** Has the desktop host's main process ask the site, with its own limits on what may be asked. */
    public async fetchForLinkPreview(url: string, kind: LinkPreviewFetchKind): Promise<LinkPreviewFetchResult> {
        return this.ipc.call("fetchForLinkPreview", url, kind);
    }

    /** Reads the system's Do Not Disturb state from the desktop host, where the desktop exposes it. */
    public async isSystemDoNotDisturb(): Promise<boolean> {
        try {
            // The host answers null when it cannot read the state on this system.
            return (await this.ipc.call("getSystemDoNotDisturb")) === true;
        } catch {
            // A desktop host from before this call existed answers with an error.
            return false;
        }
    }

    public async setLanguage(preferredLangs: string[]): Promise<any> {
        return this.ipc.call("setLanguage", preferredLangs);
    }

    public setSpellCheckEnabled(enabled: boolean): void {
        this.ipc.call("setSpellCheckEnabled", enabled).catch((error) => {
            logger.log("Failed to send setSpellCheckEnabled IPC to Electron");
            logger.error(error);
        });
    }

    public async getSpellCheckEnabled(): Promise<boolean> {
        return this.ipc.call("getSpellCheckEnabled");
    }

    public setSpellCheckLanguages(preferredLangs: string[]): void {
        this.ipc.call("setSpellCheckLanguages", preferredLangs).catch((error) => {
            logger.log("Failed to send setSpellCheckLanguages IPC to Electron");
            logger.error(error);
        });
    }

    public async getSpellCheckLanguages(): Promise<string[]> {
        return this.ipc.call("getSpellCheckLanguages");
    }

    public async getDesktopCapturerSources(options: GetSourcesOptions): Promise<Array<DesktopCapturerSource>> {
        return this.ipc.call("getDesktopCapturerSources", options);
    }

    public supportsDesktopCapturer(): boolean {
        return true;
    }

    public supportsJitsiScreensharing(): boolean {
        // See https://github.com/element-hq/element-web/issues/4880
        return false;
    }

    public async getAvailableSpellCheckLanguages(): Promise<string[]> {
        return this.ipc.call("getAvailableSpellCheckLanguages");
    }

    public getSSOCallbackUrl(fragmentAfterLogin?: string): URL {
        const url = super.getSSOCallbackUrl(fragmentAfterLogin);
        url.protocol = this.protocol;
        url.searchParams.set(SSO_ID_KEY, this.sessionId);
        return url;
    }

    public startSingleSignOn(
        mxClient: MatrixClient,
        loginType: "sso" | "cas",
        fragmentAfterLogin: string,
        idpId?: string,
    ): void {
        // this will get intercepted by electron-main will-navigate
        super.startSingleSignOn(mxClient, loginType, fragmentAfterLogin, idpId);
        Modal.createDialog(InfoDialog, {
            title: _t("auth|sso_complete_in_browser_dialog_title"),
            description: <Spinner />,
        });
    }

    public navigateForwardBack(back: boolean): void {
        void this.ipc.call(back ? "navigateBack" : "navigateForward");
    }

    public overrideBrowserShortcuts(): boolean {
        return true;
    }

    public async getPickleKey(userId: string, deviceId: string): Promise<string | null> {
        return (await this.ipc.call("getPickleKey", userId, deviceId)) ?? null;
    }

    public async createPickleKey(userId: string, deviceId: string): Promise<string | null> {
        try {
            return await this.ipc.call("createPickleKey", userId, deviceId);
        } catch {
            // if we can't connect to the password storage, assume there's no
            // pickle key
            return null;
        }
    }

    public async destroyPickleKey(userId: string, deviceId: string): Promise<void> {
        try {
            await this.ipc.call("destroyPickleKey", userId, deviceId);
        } catch {}
    }

    public async clearStorage(): Promise<void> {
        try {
            await super.clearStorage();
            await this.ipc.call("clearStorage");
        } catch {}
    }

    public get baseUrl(): string {
        // This configuration is element-desktop specific so the types here do not know about it
        return (SdkConfig.get() as unknown as Record<string, string>)["web_base_url"] ?? "https://app.element.io";
    }

    public get defaultOAuthClientUri(): string {
        // Default to element.io as our scheme `io.element.desktop` is within its scope on default MAS policies
        return "https://element.io";
    }

    public async getOAuthClientMetadata(): Promise<OAuthRegistrationRequest> {
        const baseMetadata = await super.getOAuthClientMetadata();
        return {
            ...baseMetadata,
            application_type: "native",
        };
    }

    public getOAuthClientState(): string {
        return `:${SSO_ID_KEY}:${this.sessionId}`;
    }

    /**
     * The URL to return to after a successful OIDC authentication
     */
    public getOAuthCallbackUrl(): URL {
        const url = super.getOAuthCallbackUrl();
        url.protocol = this.protocol;
        // Trim the double slash into a single slash to comply with https://datatracker.ietf.org/doc/html/rfc8252#section-7.1
        if (url.href.startsWith(`${url.protocol}//`)) {
            url.href = url.href.replace("://", ":/");
        }
        return url;
    }

    public checkSessionLockFree(): boolean {
        return true;
    }

    public async getSessionLock(_onNewInstance: () => Promise<void>): Promise<boolean> {
        return true;
    }
}
