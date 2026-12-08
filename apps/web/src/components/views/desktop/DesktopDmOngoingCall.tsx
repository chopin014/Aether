import React, { type JSX } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { DmOngoingCallView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";
import { DmOngoingCallViewModel } from "../../../viewmodels/desktop/DmOngoingCallViewModel";

/**
 * The call area at the top of a conversation whose call goes on without the user, with who is in it and buttons to
 * join, as on Discord.
 */
export function DesktopDmOngoingCall({ room }: { /** The conversation. */ room: Room }): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new DmOngoingCallViewModel({ client, room }));
    return <DmOngoingCallView vm={vm} />;
}
