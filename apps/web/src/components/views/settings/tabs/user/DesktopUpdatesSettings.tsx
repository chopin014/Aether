import React, { type JSX } from "react";
import { DesktopUpdatesView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { DesktopUpdatesViewModel } from "../../../../../viewmodels/settings/DesktopUpdatesViewModel";

/** Owns the update page model for the lifetime of the settings tab. */
export function DesktopUpdatesSettings(): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new DesktopUpdatesViewModel());
    return <DesktopUpdatesView vm={vm} />;
}
