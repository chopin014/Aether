// @vitest-environment happy-dom

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "test-utils-rtl";
import { type Room } from "matrix-js-sdk/src/matrix";
import { createTestClient } from "test-utils";

import { UploadList } from "./UploadList";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import { SDKContext } from "../../contexts/SDKContext";
import { type SDKContextClass } from "../../contexts/SDKContextClass";
import ContentMessages from "../../ContentMessages";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { RoomUpload } from "../../models/RoomUpload";

describe("UploadList", () => {
    it("has the timeline keep its place as cards come and go", () => {
        const uploads = vi.spyOn(ContentMessages.sharedInstance(), "getShownUploads").mockReturnValue([]);
        const notifyTimelineHeightChanged = vi.fn();
        const context = { resizeNotifier: { notifyTimelineHeightChanged } } as unknown as SDKContextClass;
        render(
            <SDKContext.Provider value={context}>
                <MatrixClientContext.Provider value={createTestClient()}>
                    <UploadList room={{ roomId: "!room:x" } as Room} />
                </MatrixClientContext.Provider>
            </SDKContext.Provider>,
        );
        expect(notifyTimelineHeightChanged).not.toHaveBeenCalled();

        const upload = new RoomUpload("!room:x", "notes.txt", undefined, 100);
        uploads.mockReturnValue([upload]);
        act(() => dis.dispatch({ action: Action.UploadStarted, upload }, true));
        expect(screen.getByTitle("notes.txt")).toBeInTheDocument();
        expect(notifyTimelineHeightChanged).toHaveBeenCalledTimes(1);

        // How far it is does not change its height.
        upload.onProgress({ loaded: 50, total: 100 });
        act(() => dis.dispatch({ action: Action.UploadProgress, upload }, true));
        expect(notifyTimelineHeightChanged).toHaveBeenCalledTimes(1);

        uploads.mockReturnValue([]);
        act(() => dis.dispatch({ action: Action.UploadFinished, upload }, true));
        expect(notifyTimelineHeightChanged).toHaveBeenCalledTimes(2);
    });
});
