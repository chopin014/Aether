/*
Copyright 2024 New Vector Ltd.
Copyright 2021 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type IEventRelation, type UploadProgress } from "matrix-js-sdk/src/matrix";
import { type EncryptedFile } from "matrix-js-sdk/src/types";

/** Why a file was not sent. */
export type UploadFailure = "offline" | "connection" | "too-big" | "changed" | "other";

let uploads = 0;

export class RoomUpload {
    /** Tells it apart from the other uploads since the app started; a later one has a higher number. */
    public readonly id = ++uploads;
    /** Why it was not sent, once that is so. */
    public failure?: UploadFailure;
    /** Sends it again after a failure, where that can help. */
    public retry?: () => void;
    /** Whether its message has gone out, so that the message in the timeline shows how it is doing from then on. */
    public handedOver = false;
    public readonly abortController = new AbortController();
    public promise?: Promise<{ url?: string; file?: EncryptedFile }>;
    private uploaded = 0;

    public constructor(
        public readonly roomId: string,
        public readonly fileName: string,
        public readonly relation?: IEventRelation,
        public fileSize = 0,
        /** Whether the files are being made ready to share directly, rather than uploaded. */
        public readonly direct = false,
        /** The file's type, if it is a single one and known. */
        public readonly mimetype?: string,
        /** Whether it is a folder. */
        public readonly folder = false,
    ) {}

    public onProgress(progress: UploadProgress): void {
        this.uploaded = progress.loaded;
        this.fileSize = progress.total;
    }

    public abort(): void {
        this.abortController.abort();
    }

    public get cancelled(): boolean {
        return this.abortController.signal.aborted;
    }

    public get total(): number {
        return this.fileSize;
    }

    public get loaded(): number {
        return this.uploaded;
    }
}
