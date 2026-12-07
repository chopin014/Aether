import React, { type JSX } from "react";
import { ColorThemeView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { ColorThemeViewModel } from "../../../../../viewmodels/settings/ColorThemeViewModel";

/** Owns the colour theme model for the lifetime of the settings tab. */
export function ColorThemeSettings(): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new ColorThemeViewModel());
    return <ColorThemeView vm={vm} />;
}
