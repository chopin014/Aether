/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type DirectShareBodyState,
    type DirectShareBodyViewModel as DirectShareBodyViewModelInterface,
    type DirectShareBodyViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { type DirectShareInfo, parseDirectShare } from "../../direct-share/content";
import { type DirectShareView, DirectShareEvent, DirectShareManager } from "../../direct-share/DirectShareManager";
import { type TransferStatus } from "../../direct-share/Transfer";
import { askDirectShareConsent, explainDirectShare } from "../../components/views/direct-share/DirectShareDialog";

const logger = rootLogger.getChild("DirectShare");

export interface DirectShareBodyViewModelProps {
    client: MatrixClient;
    mxEvent: MatrixEvent;
    /** The manager to use; the app's own by default. */
    manager?: DirectShareManager;
    /** Whether this app can share directly; only the desktop app can. */
    supported?: boolean;
}

/** The card's state for a transfer's status. */
export function cardState(status: TransferStatus, names: (userId: string) => string): DirectShareBodyState {
    switch (status.state) {
        case "sharing":
            return { kind: "sharing", downloading: status.peers, rate: status.rate };
        case "idle":
            return { kind: "ready" };
        case "downloading":
            return {
                kind: "downloading",
                done: status.done,
                rate: status.rate,
                eta: status.eta,
                sources: status.sources.map(names),
                localNetwork: status.localNetwork,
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
            return { kind: "connecting", to: status.to.map(names) };
        default:
            return { kind: status.state };
    }
}

/** The card of a message that shares files directly: see {@link DirectShareManager}. */
export class DirectShareBodyViewModel
    extends BaseViewModel<DirectShareBodyViewSnapshot, DirectShareBodyViewModelProps>
    implements DirectShareBodyViewModelInterface
{
    private readonly info: DirectShareInfo | null;
    private readonly manager: DirectShareManager;
    private readonly supported: boolean;

    public constructor(props: DirectShareBodyViewModelProps) {
        const info = parseDirectShare(props.mxEvent.getContent());
        const manager = props.manager ?? DirectShareManager.instance;
        const supported = props.supported ?? DirectShareManager.isSupported;
        super(props, DirectShareBodyViewModel.snapshotOf(props, info, manager, supported));
        this.info = info;
        this.manager = manager;
        this.supported = supported;
        if (!info) return;
        manager.on(DirectShareEvent.Update, this.onUpdate);
        this.disposables.track(() => manager.off(DirectShareEvent.Update, this.onUpdate));
        // The transfers of the last run may still be coming back.
        void manager.ready.then(() => this.refresh());
    }

    private static nameOf(props: DirectShareBodyViewModelProps, userId: string): string {
        const room = props.client.getRoom(props.mxEvent.getRoomId());
        return room?.getMember(userId)?.name || props.client.getUser(userId)?.displayName || userId;
    }

    private static snapshotOf(
        props: DirectShareBodyViewModelProps,
        info: DirectShareInfo | null,
        manager: DirectShareManager,
        supported: boolean,
    ): DirectShareBodyViewSnapshot {
        const sender = props.mxEvent.getSender() ?? "";
        const sharerName = DirectShareBodyViewModel.nameOf(props, sender);
        if (!info) {
            return {
                name: "",
                kind: "file",
                size: 0,
                fileCount: 0,
                mine: false,
                sharerName,
                peopleWithIt: 0,
                helping: false,
                state: { kind: "error" },
            };
        }
        const base = {
            name: info.name,
            kind: info.kind,
            size: info.size,
            fileCount: info.files,
            sharerName,
        };
        if (!supported) {
            return { ...base, mine: false, peopleWithIt: 0, helping: false, state: { kind: "unsupported" } };
        }
        const view: DirectShareView = manager.viewOf(info, props.mxEvent.getId(), sender);
        return {
            ...base,
            mine: view.mine,
            peopleWithIt: view.peopleWithIt,
            helping: view.helping,
            state: cardState(view.status, (userId) => DirectShareBodyViewModel.nameOf(props, userId)),
        };
    }

    private readonly onUpdate = (shareId: string): void => {
        if (shareId === this.info?.id) this.refresh();
    };

    private refresh(): void {
        if (this.isDisposed) return;
        this.snapshot.set(DirectShareBodyViewModel.snapshotOf(this.props, this.info, this.manager, this.supported));
    }

    public download = (): void => {
        void (async (): Promise<void> => {
            if (!(await askDirectShareConsent({ mode: "download", sharerName: this.snapshot.current.sharerName }))) {
                return;
            }
            await this.manager.download(this.props.mxEvent);
        })().catch((error) => logger.warn("Could not start the download", error));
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
}
