import React, { type JSX, useContext } from "react";
import {
    DesktopContactsView,
    DesktopHomeNavigationView,
    useCreateAutoDisposedViewModel,
} from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { SDKContext } from "../../contexts/SDKContext";
import { DesktopContactsViewModel } from "../../viewmodels/desktop/DesktopContactsViewModel";
import { useFeatureEnabled } from "../../hooks/useSettings";
import { ActiveNowSection } from "../views/activities/ActiveNowSection";

/** Owns and disposes the Matrix-backed contacts model for either Home surface. */
export function DesktopContactsContainer({ navigation = false }: { navigation?: boolean }): JSX.Element {
    const client = useMatrixClientContext();
    const { spaceStore } = useContext(SDKContext);
    const vm = useCreateAutoDisposedViewModel(() => new DesktopContactsViewModel({ client, spaceStore }));
    const activities = useFeatureEnabled("feature_activities");
    return navigation ? (
        <DesktopHomeNavigationView vm={vm} />
    ) : (
        <DesktopContactsView vm={vm} activeNowSlot={activities ? <ActiveNowSection /> : undefined} />
    );
}
