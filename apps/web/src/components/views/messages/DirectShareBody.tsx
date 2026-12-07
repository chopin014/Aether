import React, { type JSX } from "react";
import { DirectShareBodyView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { type IBodyProps } from "./IBodyProps";
import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";
import { DirectShareBodyViewModel } from "../../../viewmodels/direct-share/DirectShareBodyViewModel";

/** The card of a message whose files are shared straight from the sender's computer. */
export function DirectShareBody({ mxEvent }: IBodyProps): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new DirectShareBodyViewModel({ client, mxEvent }));
    return <DirectShareBodyView vm={vm} className="mx_DirectShareBody" />;
}
