import React, { type JSX, type ReactNode } from "react";
import { ComposerLinkPreviewsView, useViewModel } from "@element-hq/web-shared-components";

import { useScopedRoomContext } from "../../../contexts/ScopedRoomContext";
import { ModuleApi } from "../../../modules/Api";
import { type ComposerLinkPreviewsViewModel } from "../../../viewmodels/composer/ComposerLinkPreviewsViewModel";

interface Props {
    vm: ComposerLinkPreviewsViewModel;
    moduleApi?: ModuleApi;
}

/** The previews that go with the message being written, or what a module shows in their place. */
export function ComposerLinkPreviews({ vm, moduleApi = ModuleApi.instance }: Props): ReactNode {
    const { roomId } = useScopedRoomContext("roomId");
    const { text } = useViewModel(vm);

    const original = (): JSX.Element => <ComposerLinkPreviewsView vm={vm} className="mx_ComposerLinkPreviews" />;
    return moduleApi.customComponents.renderComposerPreview({ text, roomId: roomId! }, original) ?? original();
}
