/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { MicrophoneInputWarningView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { MicrophoneInputWarningViewModel } from "../../../viewmodels/desktop/MicrophoneInputWarningViewModel";
import { CallStore } from "../../../stores/CallStore";
import { DesktopVoicePipeline } from "../../../audio/desktop/DesktopVoicePipeline";

/** Warns the user while their call cannot hear their unmuted microphone. */
export function MicrophoneInputWarning(): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () =>
            new MicrophoneInputWarningViewModel({
                callStore: CallStore.instance,
                microphone: DesktopVoicePipeline.instance.microphoneProcessor,
            }),
    );
    return <MicrophoneInputWarningView vm={vm} className="mx_MicrophoneInputWarning" />;
}
