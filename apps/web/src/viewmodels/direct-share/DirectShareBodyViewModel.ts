import {
    BaseViewModel,
    type DirectShareBodyState,
    type DirectShareBodyViewModel as DirectShareBodyViewModelInterface,
    type DirectShareBodyViewSnapshot,
    type DirectSharePerson,
    type DirectShareVideoInfo,
} from "@element-hq/web-shared-components";
import { type MatrixClient, type MatrixEvent, type User, UserEvent } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { type DirectShareInfo, parseDirectShare } from "../../direct-share/content";
import { isPlayable } from "../../direct-share/playable";
import { type DirectShareView, DirectShareEvent, DirectShareManager } from "../../direct-share/DirectShareManager";
import { directSharePerson, msUntilPresenceFades } from "../../direct-share/people";
import { type TransferStatus } from "../../direct-share/Transfer";
import { ActivityTrackerEvent } from "../../presence/ActivityTracker";
import { AetherPresenceService } from "../../presence/AetherPresenceService";
import { AetherPresenceStoreEvent } from "../../presence/AetherPresenceStore";
import { RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { askDirectShareConsent, explainDirectShare } from "../../components/views/direct-share/DirectShareDialog";

const logger = rootLogger.getChild("DirectShare");

/**
 * How long after pressing play a video may start by itself. The people who have it may be reached much later, when a
 * sudden sound would only startle.
 */
const PLAY_WITHIN_MS = 30_000;

export interface DirectShareBodyViewModelProps {
    client: MatrixClient;
    mxEvent: MatrixEvent;
    /** The manager to use; the app's own by default. */
    manager?: DirectShareManager;
    /** Whether this app can share directly; only the desktop app can. */
    supported?: boolean;
}

/**
 * The card's state for a transfer's status.
 * @param status - The transfer's status.
 * @param person - Someone by their user ID.
 */
export function cardState(status: TransferStatus, person: (userId: string) => DirectSharePerson): DirectShareBodyState {
    switch (status.state) {
        case "sharing":
            return {
                kind: "sharing",
                to: status.to.map(({ userId, progress }) => ({ person: person(userId), progress })),
                rate: status.rate,
            };
        case "idle":
            return { kind: "ready" };
        case "downloading":
            return {
                kind: "downloading",
                done: status.done,
                rate: status.rate,
                eta: status.eta,
                from: status.from.map(({ userId, bytes }) => ({ id: userId, bytes })),
            };
        case "complete":
            return { kind: "complete", uploading: status.peers };
        case "failed":
            if (status.reason === "no_space") {
                return { kind: "no_space", needed: status.needed ?? 0, free: status.free ?? null };
            }
            return { kind: status.reason };
        case "paused":
            return { kind: "paused", done: status.done };
        case "connecting":
            return { kind: "connecting", to: status.to.map((userId) => person(userId).name) };
        default:
            return { kind: status.state };
    }
}

/** What the user has done about a video, and what the app found out about it. */
interface Watching {
    /** Whether it turned out not to play here, which the card then no longer tries. */
    unplayable?: boolean;
    /** Whether it starts by itself as soon as it can, as the user just asked to play it. */
    autoplay?: boolean;
    /** Its size, in pixels, for a video whose message does not say. */
    size?: { width: number; height: number };
}

/**
 * The video a share is shown as: a hint of it while its file is elsewhere, and the video itself as it comes.
 * @returns The video, or undefined for anything that is shown as a card.
 */
function videoOf(info: DirectShareInfo, watching: Watching, view?: DirectShareView): DirectShareVideoInfo | undefined {
    const { preview } = info;
    if (watching.unplayable) return undefined;
    const src = view?.mediaUrl;
    const playing = { src, autoplay: !!src && !!watching.autoplay };
    if (!preview) return src && watching.size ? { ...watching.size, ...playing } : undefined;
    const here = view?.status.state === "complete" || view?.status.state === "sharing";
    // An app that cannot play it at least opens it from its card.
    if (here && !src) return undefined;
    const { image, width, height, duration } = preview;
    return { width, height, duration, poster: `data:image/webp;base64,${image}`, ...playing };
}

/**
 * Finds out the size of a video from its file.
 * @param signal - Gives up, and lets go of the file.
 */
function measure(src: string, signal: AbortSignal): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
        const video = document.createElement("video");
        const done = (): void => {
            const { videoWidth: width, videoHeight: height } = video;
            video.onloadedmetadata = video.onerror = null;
            signal.removeEventListener("abort", done);
            video.removeAttribute("src");
            video.load();
            // A file with only sound in it has no size.
            if (width && height) resolve({ width, height });
            else reject(new Error("There is no video to show"));
        };
        video.onloadedmetadata = video.onerror = done;
        signal.addEventListener("abort", done);
        video.preload = "metadata";
        video.src = src;
    });
}

/** The card of a message that shares files directly: see {@link DirectShareManager}. */
export class DirectShareBodyViewModel
    extends BaseViewModel<DirectShareBodyViewSnapshot, DirectShareBodyViewModelProps>
    implements DirectShareBodyViewModelInterface
{
    private readonly info: DirectShareInfo | null;
    private readonly manager: DirectShareManager;
    private readonly supported: boolean;
    private fading: ReturnType<typeof setTimeout> | undefined;
    private readonly watching: Watching = {};
    /** The video whose size is being found out. */
    private measuring: { src: string; stop: AbortController } | undefined;
    private autoplayTimer: ReturnType<typeof setTimeout> | undefined;

    public constructor(props: DirectShareBodyViewModelProps) {
        const info = parseDirectShare(props.mxEvent.getContent());
        const manager = props.manager ?? DirectShareManager.instance;
        const supported = props.supported ?? DirectShareManager.isSupported;
        super(props, DirectShareBodyViewModel.snapshotOf(props, info, manager, supported, {}));
        this.info = info;
        this.manager = manager;
        this.supported = supported;
        if (!info) return;
        manager.on(DirectShareEvent.Update, this.onUpdate);
        this.disposables.track(() => manager.off(DirectShareEvent.Update, this.onUpdate));
        this.disposables.track(() => clearTimeout(this.autoplayTimer));
        this.disposables.track(() => this.measuring?.stop.abort());
        // The transfers of the last run may still be coming back.
        void manager.ready.then(() => this.refresh());
        if (!supported) return;
        this.followPeople();
        const [roomId, eventId] = [props.mxEvent.getRoomId(), props.mxEvent.getId()];
        // A message still being sent has an ID of this app's own making, and nobody has its files yet.
        if (roomId && eventId?.startsWith("$")) void manager.lookUpPeople(info, roomId, eventId);
    }

    /** Keeps up with whether the people who have the files are around, and with the colours of their names. */
    private followPeople(): void {
        const onPerson = (userId: string | undefined): void => {
            if (this.snapshot.current.people.some((person) => person.id === userId)) this.refresh();
        };
        const onPresence = (_: unknown, user?: User): void => onPerson(user?.userId);
        const { store, activity } = AetherPresenceService.instance;
        const { client } = this.props;
        if (store) this.disposables.trackListener(store, AetherPresenceStoreEvent.Update, onPerson as never);
        if (activity) this.disposables.trackListener(activity, ActivityTrackerEvent.Update, onPerson as never);
        // Sent with every status that comes in, also the first one of someone who is offline, unlike UserEvent.Presence.
        this.disposables.trackListener(client, UserEvent.LastPresenceTs, onPresence as never);
        this.disposables.trackListener(RoleStore.instance, RoleStoreEvent.Changed, () => this.refresh());
        this.disposables.track(() => clearTimeout(this.fading));
        this.refreshOnFade();
    }

    /** Comes back when what was seen of the people says less about whether they are around. */
    private refreshOnFade(): void {
        clearTimeout(this.fading);
        const waits = this.snapshot.current.people.flatMap(
            ({ id }) => msUntilPresenceFades(this.props.client, id) ?? [],
        );
        if (waits.length > 0) this.fading = setTimeout(() => this.refresh(), Math.min(...waits) + 50);
    }

    private static snapshotOf(
        props: DirectShareBodyViewModelProps,
        info: DirectShareInfo | null,
        manager: DirectShareManager,
        supported: boolean,
        watching: Watching,
    ): DirectShareBodyViewSnapshot {
        const sender = props.mxEvent.getSender() ?? "";
        const roomId = props.mxEvent.getRoomId() ?? "";
        const person = (userId: string): DirectSharePerson => directSharePerson(props.client, roomId, userId);
        const sharer = person(sender);
        const sharerName = sharer.name;
        if (!info) {
            return {
                name: "",
                kind: "file",
                size: 0,
                fileCount: 0,
                mine: false,
                sharerName,
                people: [],
                state: { kind: "error" },
            };
        }
        const base = {
            name: info.name,
            kind: info.kind,
            mimetype: info.mimetype,
            size: info.size,
            fileCount: info.files,
            sharerName,
        };
        if (!supported) {
            return {
                ...base,
                mine: false,
                people: [sharer],
                video: videoOf(info, watching),
                state: { kind: "unsupported" },
            };
        }
        const view: DirectShareView = manager.viewOf(info, props.mxEvent.getId(), sender);
        return {
            ...base,
            mine: view.mine,
            people: view.people.map((userId) => (userId === sender ? sharer : person(userId))),
            video: videoOf(info, watching, view),
            playable: isPlayable(info) && !watching.unplayable && manager.canPlay(info),
            state: cardState(view.status, person),
        };
    }

    private readonly onUpdate = (shareId: string): void => {
        if (shareId === this.info?.id) this.refresh();
    };

    private refresh(): void {
        if (this.isDisposed) return;
        this.snapshot.set(
            DirectShareBodyViewModel.snapshotOf(this.props, this.info, this.manager, this.supported, this.watching),
        );
        if (this.watching.autoplay) void this.measureVideo();
        if (this.supported) this.refreshOnFade();
    }

    /** Where the video plays from now, as the snapshot may be a moment behind. */
    private get mediaUrl(): string | undefined {
        const { mxEvent } = this.props;
        return this.info ? this.manager.viewOf(this.info, mxEvent.getId(), mxEvent.getSender()).mediaUrl : undefined;
    }

    /** A video without a preview, from an older app, is shown as a card until it is played and its size is known. */
    private async measureVideo(): Promise<void> {
        const { info } = this;
        if (!info || info.preview || this.watching.size || this.watching.unplayable) return;
        const src = this.mediaUrl;
        if (src === this.measuring?.src) return;
        // Its download was cancelled, and maybe started again.
        this.measuring?.stop.abort();
        this.measuring = undefined;
        if (!src) return;
        const measuring = { src, stop: new AbortController() };
        this.measuring = measuring;
        try {
            const size = await measure(src, measuring.stop.signal);
            if (this.measuring === measuring) this.watching.size = size;
        } catch (error) {
            // A video that was taken away meanwhile says nothing about whether it plays.
            if (this.measuring !== measuring || this.mediaUrl !== src) return;
            logger.info("Could not play a video", error);
            this.watching.unplayable = true;
        } finally {
            if (this.measuring === measuring) this.measuring = undefined;
        }
        this.refresh();
    }

    public download = (): void => {
        void this.startDownload().catch((error) => logger.warn("Could not start the download", error));
    };

    /** @returns Whether the user agreed to it. */
    private async startDownload(): Promise<boolean> {
        const { sharerName } = this.snapshot.current;
        if (!(await askDirectShareConsent({ mode: "download", sharerName }))) return false;
        await this.manager.download(this.props.mxEvent);
        return true;
    }

    public play = (): void => {
        void (async (): Promise<void> => {
            if (this.snapshot.current.state.kind === "ready" && !(await this.startDownload())) return;
            if (this.isDisposed) return;
            this.watching.autoplay = true;
            clearTimeout(this.autoplayTimer);
            this.autoplayTimer = setTimeout(() => {
                this.watching.autoplay = false;
                this.refresh();
            }, PLAY_WITHIN_MS);
            this.refresh();
        })().catch((error) => logger.warn("Could not play a video", error));
    };

    public pause = (): void => {
        if (this.info) this.manager.pause(this.info.id);
    };

    public resume = (): void => {
        if (this.info) this.manager.resume(this.info.id);
    };

    public cancel = (): void => {
        if (this.info) this.manager.cancel(this.info.id);
    };

    public retry = (): void => {
        if (this.info) this.manager.retry(this.info.id);
    };

    public open = (): void => {
        if (this.info) void this.manager.open(this.info.id).catch((error) => logger.warn("Could not open", error));
    };

    public showInFolder = (): void => {
        if (this.info) {
            void this.manager.showInFolder(this.info.id).catch((error) => logger.warn("Could not show", error));
        }
    };

    public stopSharing = (): void => {
        if (this.info) this.manager.stopSharing(this.info.id);
    };

    public explain = (): void => {
        explainDirectShare();
    };

    public videoFailed = (): void => {
        // A download that was cancelled takes the video away while it is being read.
        if (!this.mediaUrl) return;
        this.watching.unplayable = true;
        this.refresh();
    };
}
