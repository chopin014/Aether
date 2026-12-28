import { logger } from "matrix-js-sdk/src/logger";
import type { ReactNode } from "react";
import {
    BaseViewModel,
    type DesktopCallStageCallee,
    type DesktopCallStageDeviceOption,
    type DesktopCallStageLayoutMode,
    type DesktopCallStageParticipantTile,
    type DesktopCallStageQualityState,
    type DesktopCallStageScreenShareTile,
    type DesktopCallStageViewModel as DesktopCallStageViewModelInterface,
    type DesktopCallStageViewSnapshot,
    WATCH_TOGETHER_TILE_ID,
} from "@element-hq/web-shared-components";
import {
    ClientEvent,
    KnownMembership,
    type MatrixClient,
    type MatrixEvent,
    type RoomMember,
    RoomStateEvent,
} from "matrix-js-sdk/src/matrix";
import { isVideoRoom } from "../../utils/video-rooms";
import { mediaFromMxc } from "../../customisations/Media";

import type {
    AetherCallPresentationBridge,
    AetherMediaVolumeController,
    AetherParticipantMediaItem,
    AetherScreenShareMediaItem,
} from "../../components/views/voip/AetherCallPresentationTypes";
import { getInitialLetter } from "../../Avatar";
import DMRoomMap from "../../utils/DMRoomMap";
import MediaDeviceHandler, { MediaDeviceHandlerEvent, MediaDeviceKindEnum } from "../../MediaDeviceHandler";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import ActiveWidgetStore, { ActiveWidgetStoreEvent } from "../../stores/ActiveWidgetStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { showRoomInviteDialog } from "../../RoomInvite";
import { DesktopVoicePipeline } from "../../audio/desktop/DesktopVoicePipeline";
import { _t } from "../../languageHandler";
import { CallEvent, type ElementCall } from "../../models/Call";
import { resolveScreenShareQuality } from "../../audio/desktop/ScreenShareQuality";

import { RichProfileStore } from "../../profile/RichProfileStore";
import { appearanceFromRichProfile } from "../../profile/richProfileView";

import { SoundboardViewModel } from "./SoundboardViewModel";
import { WatchTogetherViewModel } from "./WatchTogetherViewModel";
import { RemotePlayViewModel } from "./RemotePlayViewModel";
import type { SoundLevel } from "../../activities/remote-play/RemotePlaySound";
import { VoiceUserMenuViewModel } from "./VoiceUserMenuViewModel";
import {
    MAX_USER_VOLUME,
    VoiceUserPreferences,
    VoiceUserPreferencesEvent,
} from "../../audio/desktop/VoiceUserPreferences";
import { getServerVoiceMute, onServerVoiceMutesChanged } from "../../utils/call/serverVoiceMute";
import {
    getPublishedVoiceState,
    type PublishedVoiceStateContent,
    VOICE_STATE_EVENT_TYPE,
} from "../../utils/call/publishedVoiceState";
import { DesktopCallRingtone } from "../../audio/DesktopCallRingtone";
import { streamKey, type StreamWatching, StreamWatchingEvent } from "../../utils/call/StreamWatching";
import { liveStreamersOf } from "../../utils/call/liveStreamers";

/** The existing call engine and Matrix client shown by the desktop stage. */
export interface DesktopCallStageViewModelProps {
    readonly client: MatrixClient;
    readonly call: ElementCall;
    readonly bridge: AetherCallPresentationBridge;
}

/** The frame rate of a share others play a game on. */
const REMOTE_PLAY_FRAME_RATE = 60;

const clampVolumePercent = (percent: number): number =>
    Number.isFinite(percent) ? Math.max(0, Math.min(MAX_USER_VOLUME * 100, Math.round(percent))) : 100;

/**
 * The screen a participant tile's device shares, if any. The call engine gives each device its own participant tile,
 * and names that device's share after it (`<participant tile id>:screen-share`), so a person sharing from one of two
 * devices only marks that device's tile.
 */
const sharedScreenOf = (
    item: AetherParticipantMediaItem,
    screenShares: readonly AetherScreenShareMediaItem[],
): AetherScreenShareMediaItem | undefined => screenShares.find((share) => share.id === `${item.id}:screen-share`);

const mapParticipantTile = (
    client: MatrixClient,
    item: AetherParticipantMediaItem,
    screenShares: readonly AetherScreenShareMediaItem[],
    soundboardUsers?: ReadonlySet<string>,
): DesktopCallStageParticipantTile => {
    const avatarUrl = item.avatarMxcUrl
        ? (mediaFromMxc(item.avatarMxcUrl, client).getSquareThumbnailHttp(96) ?? undefined)
        : undefined;
    const profile =
        SettingsStore.getValue("showProfileAppearance") && !client.isUserIgnored(item.userId)
            ? RichProfileStore.forClient(client).get(item.userId)
            : undefined;
    // What this user chose for the person on this device: their volume, a mute and a hidden camera.
    const preference = item.local ? undefined : VoiceUserPreferences.instance.get(item.userId);
    const videoHidden = preference?.videoDisabled ?? false;
    return {
        id: item.id,
        userId: item.userId,
        displayName: item.displayName,
        avatarUrl,
        initialLetter: getInitialLetter(item.displayName || item.userId) || "?",
        appearance: profile ? appearanceFromRichProfile(profile, item.avatarMxcUrl) : undefined,
        local: item.local,
        speaking: item.speaking,
        soundboardPlaying: soundboardUsers?.has(item.userId) || undefined,
        audioEnabled: item.audioEnabled,
        videoEnabled: item.videoEnabled && !videoHidden,
        deafened: item.deafened,
        mirror: item.mirror,
        waitingForMedia: item.waitingForMedia,
        unencryptedWarning: item.unencryptedWarning,
        encryptionStatus: item.encryptionStatus,
        handRaisedAt: item.handRaisedAt,
        reactionEmoji: item.reactionEmoji,
        video: videoHidden ? null : item.video,
        locallyMuted: preference?.muted ?? false,
        screenShareTileId: sharedScreenOf(item, screenShares)?.id,
    };
};

const mapScreenShareTile = (
    client: MatrixClient,
    item: AetherScreenShareMediaItem,
    watching: StreamWatching,
    sharesWithSound?: Set<string>,
): DesktopCallStageScreenShareTile => {
    // A share keeps its volume once it had sound, so the control does not vanish while its sound comes another way.
    if (item.audioEnabled) sharesWithSound?.add(item.id);
    const hasSound = item.audioEnabled || !!sharesWithSound?.has(item.id);
    const avatarUrl = item.avatarMxcUrl
        ? (mediaFromMxc(item.avatarMxcUrl, client).getSquareThumbnailHttp(96) ?? undefined)
        : undefined;
    const vol = item.streamAudioVolume;
    return {
        id: item.id,
        userId: item.userId,
        sharerIdentity: item.identity ?? undefined,
        displayName: item.displayName,
        avatarUrl,
        initialLetter: getInitialLetter(item.displayName || item.userId) || "?",
        local: item.local,
        videoEnabled: item.videoEnabled,
        audioEnabled: item.audioEnabled,
        unencryptedWarning: item.unencryptedWarning,
        encryptionStatus: item.encryptionStatus,
        video: item.video,
        // Only a share that carries sound has a volume to set.
        hasStreamAudioVolumeControl: !item.local && vol !== null && hasSound,
        streamAudioVolumePercent: vol ? clampVolumePercent(vol.volume * 100) : 100,
        streamAudioMuted: vol ? watching.isMuted(vol) : false,
        watching: watching.isWatching(item),
    };
};

/**
 * The people of a conversation who are not in its call: while the call rings, the ones it rings; and where Aether rings
 * them itself, once the ringing stops (they declined, did not answer or left), the ones who can be rung again.
 */
const conversationCallees = (
    client: MatrixClient,
    call: ElementCall,
    phase: AetherCallPresentationBridge["state"]["phase"],
    ringing: AetherCallPresentationBridge["state"]["ringing"],
    participants: readonly AetherParticipantMediaItem[],
): DesktopCallStageCallee[] => {
    const room = client.getRoom(call.roomId);
    if (!room || isVideoRoom(room)) return [];
    const ringsHere = call.outgoingRing !== undefined;
    const inCall = phase === "in_call" || phase === "joining";
    if (ringing !== "ringing" && !(ringsHere && inCall)) return [];
    const present = new Set(participants.map((participant) => participant.userId));
    for (const member of call.participants.keys()) present.add(member.userId);
    for (const userId of call.absentUsers) present.delete(userId);
    return room
        .getMembers()
        .filter(
            (member) =>
                (member.membership === KnownMembership.Join || member.membership === KnownMembership.Invite) &&
                member.userId !== client.getUserId() &&
                !present.has(member.userId),
        )
        .map((member) => {
            const mxc = member.getMxcAvatarUrl();
            return {
                userId: member.userId,
                displayName: member.name,
                avatarUrl: mxc ? (mediaFromMxc(mxc, client).getSquareThumbnailHttp(96) ?? undefined) : undefined,
                initialLetter: getInitialLetter(member.name || member.userId) || "?",
                ringing: ringing === "ringing",
            };
        });
};

/**
 * A tile for someone the call has not reported media for yet: the user while joining, or a person already in it.
 * Someone already in it is shown muted or deafened as their devices published, so the tile does not change when
 * their media arrives.
 */
const pendingParticipant = (
    client: MatrixClient,
    person: { userId: string; name: string; mxc?: string | null },
    local: boolean,
    id = `pending:${person.userId}`,
    published?: PublishedVoiceStateContent,
): AetherParticipantMediaItem => ({
    id,
    userId: person.userId,
    displayName: person.name,
    avatarMxcUrl: person.mxc ?? undefined,
    local,
    speaking: false,
    audioEnabled: local ? !SettingsStore.getValue("audioInputMuted") : !published?.muted,
    videoEnabled: false,
    deafened: local ? SettingsStore.getValue("desktopDeafened") : (published?.deafened ?? false),
    mirror: false,
    waitingForMedia: true,
    unencryptedWarning: false,
    encryptionStatus: "connecting",
    handRaisedAt: null,
    reactionEmoji: null,
    video: null,
    microphoneVolume: null,
});

/**
 * The participants with the user among them. Element Call reports nobody for a moment as it goes from joining to in
 * the call, which made the user's own tile vanish and come back while a conversation rang.
 *
 * @param localTileId - The ID Element Call last gave the user's tile, so that the stand-in is the same tile.
 */
const withLocalUser = (
    client: MatrixClient,
    call: ElementCall,
    participants: readonly AetherParticipantMediaItem[],
    localTileId?: string,
): readonly AetherParticipantMediaItem[] => {
    const me = client.getUserId();
    if (!me || participants.some((participant) => participant.local)) return participants;
    const member = client.getRoom(call.roomId)?.getMember(me);
    const person = { userId: me, name: member?.name ?? me, mxc: member?.getMxcAvatarUrl() };
    return [pendingParticipant(client, person, true, localTileId), ...participants];
};

/**
 * What the stage shows for the engine's state. A call the user asked to join is shown as joining straight away,
 * even while Element Call still sits in its lobby for a moment before joining by itself, and until the engine reports
 * media, the stage shows who it already knows about: the user, the people already in the call, and, in a direct
 * conversation that nobody else is in yet, the person being called. Element Call replaces them as it connects.
 *
 * @param localTileId - The ID Element Call last gave the user's tile, see {@link withLocalUser}.
 */
const presentedState = (
    client: MatrixClient,
    call: ElementCall,
    state: AetherCallPresentationBridge["state"],
    ringPending = false,
    localTileId?: string,
): {
    phase: AetherCallPresentationBridge["state"]["phase"];
    participants: readonly AetherParticipantMediaItem[];
    ringing: AetherCallPresentationBridge["state"]["ringing"];
} => {
    const joining = state.phase === "joining" || (state.phase === "lobby" && call.joinRequested && !state.fatalError);
    const alone = state.participants.every((participant) => participant.local);
    const isConversation = !!DMRoomMap.shared()?.getUserIdForRoomId(call.roomId);
    // Where Aether rings the others itself, it knows how the ringing goes from the click on.
    const hostRing = call.outgoingRing;
    if (!joining || !alone) {
        // Element Call reports being in the call a moment before it reports ringing; keep showing who is called.
        const ringing =
            hostRing !== undefined
                ? hostRing
                : (state.ringing ??
                  (ringPending && isConversation && alone && state.phase === "in_call" ? "ringing" : null));
        // In the call, Element Call reports nobody for a moment while it moves from joining to its media.
        const participants =
            joining || (state.phase === "in_call" && state.participants.length === 0)
                ? withLocalUser(client, call, state.participants, localTileId)
                : state.participants;
        return { phase: joining ? "joining" : state.phase, participants, ringing };
    }
    const me = client.getUserId();
    const participants = [...withLocalUser(client, call, state.participants, localTileId)];
    const room = client.getRoom(call.roomId);
    for (const [member, devices] of call.participants) {
        if (member.userId === me || participants.some((participant) => participant.userId === member.userId)) continue;
        participants.push(
            pendingParticipant(
                client,
                { userId: member.userId, name: member.name, mxc: member.getMxcAvatarUrl() },
                false,
                undefined,
                room ? getPublishedVoiceState(room, member.userId, devices) : undefined,
            ),
        );
    }
    // A direct conversation nobody else is in rings the other person once joined; show them as called already.
    const ringsSomeone = isConversation && participants.every((p) => p.local);
    const ringing = hostRing !== undefined ? hostRing : (state.ringing ?? (ringsSomeone ? "ringing" : null));
    return { phase: "joining", participants, ringing };
};

/** The screen shares the user sees, their own and those they watch, in the order the call gives them. */
const watchedShares = (
    call: ElementCall,
    shares: readonly AetherScreenShareMediaItem[],
): readonly AetherScreenShareMediaItem[] => shares.filter((share) => call.streamWatching.isWatching(share));

/** Everyone already in the call, shown in the lobby before the user joins. */
const lobbyParticipants = (client: MatrixClient, members: Iterable<RoomMember>): DesktopCallStageCallee[] =>
    [...members]
        .map((member) => {
            const mxc = member.getMxcAvatarUrl();
            return {
                userId: member.userId,
                displayName: member.name,
                avatarUrl: mxc ? (mediaFromMxc(mxc, client).getSquareThumbnailHttp(96) ?? undefined) : undefined,
                initialLetter: getInitialLetter(member.name || member.userId) || "?",
            };
        })
        .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));

/** Adapts the retained call engine to Aether's stage, device controls, and independent audio gains. */
export class DesktopCallStageViewModel
    extends BaseViewModel<DesktopCallStageViewSnapshot, DesktopCallStageViewModelProps>
    implements DesktopCallStageViewModelInterface
{
    private bridge: AetherCallPresentationBridge;
    /**
     * Whether this call's ringing has yet to be reported: until Element Call says how ringing went, or somebody else
     * joins, a conversation call shows the person being called.
     */
    private ringPending = true;
    /** The ID Element Call last gave the user's own tile, see {@link withLocalUser}. */
    private localTileId?: string;
    /** Microphone playback of each remote person, by user ID; someone in the call twice has two. */
    private readonly participantVolumes = new Map<string, AetherMediaVolumeController[]>();
    private readonly screenShareVolumes = new Map<string, AetherMediaVolumeController>();
    /** Screen shares that carried sound at some point, by tile id. */
    private readonly sharesWithSound = new Set<string>();
    private readonly profileSubscriptions = new Map<string, () => void>();
    private deviceChangeGeneration = 0;
    private deviceEnumerationGeneration = 0;
    private readonly ringtone = new DesktopCallRingtone();
    private ringtoneStarted = false;

    private qualityUpdate: Promise<void> = Promise.resolve();
    private watchTogether?: WatchTogetherViewModel;
    private remotePlay?: RemotePlayViewModel;
    /** The share's frame rate before others started playing on it, to go back to when they stop. */
    private frameRateBeforeRemotePlay: number | null = null;
    /** The quality preference's revision after this stage last saved it; a later one was saved elsewhere. */
    private savedQualityRevision = -1;
    /** Whether this device was hosting remote play when last checked. */
    private remotePlayHosting = false;
    private participantsOpenBeforeFullscreen = true;
    /** Whether this stage is reporting the call's streams, which tells it nothing it does not already know. */
    private reportingStreams = false;

    public constructor(props: DesktopCallStageViewModelProps) {
        const { state } = props.bridge;
        const docked = ActiveWidgetStore.instance.isDocked(props.call.widget.id, props.call.widget.roomId);
        const room = props.client.getRoom(props.call.roomId);
        const presented = presentedState(props.client, props.call, state, true);
        super(props, {
            presentation: room && isVideoRoom(room) ? "channel" : "conversation",
            phase: presented.phase,
            roomName: state.roomName,
            participantCount: state.participantCount,
            connected: state.connected,
            reconnecting: state.reconnecting,
            encrypted: state.encrypted,
            keyRotationSuppressed: state.keyRotationSuppressed,
            localAudioEnabled: state.localAudioEnabled,
            localVideoEnabled: state.localVideoEnabled,
            localDeafened: SettingsStore.getValue("desktopDeafened"),
            sharingScreen: state.sharingScreen,
            canShareScreen: state.canShareScreen,
            miniMode:
                !docked &&
                ActiveWidgetStore.instance.getWidgetPersistence(props.call.widget.id, props.call.widget.roomId),
            isFullscreen: typeof document !== "undefined" && Boolean(document.fullscreenElement),
            participantsOpen: true,
            layoutMode: watchedShares(props.call, state.screenShares).length > 0 ? "spotlight" : "grid",
            spotlightTileId: watchedShares(props.call, state.screenShares)[0]?.id ?? null,
            activeMenu: null,
            openTileMenuId: null,
            audioInputDevices: [],
            audioOutputDevices: [],
            videoInputDevices: [],
            participants: presented.participants.map((p) =>
                mapParticipantTile(props.client, p, state.screenShares, props.call.soundboardUserIds),
            ),
            screenShares: state.screenShares.map((s) => mapScreenShareTile(props.client, s, props.call.streamWatching)),
            lobbyPreviewVideo: state.lobbyPreviewVideo,
            screenShareQuality: state.screenShareQuality,
            screenSharePolicyLimits: state.screenSharePolicyLimits,
            fatalError: state.fatalError,
            screenShareError: state.screenShareError,
            deviceError: null,
            needsDevicePermissions: state.needsDevicePermissions,
            permissionError: state.permissionError,
            supportsReactions: state.supportsReactions,
            localHandRaised: state.participants.some(
                (participant) => participant.local && participant.handRaisedAt !== null,
            ),
            ringing: presented.ringing,
            callees: conversationCallees(
                props.client,
                props.call,
                presented.phase,
                presented.ringing,
                presented.participants,
            ),
            lobbyParticipants: lobbyParticipants(props.client, props.call.participants.keys()),
            liveStreamers: liveStreamersOf(props.client, props.call),
            participantMenu: null,
            canShareSystemAudio: !window.electron || !!window.electron.desktopAudio,
        });
        const soundboard = SoundboardViewModel.acquire({ client: props.client, call: props.call });
        this.disposables.track(soundboard.release);
        this.snapshot.merge({ soundboard: soundboard.vm });
        const watchTogether = WatchTogetherViewModel.acquire({ client: props.client, call: props.call });
        this.disposables.track(watchTogether.release);
        this.watchTogether = watchTogether.vm;
        this.snapshot.merge({
            watchTogether: watchTogether.vm,
            watchTogetherActive: watchTogether.vm.getSnapshot().active,
        });
        this.disposables.track(watchTogether.vm.subscribe(this.onWatchTogetherChanged));
        const remotePlay = RemotePlayViewModel.acquire({ client: props.client, call: props.call });
        this.disposables.track(remotePlay.release);
        this.disposables.track(() => {
            // Leaving while others play: the next share starts from the sharer's own rate, unless they chose since.
            const previous = this.frameRateBeforeRemotePlay;
            const pipeline = DesktopVoicePipeline.instance;
            if (previous !== null && pipeline.screenShareQualityRevision === this.savedQualityRevision) {
                pipeline.setScreenShareQuality({ frameRate: previous });
            }
        });
        this.remotePlay = remotePlay.vm;
        this.snapshot.merge({
            remotePlay: remotePlay.vm,
            shareComputer: remotePlay.vm.getSnapshot().shareComputer,
            letOthersPlay: remotePlay.vm.getSnapshot().letOthersPlay,
        });
        this.disposables.track(remotePlay.vm.subscribe(this.onRemotePlayChanged));
        this.syncGameSound();
        if (watchTogether.vm.getSnapshot().active) {
            this.snapshot.merge({ layoutMode: "spotlight", spotlightTileId: WATCH_TOGETHER_TILE_ID });
        }
        this.bridge = props.bridge;
        this.syncVolumeMaps(state.participants, state.screenShares);
        this.applyUserPreferences();
        // The floating stream window and the channel list watch streams through the call: report what is shown.
        const watching = props.call.streamWatching;
        watching.setStreams(this, state.screenShares);
        // Reporting mutes the streams the user does not watch: show their sound as it now is.
        this.snapshot.merge({ screenShares: this.screenShareTiles() });
        this.syncGameSound();
        this.disposables.track(() => watching.stopReporting(this));
        this.disposables.trackListener(watching, StreamWatchingEvent.Changed, this.onStreamWatchingChanged);
        this.disposables.trackListener(watching, StreamWatchingEvent.Focus, this.onStreamFocus);
        this.disposables.trackListener(props.client, RoomStateEvent.Events, this.onRoomState);
        this.syncProfiles();
        this.disposables.track(() => {
            for (const unsubscribe of this.profileSubscriptions.values()) unsubscribe();
            this.profileSubscriptions.clear();
        });
        const appearanceRef = SettingsStore.watchSetting("showProfileAppearance", null, this.refreshProfiles);
        this.disposables.track(() => SettingsStore.unwatchSetting(appearanceRef));
        this.disposables.trackListener(props.client, ClientEvent.AccountData, this.refreshProfiles);

        const deafenRef = SettingsStore.watchSetting("desktopDeafened", null, this.onDeafenChanged);
        this.disposables.track(() => SettingsStore.unwatchSetting(deafenRef));
        for (const setting of ["webrtc_audioinput", "webrtc_audiooutput", "webrtc_videoinput"] as const) {
            const ref = SettingsStore.watchSetting(setting, null, this.refreshDevices);
            this.disposables.track(() => SettingsStore.unwatchSetting(ref));
        }

        if (navigator.mediaDevices?.addEventListener) {
            navigator.mediaDevices.addEventListener("devicechange", this.refreshDevices);
            this.disposables.track(() =>
                navigator.mediaDevices.removeEventListener("devicechange", this.refreshDevices),
            );
        }

        this.disposables.trackListener(ActiveWidgetStore.instance, ActiveWidgetStoreEvent.Dock, this.onDockChanged);
        this.disposables.trackListener(ActiveWidgetStore.instance, ActiveWidgetStoreEvent.Undock, this.onDockChanged);
        this.disposables.trackListener(
            MediaDeviceHandler.instance,
            MediaDeviceHandlerEvent.AudioOutputChanged,
            this.refreshDevices,
        );

        if (typeof document !== "undefined") {
            const onFullscreenChange = (): void => {
                if (this.isDisposed) return;
                const isFullscreen = Boolean(document.fullscreenElement);
                if (isFullscreen === this.snapshot.current.isFullscreen) return;
                // Fullscreen gives the focused tile the whole screen; leaving it brings back the strip as it was.
                if (isFullscreen) {
                    this.participantsOpenBeforeFullscreen = this.snapshot.current.participantsOpen ?? true;
                    this.snapshot.merge({ isFullscreen, participantsOpen: false });
                } else {
                    this.snapshot.merge({ isFullscreen, participantsOpen: this.participantsOpenBeforeFullscreen });
                }
            };
            document.addEventListener("fullscreenchange", onFullscreenChange);
            this.disposables.track(() => document.removeEventListener("fullscreenchange", onFullscreenChange));
        }

        this.disposables.trackListener(
            VoiceUserPreferences.instance,
            VoiceUserPreferencesEvent.Changed,
            this.onUserPreferencesChanged,
        );
        // Someone a moderator muted is not played, whatever their own app does.
        this.disposables.track(onServerVoiceMutesChanged(props.client, this.onUserPreferencesChanged));
        this.disposables.trackListener(props.call, CallEvent.Participants, this.onCallParticipantsChanged);
        this.disposables.track(() => this.closeParticipantMenu());

        this.disposables.trackListener(props.call, CallEvent.SoundboardUsers, () => {
            this.snapshot.merge({ participants: this.participantTiles() });
        });
        // Asking to join, or leaving, changes whether the lobby is shown as joining.
        this.disposables.trackListener(props.call, CallEvent.JoinRequested, () => this.setBridge(this.bridge));
        this.disposables.trackListener(props.call, CallEvent.OutgoingRing, () => this.setBridge(this.bridge));
        this.disposables.track(() => this.ringtone.setRinging(false));

        void this.refreshDevices();
    }

    /**
     * A game others play on needs every frame: the share goes to 60 frames a second, as far as the deployment allows,
     * while others can play, and back to the sharer's own choice after.
     */
    private readonly onRemotePlayChanged = (): void => {
        // The call controls show whether the computer is shared or only its screen.
        this.snapshot.merge({
            shareComputer: this.remotePlay?.getSnapshot().shareComputer,
            letOthersPlay: this.remotePlay?.getSnapshot().letOthersPlay,
        });
        const hosting = this.remotePlay?.getSnapshot().host?.kind === "on";
        if (hosting === this.remotePlayHosting) return;
        this.remotePlayHosting = hosting;
        // Decided in the quality queue, after any change before it has landed: hosting may start and stop again
        // while the engine applies a frame rate.
        this.qualityUpdate = this.qualityUpdate.then(async () => {
            if (this.isDisposed) return;
            const { frameRate } = this.snapshot.current.screenShareQuality;
            if (this.remotePlayHosting && this.frameRateBeforeRemotePlay === null) {
                this.frameRateBeforeRemotePlay = frameRate;
                if (frameRate < REMOTE_PLAY_FRAME_RATE)
                    await this.applyScreenShareQuality({ frameRate: REMOTE_PLAY_FRAME_RATE });
            } else if (!this.remotePlayHosting && this.frameRateBeforeRemotePlay !== null) {
                const previous = this.frameRateBeforeRemotePlay;
                // A quality chosen meanwhile outside this stage, such as in the source picker of a restarted share,
                // is the sharer's, even at the raised rate: it stays.
                if (DesktopVoicePipeline.instance.screenShareQualityRevision !== this.savedQualityRevision) {
                    this.frameRateBeforeRemotePlay = null;
                    return;
                }
                // Also after the share stopped: the raised rate is otherwise kept as the next share's preference.
                // The rate to go back to is kept until then, so a stage closed meanwhile still saves it.
                if (previous !== frameRate) {
                    const applied = await this.applyScreenShareQuality({ frameRate: previous });
                    // The engine may refuse it while the share stops: it is still the next share's rate.
                    const pipeline = DesktopVoicePipeline.instance;
                    if (
                        !applied &&
                        !this.isDisposed &&
                        pipeline.screenShareQualityRevision === this.savedQualityRevision
                    ) {
                        this.saveScreenShareQuality({ frameRate: previous });
                    }
                }
                this.frameRateBeforeRemotePlay = null;
            }
        });
    };

    /**
     * The shared player takes the spotlight when something starts playing, the way a new screen share does, and
     * gives it back when the activity ends.
     */
    private readonly onWatchTogetherChanged = (): void => {
        const active = !!this.watchTogether?.getSnapshot().active;
        const current = this.snapshot.current;
        if (active === !!current.watchTogetherActive) return;
        if (active) {
            this.snapshot.merge({
                watchTogetherActive: true,
                layoutMode: "spotlight",
                spotlightTileId: WATCH_TOGETHER_TILE_ID,
            });
            return;
        }
        const wasFocused = current.spotlightTileId === WATCH_TOGETHER_TILE_ID;
        const fallback = watchedShares(this.props.call, this.bridge.state.screenShares)[0]?.id ?? null;
        this.snapshot.merge({
            watchTogetherActive: false,
            ...(wasFocused ? { spotlightTileId: fallback, layoutMode: fallback ? "spotlight" : "grid" } : {}),
        });
    };

    /** Starts audio after React commits, so discarded renders cannot leave a second ringback playing. */
    public startRingtone = (): (() => void) => {
        if (this.isDisposed) return () => {};
        this.ringtoneStarted = true;
        this.updateRingtone();
        return () => {
            this.ringtoneStarted = false;
            this.ringtone.setRinging(false);
        };
    };

    /**
     * The ringback plays while the stage shows the call ringing someone: from the click that starts it, as the call
     * area says "Calling…", not from when Element Call reports the ringing a second or more later.
     */
    private updateRingtone = (): void => {
        if (!this.ringtoneStarted) return;
        const presented = this.present();
        this.ringtone.setRinging(
            !this.props.call.locallyLeaving &&
                (presented.phase === "in_call" || presented.phase === "joining") &&
                presented.ringing === "ringing",
        );
    };

    /** Refresh engine-owned state without replacing local layout and open-menu preferences. */
    public setBridge = (bridge: AetherCallPresentationBridge): void => {
        if (this.isDisposed) return;
        const previousWatchedCount = watchedShares(this.props.call, this.bridge.state.screenShares).length;
        this.bridge = bridge;
        const { state } = bridge;
        this.syncProfiles();
        this.syncVolumeMaps(state.participants, state.screenShares);
        this.applyUserPreferences();
        // Reported before anything reads what is watched: a stream someone asked for is watched from now on.
        this.reportingStreams = true;
        try {
            this.props.call.streamWatching.setStreams(this, state.screenShares);
        } finally {
            this.reportingStreams = false;
        }

        const { layoutMode, spotlightTileId } = this.followShares(previousWatchedCount === 0);

        if (state.ringing !== null || state.participants.some((participant) => !participant.local)) {
            this.ringPending = false;
        }
        this.reportWaitingForMedia(state);
        const presented = this.present();
        this.updateRingtone();
        this.snapshot.merge({
            phase: presented.phase,
            roomName: state.roomName,
            participantCount: state.participantCount,
            connected: state.connected,
            reconnecting: state.reconnecting,
            encrypted: state.encrypted,
            keyRotationSuppressed: state.keyRotationSuppressed,
            localAudioEnabled: state.localAudioEnabled,
            localVideoEnabled: state.localVideoEnabled,
            sharingScreen: state.sharingScreen,
            canShareScreen: state.canShareScreen,
            layoutMode,
            spotlightTileId,
            participants: presented.participants.map((p) =>
                mapParticipantTile(this.props.client, p, state.screenShares, this.props.call.soundboardUserIds),
            ),
            screenShares: this.screenShareTiles(),
            lobbyPreviewVideo: state.lobbyPreviewVideo,
            screenShareQuality: state.screenShareQuality,
            screenSharePolicyLimits: state.screenSharePolicyLimits,
            fatalError: state.fatalError,
            screenShareError: state.screenShareError,
            needsDevicePermissions: state.needsDevicePermissions,
            permissionError: state.permissionError,
            supportsReactions: state.supportsReactions,
            localHandRaised: state.participants.some(
                (participant) => participant.local && participant.handRaisedAt !== null,
            ),
            ringing: presented.ringing,
            callees: conversationCallees(
                this.props.client,
                this.props.call,
                presented.phase,
                presented.ringing,
                presented.participants,
            ),
        });
        this.syncGameSound();
    };

    /**
     * Tells the call who has a membership but no media connection, and who has one, while ours is up: someone whose
     * every tile waits for media has none. It decides from that who is really in a conversation call. While our own
     * media is down nothing can be told, and the call is told so.
     */
    private reportWaitingForMedia(state: AetherCallPresentationBridge["state"]): void {
        if (!state.connected || state.reconnecting || state.phase !== "in_call") {
            this.props.call.reportWaitingForMedia(null);
            return;
        }
        const waiting = new Map<string, boolean>();
        for (const participant of state.participants) {
            if (participant.local) continue;
            waiting.set(participant.userId, (waiting.get(participant.userId) ?? true) && participant.waitingForMedia);
        }
        const users = (isWaiting: boolean): Set<string> =>
            new Set([...waiting].filter(([, w]) => w === isWaiting).map(([userId]) => userId));
        this.props.call.reportWaitingForMedia(users(true), users(false));
    }

    /** What the stage shows for the current engine state, see {@link presentedState}. */
    private present(): ReturnType<typeof presentedState> {
        const local = this.bridge.state.participants.find((participant) => participant.local);
        if (local) this.localTileId = local.id;
        const presented = presentedState(
            this.props.client,
            this.props.call,
            this.bridge.state,
            this.ringPending,
            this.localTileId,
        );
        // People whose membership never brought media are not shown as in the call: they are called instead. Nor is
        // a device of someone who is in the call from another one, such as an app of theirs that closed without
        // leaving, once they are here.
        const absent = this.props.call.absentUsers;
        const connected = new Set(
            presented.participants.filter((p) => p.local || !p.waitingForMedia).map((p) => p.userId),
        );
        const shown = presented.participants.filter(
            (p) => p.local || (!absent.has(p.userId) && !(p.waitingForMedia && connected.has(p.userId))),
        );
        return shown.length === presented.participants.length ? presented : { ...presented, participants: shown };
    }

    /** The participant tiles for the current engine state, see {@link presentedState}. */
    private participantTiles(): DesktopCallStageParticipantTile[] {
        const { screenShares } = this.bridge.state;
        return this.present().participants.map((p) =>
            mapParticipantTile(this.props.client, p, screenShares, this.props.call.soundboardUserIds),
        );
    }

    private readonly refreshProfiles = (): void => {
        if (this.isDisposed) return;
        this.syncProfiles();
        this.snapshot.merge({ participants: this.participantTiles() });
    };

    private syncProfiles(): void {
        const store = RichProfileStore.forClient(this.props.client);
        const users = new Set(
            this.bridge.state.participants
                .filter(
                    (p) =>
                        SettingsStore.getValue("showProfileAppearance") && !this.props.client.isUserIgnored(p.userId),
                )
                .map((p) => p.userId),
        );
        for (const [userId, unsubscribe] of this.profileSubscriptions) {
            if (!users.has(userId)) {
                unsubscribe();
                this.profileSubscriptions.delete(userId);
            }
        }
        for (const userId of users) {
            if (this.profileSubscriptions.has(userId)) continue;
            this.profileSubscriptions.set(userId, store.subscribe(userId, this.refreshProfiles));
            void store.request(userId);
        }
    }

    /** Tells remote play how loud each sharer's sound is set to here, for a game whose sound comes straight. */
    private syncGameSound(): void {
        const levels = new Map<string, SoundLevel>();
        for (const share of this.snapshot.current.screenShares) {
            if (!share.sharerIdentity || !share.hasStreamAudioVolumeControl) continue;
            levels.set(share.sharerIdentity, {
                volume: share.streamAudioVolumePercent / 100,
                muted: share.streamAudioMuted,
            });
        }
        this.remotePlay?.setShareSound(levels);
    }

    /** The stage's tiles for the call's screen shares, each saying whether the user watches it. */
    private screenShareTiles(): DesktopCallStageScreenShareTile[] {
        return this.bridge.state.screenShares.map((share) =>
            mapScreenShareTile(this.props.client, share, this.props.call.streamWatching, this.sharesWithSound),
        );
    }

    /**
     * What the stage focuses as the streams change. The first stream the user sees takes the focus, the way the shared
     * player does; a focused stream that ended, or that the user stopped watching, gives it to the next one they see,
     * or back to the grid.
     *
     * @param focusFirst - Whether the user saw no stream before, so that one they now see takes the focus.
     */
    private followShares(focusFirst: boolean): Pick<DesktopCallStageViewSnapshot, "layoutMode" | "spotlightTileId"> {
        const { state } = this.bridge;
        const watched = watchedShares(this.props.call, state.screenShares);
        let { layoutMode, spotlightTileId } = this.snapshot.current;
        if (focusFirst && watched.length > 0) return { layoutMode: "spotlight", spotlightTileId: watched[0].id };
        if (
            spotlightTileId !== null &&
            !(spotlightTileId === WATCH_TOGETHER_TILE_ID && this.snapshot.current.watchTogetherActive) &&
            !watched.some((s) => s.id === spotlightTileId) &&
            !state.participants.some((p) => p.id === spotlightTileId)
        ) {
            spotlightTileId = watched[0]?.id ?? null;
            if (spotlightTileId === null) layoutMode = "grid";
        }
        return { layoutMode, spotlightTileId };
    }

    /** The user started or stopped watching a stream, here or in another view of the call. */
    private readonly onStreamWatchingChanged = (): void => {
        if (this.isDisposed || this.reportingStreams) return;
        this.snapshot.merge({ ...this.followShares(false), screenShares: this.screenShareTiles() });
        this.syncGameSound();
    };

    /** Brings a watched stream into view, as when the user chose to watch it or came back to the call for it. */
    private readonly onStreamFocus = (...args: unknown[]): void => {
        // trackListener types its listeners loosely; StreamWatchingEvent.Focus passes the stream's key.
        const [key] = args as [string];
        if (this.isDisposed) return;
        const share = this.bridge.state.screenShares.find((s) => streamKey(s) === key);
        if (share) this.snapshot.merge({ layoutMode: "spotlight", spotlightTileId: share.id });
    };

    /** Someone in the call starting or stopping a stream shows in the lobby, before the user joins. */
    private readonly onRoomState = (...args: unknown[]): void => {
        // trackListener types its listeners loosely; RoomStateEvent.Events passes the event first.
        const [event] = args as [MatrixEvent];
        if (this.isDisposed || event.getType() !== VOICE_STATE_EVENT_TYPE) return;
        if (event.getRoomId() !== this.props.call.roomId) return;
        this.snapshot.merge({ liveStreamers: liveStreamersOf(this.props.client, this.props.call) });
    };

    private syncVolumeMaps(
        participants: readonly AetherParticipantMediaItem[],
        screenShares: readonly AetherScreenShareMediaItem[],
    ): void {
        this.participantVolumes.clear();
        for (const p of participants) {
            if (p.microphoneVolume)
                this.participantVolumes.set(p.userId, [
                    ...(this.participantVolumes.get(p.userId) ?? []),
                    p.microphoneVolume,
                ]);
        }
        this.screenShareVolumes.clear();
        for (const s of screenShares) {
            if (s.streamAudioVolume) this.screenShareVolumes.set(s.id, s.streamAudioVolume);
        }
    }

    private readonly onDeafenChanged = (): void => {
        if (!this.isDisposed) {
            this.snapshot.merge({ localDeafened: SettingsStore.getValue("desktopDeafened") });
        }
    };

    private readonly onDockChanged = (): void => {
        if (this.isDisposed) return;
        const { id, roomId } = this.props.call.widget;
        const docked = ActiveWidgetStore.instance.isDocked(id, roomId);
        const persistent = ActiveWidgetStore.instance.getWidgetPersistence(id, roomId);
        this.snapshot.merge({ miniMode: !docked && persistent });
    };

    public readonly refreshDevices = async (): Promise<void> => {
        if (this.isDisposed) return;
        const generation = ++this.deviceEnumerationGeneration;
        try {
            const devices = await MediaDeviceHandler.getDevices();
            if (this.isDisposed || generation !== this.deviceEnumerationGeneration || !devices) return;
            const currentAudioIn = MediaDeviceHandler.getAudioInput();
            const currentAudioOut = MediaDeviceHandler.getAudioOutput();
            const currentVideoIn = MediaDeviceHandler.getVideoInput();
            const mapList = (
                list: MediaDeviceInfo[],
                selectedId: string,
                fallbackLabel: (index: number) => string,
            ): DesktopCallStageDeviceOption[] =>
                list.map((d, idx) => ({
                    id: d.deviceId,
                    label: d.label || fallbackLabel(idx + 1),
                    selected: d.deviceId === selectedId || (!selectedId && idx === 0),
                }));
            this.snapshot.merge({
                audioInputDevices: mapList(devices[MediaDeviceKindEnum.AudioInput] ?? [], currentAudioIn, (index) =>
                    _t("desktop|call_stage|fallback_microphone", { index }),
                ),
                audioOutputDevices: mapList(devices[MediaDeviceKindEnum.AudioOutput] ?? [], currentAudioOut, (index) =>
                    _t("desktop|call_stage|fallback_speaker", { index }),
                ),
                videoInputDevices: mapList(devices[MediaDeviceKindEnum.VideoInput] ?? [], currentVideoIn, (index) =>
                    _t("desktop|call_stage|fallback_camera", { index }),
                ),
            });
        } catch {
            // Ignore device enumeration errors in restricted environments
        }
    };

    public returnToLobby = (): void => this.bridge.actions.returnToLobby();

    public joinCall = (): void => {
        this.bridge.actions.joinCall();
    };

    public leaveCall = async (): Promise<void> => {
        if (this.isDisposed || this.props.call.locallyLeaving) return;
        this.ringtone.setRinging(false);
        try {
            // Use the same model-owned disconnect as the dock, which also shows the leave at once. The engine's
            // stage action can return to its lobby without notifying the host after its subscriptions have been
            // disposed.
            await this.props.call.disconnect();
        } catch (error) {
            this.props.call.setLocalLeavePending(false);
            this.reportActionError(error);
        }
    };

    public requestDevicePermissions = (): void => this.bridge.actions.requestDevicePermissions();

    public toggleRaisedHand = (): void => {
        void Promise.resolve(this.bridge.actions.toggleRaisedHand()).catch(this.reportActionError);
    };

    public sendReaction = (emoji: string): void => {
        void Promise.resolve(this.bridge.actions.sendReaction({ emoji, name: emoji })).catch(this.reportActionError);
    };

    private reportActionError = (error: unknown): void => {
        if (!this.isDisposed)
            this.snapshot.merge({ deviceError: error instanceof Error ? error.message : String(error) });
    };

    public reconnect = (): void => {
        this.bridge.actions.reconnect();
    };

    public toggleLocalAudio = (): void => {
        const { localDeafened, localAudioEnabled } = this.snapshot.current;
        if (localDeafened && !localAudioEnabled) {
            // A call stays connected while its media reconnects.
            if (this.props.call.connected) {
                // Unmuting also undeafens. The voice controls own that: they turn the call's sound back on, which
                // clearing the setting alone would not, and tell the others.
                defaultDispatcher.dispatch({ action: Action.ToggleDesktopMicrophone });
                return;
            }
            // Before the call connects there is no sound to turn back on: it starts as the setting says.
            void SettingsStore.setValue("desktopDeafened", null, SettingLevel.DEVICE, false);
        }
        this.bridge.actions.toggleLocalAudio();
    };

    public toggleDeafened = (): void => {
        // The voice controls own deafening: they also mute the microphone and play its sound.
        defaultDispatcher.dispatch({ action: Action.ToggleDesktopDeafen });
    };

    public toggleLocalVideo = (): void => {
        this.bridge.actions.toggleLocalVideo();
    };

    public toggleScreenShare = (): void => {
        if (this.snapshot.current.sharingScreen) {
            void Promise.resolve(this.bridge.actions.stopScreenShare()).catch(this.reportActionError);
        } else {
            const quality = this.snapshot.current.screenShareQuality;
            this.saveScreenShareQuality(quality);
            void Promise.resolve(this.bridge.actions.startScreenShare(quality)).catch(this.reportActionError);
        }
    };

    public startScreenShareWithQuality = (quality: Partial<DesktopCallStageQualityState>): void => {
        const resolved = resolveScreenShareQuality(
            { ...this.snapshot.current.screenShareQuality, ...quality },
            this.snapshot.current.screenSharePolicyLimits,
        );
        const merged = {
            ...resolved,
            includeSystemAudio: this.snapshot.current.canShareSystemAudio && resolved.includeSystemAudio,
        };
        this.saveScreenShareQuality(merged);
        void Promise.resolve(this.bridge.actions.startScreenShare(merged)).catch(this.reportActionError);
    };

    /** Chooses whether screen shares let others play: a share that is on starts or stops taking players at once. */
    public setLetOthersPlay = (on: boolean): void => {
        this.remotePlay?.setLetOthersPlay(on);
    };

    public updateScreenShareQuality = (quality: Partial<DesktopCallStageQualityState>): Promise<void> => {
        // Each partial choice builds on the previous engine-confirmed quality, including rapid successive clicks.
        this.qualityUpdate = this.qualityUpdate.then(async () => {
            // A frame rate chosen while others play is the sharer's own choice: it stays after hosting stops.
            if (quality.frameRate !== undefined && this.frameRateBeforeRemotePlay !== null) {
                this.frameRateBeforeRemotePlay = quality.frameRate;
            }
            await this.applyScreenShareQuality(quality);
        });
        return this.qualityUpdate;
    };

    /** Saves the screen share quality preference, noting that this stage saved it last. */
    private saveScreenShareQuality(quality: Partial<DesktopCallStageQualityState>): void {
        DesktopVoicePipeline.instance.setScreenShareQuality(quality);
        this.savedQualityRevision = DesktopVoicePipeline.instance.screenShareQualityRevision;
    }

    /**
     * Applies a quality change now. Only from the quality queue, {@link qualityUpdate}.
     * @returns whether the engine took the change.
     */
    private async applyScreenShareQuality(quality: Partial<DesktopCallStageQualityState>): Promise<boolean> {
        if (this.isDisposed) return false;
        // A preference saved elsewhere since this stage last saved, such as in the source picker, is the newest
        // choice: the change builds on it, even while the engine still reports an older quality.
        const pipeline = DesktopVoicePipeline.instance;
        const base =
            pipeline.screenShareQualityRevision === this.savedQualityRevision
                ? this.snapshot.current.screenShareQuality
                : pipeline.getScreenShareQuality();
        const resolved = resolveScreenShareQuality(
            { ...base, ...quality },
            this.snapshot.current.screenSharePolicyLimits,
        );
        const merged = {
            ...resolved,
            includeSystemAudio: this.snapshot.current.canShareSystemAudio && resolved.includeSystemAudio,
        };
        const revision = DesktopVoicePipeline.instance.screenShareQualityRevision;
        try {
            const confirmed = await this.bridge.actions.updateScreenShareQuality(merged);
            if (this.isDisposed) return true;
            const applied = confirmed ?? merged;
            // A quality saved meanwhile, such as in the source picker, is newer than this one: it is not saved over,
            // and the next change here builds on it rather than on this answer.
            if (DesktopVoicePipeline.instance.screenShareQualityRevision === revision) {
                this.saveScreenShareQuality(applied);
                this.snapshot.merge({ screenShareQuality: applied });
            } else {
                const latest = resolveScreenShareQuality(
                    DesktopVoicePipeline.instance.getScreenShareQuality(),
                    this.snapshot.current.screenSharePolicyLimits,
                );
                this.snapshot.merge({
                    screenShareQuality: {
                        ...latest,
                        includeSystemAudio: this.snapshot.current.canShareSystemAudio && latest.includeSystemAudio,
                    },
                });
            }
            return true;
        } catch (error) {
            if (!(error instanceof Error && error.name === "ScreenShareCancelledError")) this.reportActionError(error);
            return false;
        }
    }

    public dismissScreenShareError = (): void => {
        this.bridge.actions.dismissScreenShareError();
    };

    public selectAudioInput = async (deviceId: string): Promise<void> => {
        await this.changeDevice(() => MediaDeviceHandler.instance.setAudioInput(deviceId));
    };

    public selectAudioOutput = async (deviceId: string): Promise<void> => {
        await this.changeDevice(() => MediaDeviceHandler.instance.setAudioOutput(deviceId));
    };

    public selectVideoInput = async (deviceId: string): Promise<void> => {
        await this.changeDevice(() => MediaDeviceHandler.instance.setVideoInput(deviceId));
    };

    private async changeDevice(change: () => void | Promise<void>): Promise<void> {
        const generation = ++this.deviceChangeGeneration;
        try {
            await change();
            if (this.isDisposed || generation !== this.deviceChangeGeneration) return;
            this.snapshot.merge({ deviceError: null });
            await this.refreshDevices();
        } catch (error) {
            if (this.isDisposed || generation !== this.deviceChangeGeneration) return;
            this.snapshot.merge({ deviceError: error instanceof Error ? error.message : String(error) });
        }
    }

    public dismissDeviceError = (): void => {
        this.snapshot.merge({ deviceError: null });
    };

    public setActiveMenu = (menu: DesktopCallStageViewSnapshot["activeMenu"]): void => {
        if (menu !== null) void this.refreshDevices();
        this.closeParticipantMenu();
        this.snapshot.merge({ activeMenu: menu, openTileMenuId: null, participantMenu: null });
    };

    /** Opens a tile's menu: a person's full menu, or the volume of a screen share's audio. */
    public setOpenTileMenuId = (tileId: string | null): void => {
        this.closeParticipantMenu();
        const participant = this.snapshot.current.participants.find((p) => p.id === tileId);
        if (participant) {
            this.participantMenu = new VoiceUserMenuViewModel({
                client: this.props.client,
                userId: participant.userId,
                room: this.props.client.getRoom(this.props.call.roomId) ?? undefined,
            });
        }
        this.snapshot.merge({ openTileMenuId: tileId, activeMenu: null, participantMenu: this.participantMenu });
    };

    public setSpotlightTileId = (tileId: string | null): void => {
        this.snapshot.merge({
            spotlightTileId: tileId,
            layoutMode: tileId !== null ? "spotlight" : "grid",
        });
    };

    public setParticipantsOpen = (participantsOpen: boolean): void => {
        this.snapshot.merge({ participantsOpen });
    };

    public setLayoutMode = (mode: DesktopCallStageLayoutMode): void => {
        const nextSpotlight =
            mode === "spotlight"
                ? (this.snapshot.current.spotlightTileId ??
                  this.snapshot.current.screenShares.find((share) => share.watching !== false)?.id ??
                  this.snapshot.current.participants[0]?.id ??
                  null)
                : null;
        this.snapshot.merge({ layoutMode: mode, spotlightTileId: nextSpotlight });
    };

    /**
     * Plays each remote person as this user chose on this device, and nobody a moderator muted in the server. The
     * engine rebuilds its controllers on every change, so this only touches one whose volume differs, and settles
     * once they match.
     */
    private applyUserPreferences(): void {
        const { client, call } = this.props;
        for (const [userId, controllers] of this.participantVolumes) {
            const volume = getServerVoiceMute(client, call.roomId, userId).muted
                ? 0
                : VoiceUserPreferences.instance.effectiveVolume(userId);
            for (const controller of controllers) {
                if (Math.abs(controller.volume - volume) > 0.001) controller.setVolume(volume);
            }
        }
    }

    private readonly onUserPreferencesChanged = (): void => {
        if (this.isDisposed) return;
        this.applyUserPreferences();
        this.snapshot.merge({ participants: this.participantTiles() });
    };

    private readonly onCallParticipantsChanged = (): void => {
        if (this.isDisposed) return;
        this.snapshot.merge({
            lobbyParticipants: lobbyParticipants(this.props.client, this.props.call.participants.keys()),
            liveStreamers: liveStreamersOf(this.props.client, this.props.call),
        });
        // While joining, the people the call already lists stand in for the tiles Element Call has not reported.
        if (this.snapshot.current.phase === "joining") this.setBridge(this.bridge);
    };

    private participantMenu: VoiceUserMenuViewModel | null = null;

    private closeParticipantMenu(): void {
        this.participantMenu?.dispose();
        this.participantMenu = null;
    }

    public setScreenShareAudioVolume = (tileId: string, volumePercent: number): void => {
        const ctrl = this.screenShareVolumes.get(tileId);
        if (!ctrl) return;
        const clamped = clampVolumePercent(volumePercent);
        this.props.call.streamWatching.setVolume(ctrl, clamped / 100);
        this.snapshot.merge({
            screenShares: this.snapshot.current.screenShares.map((s) =>
                s.id === tileId ? { ...s, streamAudioVolumePercent: clamped, streamAudioMuted: clamped === 0 } : s,
            ),
        });
        this.syncGameSound();
    };

    public toggleScreenShareAudioMuted = (tileId: string): void => {
        const ctrl = this.screenShareVolumes.get(tileId);
        if (!ctrl) return;
        this.props.call.streamWatching.toggleMuted(ctrl);
        this.snapshot.merge({
            screenShares: this.snapshot.current.screenShares.map((s) =>
                s.id === tileId ? { ...s, streamAudioMuted: !s.streamAudioMuted } : s,
            ),
        });
        this.syncGameSound();
    };

    /** Watches a stream someone shares, and brings it into view. */
    public watchStream = (tileId: string): void => {
        const share = this.bridge.state.screenShares.find((s) => s.id === tileId);
        if (share) this.props.call.streamWatching.watch(streamKey(share));
    };

    /**
     * Stops watching a stream while staying in the call: the stage goes back to the call as it was, and the stream is
     * offered again.
     */
    public stopWatchingStream = (tileId: string): void => {
        const share = this.bridge.state.screenShares.find((s) => s.id === tileId);
        if (!share) return;
        // Fullscreen showed this stream; the call itself is not what the user asked to see in its place.
        if (this.snapshot.current.isFullscreen && this.snapshot.current.spotlightTileId === tileId) {
            void document.exitFullscreen?.().catch(() => {});
        }
        this.props.call.streamWatching.stopWatching(streamKey(share));
    };

    /** Joins the call from its lobby to watch someone's stream, which is shown as soon as the call has it. */
    public watchStreamOf = (userId: string): void => {
        this.props.call.streamWatching.requestWatch(userId);
        this.joinCall();
    };

    public openInviteDialog = (): void => {
        showRoomInviteDialog(this.props.call.roomId);
    };

    public ringAgain = (): void => {
        this.props.call.ringAgain();
    };

    public showRoomChat = (): void => {
        defaultDispatcher.dispatch({
            action: Action.ViewRoom,
            room_id: this.props.call.roomId,
            view_call: false,
            metricsTrigger: undefined,
        });
    };

    public toggleFullscreen = async (stageElement?: HTMLElement | null): Promise<void> => {
        if (typeof document === "undefined") return;
        const ownerDocument = stageElement?.ownerDocument ?? document;
        if (ownerDocument.fullscreenElement) {
            await ownerDocument.exitFullscreen().catch(() => {});
        } else if (stageElement?.requestFullscreen) {
            await stageElement
                .requestFullscreen()
                .catch((error) => logger.warn("Could not show the call fullscreen", error));
        }
    };

    public renderAudioElement = (): ReactNode => {
        return this.bridge.state.renderAudioElement();
    };
}
