import {
    BaseViewModel,
    type UploadListItem,
    type UploadListViewModel as UploadListViewModelInterface,
    type UploadListViewSnapshot,
} from "@element-hq/web-shared-components";
import { type IEventRelation, type MatrixClient } from "matrix-js-sdk/src/matrix";

import ContentMessages from "../../ContentMessages";
import { Action } from "../../dispatcher/actions";
import dis from "../../dispatcher/dispatcher";
import { type ActionPayload } from "../../dispatcher/payloads";
import { type RoomUpload } from "../../models/RoomUpload";

export interface UploadListViewModelProps {
    client: MatrixClient;
    roomId: string;
    /** The thread whose files it shows, or nothing for the room's own. */
    relation?: IEventRelation;
}

const UPLOAD_ACTIONS: string[] = [
    Action.UploadStarted,
    Action.UploadProgress,
    Action.UploadFailed,
    Action.UploadFinished,
    Action.UploadCanceled,
];

function itemOf(upload: RoomUpload): UploadListItem {
    const { id, fileName: name, mimetype, folder, failure, loaded, total } = upload;
    const state: UploadListItem["state"] = failure
        ? { kind: "failed", reason: failure, canRetry: !!upload.retry }
        : { kind: upload.direct ? "preparing" : "uploading", size: total, done: loaded };
    return { id, name, mimetype, folder, state };
}

/** The files being sent in a room or thread, and those that could not be. */
export class UploadListViewModel
    extends BaseViewModel<UploadListViewSnapshot, UploadListViewModelProps>
    implements UploadListViewModelInterface
{
    public constructor(props: UploadListViewModelProps) {
        super(props, { uploads: UploadListViewModel.uploadsOf(props).map(itemOf) });
        const dispatcherRef = dis.register(this.onAction);
        this.disposables.track(() => dis.unregister(dispatcherRef));
        this.disposables.track(ContentMessages.sharedInstance().watchUploads(props.roomId, props.relation));
    }

    private static uploadsOf({ client, roomId, relation }: UploadListViewModelProps): RoomUpload[] {
        return ContentMessages.sharedInstance().getShownUploads(client, roomId, relation);
    }

    private readonly onAction = (payload: ActionPayload): void => {
        if (!UPLOAD_ACTIONS.includes(payload.action)) return;
        // Other rooms' uploads report their progress too, many times a second.
        if (payload.upload.roomId !== this.props.roomId) return;
        this.snapshot.set({ uploads: UploadListViewModel.uploadsOf(this.props).map(itemOf) });
    };

    private find(id: number): RoomUpload | undefined {
        return UploadListViewModel.uploadsOf(this.props).find((upload) => upload.id === id);
    }

    public cancel = (id: number): void => {
        const upload = this.find(id);
        if (upload) ContentMessages.sharedInstance().cancelUpload(upload);
    };

    public retry = (id: number): void => {
        const upload = this.find(id);
        if (upload) ContentMessages.sharedInstance().retryUpload(upload);
    };

    public dismiss = (id: number): void => {
        const upload = this.find(id);
        if (upload) ContentMessages.sharedInstance().dismissUpload(upload);
    };
}
