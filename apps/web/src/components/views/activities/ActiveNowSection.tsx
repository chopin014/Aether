import React, { type JSX } from "react";
import { ActiveNowView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";
import { getActivitySource } from "../../../activities/presence/currentActivitySource";
import { VoiceActivityIndex } from "../../../profile/voiceActivity";
import { ActiveNowViewModel } from "../../../viewmodels/activities/ActiveNowViewModel";

/** Home's Active Now column with friends' activities, owning its view model. */
export function ActiveNowSection(): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(
        () => new ActiveNowViewModel({ client, source: getActivitySource(), voice: VoiceActivityIndex.instance }),
    );
    return <ActiveNowView vm={vm} />;
}
