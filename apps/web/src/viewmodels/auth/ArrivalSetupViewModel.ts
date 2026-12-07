/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";
import { type MatrixClient, MatrixError } from "matrix-js-sdk/src/matrix";
import {
    ARRIVAL_SETUP_STEPS,
    BaseViewModel,
    type ArrivalSetupStep,
    type ArrivalSetupTheme,
    type ArrivalSetupViewModel as ArrivalSetupViewModelInterface,
    type ArrivalSetupViewSnapshot,
    type DesktopVoiceVideoSettingsViewSnapshot,
} from "@element-hq/web-shared-components";
import { copyPlainTextToClipboard } from "@element-hq/element-web-shared-utils";

import { OwnProfileStore } from "../../stores/OwnProfileStore";
import { mediaFromMxc } from "../../customisations/Media";
import { editImage } from "../../components/views/dialogs/ImageCropDialog";
import { ColorThemeViewModel } from "../settings/ColorThemeViewModel";
import { DesktopVoiceVideoSettingsViewModel } from "../settings/DesktopVoiceVideoSettingsViewModel";
import { DirectoryMember, startDmOnFirstMessage } from "../../utils/direct-messages";
import { parseServerInvite } from "../../utils/servers/parseServerInvite";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";

export interface ArrivalSetupViewModelProps {
    client: MatrixClient;
    /** Making it yours is over: the arrival can fade into the app. */
    onFinished: () => void;
}

/** The looks offered, by the id the colour theme settings use. */
const THEMES: { id: string; kind: ArrivalSetupTheme["kind"] }[] = [
    { id: "aether-dark", kind: "night" },
    { id: "aether-light", kind: "day" },
    { id: "discord-onyx", kind: "onyx" },
];

/** Pictures are shown at this size, in pixels, at twice the density of the screen. */
const AVATAR_SIZE = 168;
/** How long "Copied" shows, in ms. */
const COPIED_MS = 1800;

/** The loudness the sound check's ring starts to glow at, and is full at, in dB. */
const QUIET_DB = -62;
const LOUD_DB = -12;

/**
 * Turns what someone typed into a full address: "alex" and "@alex" become "@alex:<own server>", "alex:example.org"
 * gains its "@".
 *
 * @returns the address, or null if it can't be one.
 */
export function toUserId(typed: string, ownServer: string): string | null {
    let id = typed.trim();
    if (!id) return null;
    if (!id.startsWith("@")) id = `@${id}`;
    if (!id.includes(":")) id = `${id}:${ownServer}`;
    return /^@[^:\s]+:[^\s]+$/.test(id) ? id : null;
}

/** How loud a level in dB looks on the ring, from 0 to 1. */
function levelFromDb(db: number | null): number {
    if (db === null) return 0;
    return Math.min(1, Math.max(0, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)));
}

/**
 * Drives {@link ArrivalSetupPanel}: the person's name and picture, a look, a sound check and a way to find their
 * people, one step at a time, right after they make their account.
 */
export class ArrivalSetupViewModel
    extends BaseViewModel<ArrivalSetupViewSnapshot, ArrivalSetupViewModelProps>
    implements ArrivalSetupViewModelInterface
{
    private readonly themes = new ColorThemeViewModel();
    private voice: DesktopVoiceVideoSettingsViewModel | null = null;
    private unsubscribeVoice: (() => void) | null = null;
    /** The new picture, cropped, waiting to be uploaded when the profile is saved. */
    private pendingAvatar: File | null = null;
    private previewUrl: string | null = null;
    private readonly savedName: string;
    /** The picture of the person last found, as the server stores it. */
    private foundAvatarMxc?: string;
    private copiedTimer?: number;
    private ended = false;

    public constructor(props: ArrivalSetupViewModelProps) {
        const userId = props.client.getSafeUserId();
        const savedName = OwnProfileStore.instance.displayName || props.client.getUserIdLocalpart() || userId;
        super(props, {
            step: "profile",
            userId,
            displayName: savedName,
            avatarUrl: OwnProfileStore.instance.getHttpAvatarUrl(AVATAR_SIZE) ?? undefined,
            avatarBusy: false,
            saving: false,
            themes: [],
            theme: "",
            microphone: {
                access: "unknown",
                level: 0,
                hearing: false,
                inputs: [],
                inputId: "",
                outputs: [],
                outputId: "",
            },
            copied: false,
            search: { state: "idle" },
            inviteInvalid: false,
        });
        this.savedName = savedName;
        this.disposables.track(this.themes);
        this.disposables.track(this.themes.subscribe(this.onThemesChanged));
        this.onThemesChanged();
        this.disposables.track(() => {
            this.closeMicrophone();
            window.clearTimeout(this.copiedTimer);
            if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
        });
    }

    private readonly onThemesChanged = (): void => {
        const { groups, selectedId } = this.themes.getSnapshot();
        const all = groups.flatMap((g) => g.themes);
        const themes = THEMES.flatMap(({ id, kind }) => {
            const theme = all.find((t) => t.id === id);
            return theme ? [{ id, kind, colors: theme.colors }] : [];
        });
        this.snapshot.merge({ themes, theme: selectedId ?? "" });
    };

    private go(step: ArrivalSetupStep): void {
        if (step !== "sound") this.closeMicrophone();
        this.snapshot.merge({ step });
        if (step === "sound") this.openMicrophone();
    }

    /** The step after this one, or the app. */
    private forward(): void {
        const next = ARRIVAL_SETUP_STEPS[ARRIVAL_SETUP_STEPS.indexOf(this.snapshot.current.step) + 1];
        if (next) this.go(next);
        else this.end();
    }

    private end(): void {
        if (this.ended) return;
        this.ended = true;
        this.closeMicrophone();
        this.props.onFinished();
    }

    public next = async (): Promise<void> => {
        if (this.snapshot.current.step === "profile") {
            if (!(await this.saveProfile())) return;
        }
        this.forward();
    };

    public skip = (): void => {
        this.forward();
    };

    // --- Profile

    public setDisplayName = (displayName: string): void => {
        this.snapshot.merge({ displayName, profileError: undefined });
    };

    public chooseAvatar = async (file: File): Promise<void> => {
        this.snapshot.merge({ avatarBusy: true, profileError: undefined });
        try {
            const edited = await editImage(file, "avatar");
            if (!edited || this.isDisposed) return;
            this.pendingAvatar = edited;
            if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
            this.previewUrl = URL.createObjectURL(edited);
            this.snapshot.merge({ avatarUrl: this.previewUrl });
        } catch (error) {
            logger.warn("Arrival: could not prepare the picture", error);
            this.snapshot.merge({ profileError: "avatar_failed" });
        } finally {
            if (!this.isDisposed) this.snapshot.merge({ avatarBusy: false });
        }
    };

    /** Saves the name and picture if they changed. @returns whether the profile is saved. */
    private async saveProfile(): Promise<boolean> {
        const { client } = this.props;
        const name = this.snapshot.current.displayName.trim();
        if (!this.pendingAvatar && (!name || name === this.savedName)) return true;
        this.snapshot.merge({ saving: true, profileError: undefined });
        try {
            if (name && name !== this.savedName) await client.setDisplayName(name);
        } catch (error) {
            logger.warn("Arrival: could not save the name", error);
            this.snapshot.merge({ saving: false, profileError: "save_failed" });
            return false;
        }
        try {
            if (this.pendingAvatar) {
                const { content_uri: uri } = await client.uploadContent(this.pendingAvatar);
                await client.setAvatarUrl(uri);
                this.pendingAvatar = null;
            }
        } catch (error) {
            logger.warn("Arrival: could not save the picture", error);
            this.snapshot.merge({ saving: false, profileError: "avatar_failed" });
            return false;
        }
        this.snapshot.merge({ saving: false });
        return true;
    }

    // --- Look

    public selectTheme = (id: string): void => {
        this.themes.selectTheme(id);
    };

    // --- Sound

    private openMicrophone(): void {
        if (this.voice) return;
        const voice = new DesktopVoiceVideoSettingsViewModel({ client: this.props.client, openTab: () => {} });
        this.voice = voice;
        const onVoice = (): void => this.onVoiceChanged(voice.getSnapshot());
        this.unsubscribeVoice = voice.subscribe(onVoice);
        onVoice();
    }

    private closeMicrophone(): void {
        this.unsubscribeVoice?.();
        this.unsubscribeVoice = null;
        this.voice?.dispose();
        this.voice = null;
        this.snapshot.merge({ microphone: { ...this.snapshot.current.microphone, level: 0, hearing: false } });
    }

    private onVoiceChanged(voice: DesktopVoiceVideoSettingsViewSnapshot): void {
        const { access } = this.snapshot.current.microphone;
        this.snapshot.merge({
            microphone: {
                access: voice.devicesVisible ? "granted" : access === "denied" ? "denied" : "unknown",
                level: levelFromDb(voice.inputLevel.level),
                hearing: voice.inputLevel.open,
                inputs: voice.audioInputs,
                inputId: voice.audioInputId,
                outputs: voice.audioOutputs,
                outputId: voice.audioOutputId,
            },
        });
    }

    public allowMicrophone = async (): Promise<void> => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            stream.getTracks().forEach((track) => track.stop());
        } catch (error) {
            logger.warn("Arrival: no microphone", error);
            this.snapshot.merge({ microphone: { ...this.snapshot.current.microphone, access: "denied" } });
            return;
        }
        // Device names only show once allowed: start the check again to see them.
        this.closeMicrophone();
        if (!this.isDisposed && this.snapshot.current.step === "sound") this.openMicrophone();
    };

    public setInput = (id: string): void => {
        void this.voice?.setAudioInput(id);
    };

    public setOutput = (id: string): void => {
        void this.voice?.setAudioOutput(id);
    };

    public playTestSound = (): void => {
        void this.voice?.previewSound("join");
    };

    // --- People

    public copyAddress = async (): Promise<void> => {
        if (!(await copyPlainTextToClipboard(this.snapshot.current.userId))) return;
        this.snapshot.merge({ copied: true });
        window.clearTimeout(this.copiedTimer);
        this.copiedTimer = window.setTimeout(() => this.snapshot.merge({ copied: false }), COPIED_MS);
    };

    public findPerson = async (query: string): Promise<void> => {
        const { client } = this.props;
        const userId = toUserId(query, client.getDomain() ?? "");
        if (!userId) {
            this.snapshot.merge({ search: { state: "not_found" } });
            return;
        }
        this.snapshot.merge({ search: { state: "searching" } });
        let person: { userId: string; displayName: string; avatarMxc?: string };
        try {
            const profile = await client.getProfileInfo(userId);
            person = { userId, displayName: profile.displayname || userId, avatarMxc: profile.avatar_url };
        } catch (error) {
            if (error instanceof MatrixError && error.errcode === "M_NOT_FOUND") {
                this.snapshot.merge({ search: { state: "not_found" } });
                return;
            }
            // Some servers keep profiles private; the address may still be real.
            logger.info("Arrival: could not look up the profile", error);
            person = { userId, displayName: userId };
        }
        if (this.isDisposed) return;
        const avatarUrl = person.avatarMxc
            ? (mediaFromMxc(person.avatarMxc).getSquareThumbnailHttp(80) ?? undefined)
            : undefined;
        this.foundAvatarMxc = person.avatarMxc;
        this.snapshot.merge({
            search: { state: "found", person: { userId, displayName: person.displayName, avatarUrl } },
        });
    };

    public messagePerson = async (): Promise<void> => {
        const person = this.snapshot.current.search.person;
        if (!person) return;
        const member = new DirectoryMember({
            user_id: person.userId,
            display_name: person.displayName,
            avatar_url: this.foundAvatarMxc,
        });
        this.end();
        await startDmOnFirstMessage(this.props.client, [member]);
    };

    public joinServer = (invite: string): void => {
        const parsed = parseServerInvite(invite);
        if (!parsed) {
            this.snapshot.merge({ inviteInvalid: true });
            return;
        }
        this.snapshot.merge({ inviteInvalid: false });
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: parsed.roomId,
            room_alias: parsed.roomAlias,
            via_servers: parsed.viaServers,
            auto_join: true,
            metricsTrigger: undefined,
        });
        this.end();
    };
}
