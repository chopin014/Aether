import React, { type JSX, useEffect } from "react";
import { DiscoverView } from "@element-hq/web-shared-components";

import { type DiscoverViewModel } from "../../viewmodels/discover/DiscoverViewModel";

/** The Discover page. Its model outlives the page, so the first visit is what loads the directory. */
export function DiscoverPage({ vm }: { vm: DiscoverViewModel }): JSX.Element {
    useEffect(() => vm.start(), [vm]);
    return <DiscoverView vm={vm} />;
}
