/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { useCallback, type JSX } from "react";

import { type MatrixClientProps } from "../../../contexts/MatrixClientContext";
import { useSettingValue } from "../../../hooks/useSettings";
import type EditorStateTransfer from "../../../utils/EditorStateTransfer";
import { EditWysiwygComposer } from "./wysiwyg_composer";
import { ComposerLinkPreviewsViewModel } from "../../../viewmodels/composer/ComposerLinkPreviewsViewModel";
import { useCreateAutoDisposedViewModel, useViewModel } from "@element-hq/web-shared-components";
import { ComposerLinkPreviews } from "./ComposerLinkPreviews";
import EditMessageComposer from "./EditMessageComposer";
import type EditorModel from "../../../editor/model";
import { type RoomMessageEventContent } from "matrix-js-sdk/src/types";
import { attachLinkPreviews } from "../../../link-previews/attachLinkPreviews";
import { textOfHtml } from "../../../link-previews/findLinks";
import { ModuleApi } from "../../../modules/Api";

interface IEditMessageComposerProps extends MatrixClientProps {
    editState: EditorStateTransfer;
    className?: string;
}

export function EditMessageComposerWrapper(props: IEditMessageComposerProps): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () =>
            new ComposerLinkPreviewsViewModel({
                client: props.mxClient,
                roomId: props.editState.getEvent().getRoomId(),
                modulePreviews: ModuleApi.instance.urlPreviews,
                editing: props.editState.getEvent(),
            }),
    );

    const { changed: isUrlPreviewsModified } = useViewModel(vm);

    const onWysiwygChange = useCallback(
        (content: string): void => {
            vm.setText(textOfHtml(content));
        },
        [vm],
    );

    const onChange = useCallback(
        (model: EditorModel): void => {
            vm.setText(model.contentPlainText);
        },
        [vm],
    );

    const attachBundles = useCallback(
        async (newContent: RoomMessageEventContent): Promise<boolean> => {
            const room = props.mxClient.getRoom(props.editState.getEvent().getRoomId());
            if (!room) return false;

            return await attachLinkPreviews(props.mxClient, room, vm.take(), newContent, { edited: true });
        },
        [vm, props.mxClient, props.editState],
    );

    const isWysiwygComposerEnabled = useSettingValue("feature_wysiwyg_composer");
    const editor = isWysiwygComposerEnabled ? (
        <EditWysiwygComposer
            updateUrlPreviews={onWysiwygChange}
            attachBundles={attachBundles}
            isUrlPreviewsModified={isUrlPreviewsModified}
            editorStateTransfer={props.editState}
            className={props.className}
        />
    ) : (
        <EditMessageComposer
            updateUrlPreviews={onChange}
            attachBundles={attachBundles}
            isUrlPreviewsModified={isUrlPreviewsModified}
            editState={props.editState}
            className={props.className}
        />
    );

    return (
        <div className="mx_EditMessageComposerWrapper">
            <ComposerLinkPreviews vm={vm} />
            {editor}
        </div>
    );
}
