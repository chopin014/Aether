import React, { type JSX } from "react";
import { DesktopKeybindsView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { DesktopKeybindsViewModel } from "../../../../../viewmodels/settings/DesktopKeybindsViewModel";

/** Owns shortcut settings recording for the lifetime of the Keyboard settings tab. */
export function DesktopKeybindsSettings(): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new DesktopKeybindsViewModel());
    return <DesktopKeybindsView vm={vm} />;
}
