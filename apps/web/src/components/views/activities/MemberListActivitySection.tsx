/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useContext } from "react";
import { MemberListActivityView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";
import { type Room } from "matrix-js-sdk/src/matrix";

import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";
import { SDKContext } from "../../../contexts/SDKContext";
import { getActivitySource } from "../../../activities/presence/currentActivitySource";
import { MemberListActivityViewModel } from "../../../viewmodels/activities/MemberListActivityViewModel";

function Section({ room, spaceId }: { room: Room; spaceId?: string }): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(
        () => new MemberListActivityViewModel({ client, room, spaceId, source: getActivitySource() }),
    );
    return <MemberListActivityView vm={vm} />;
}

/** The "Activity" section at the top of a channel's member list, owning its view model. */
export function MemberListActivitySection({ roomId }: { roomId: string }): JSX.Element | null {
    const client = useMatrixClientContext();
    const { spaceStore } = useContext(SDKContext);
    const room = client.getRoom(roomId);
    if (!room) return null;
    const active = spaceStore.activeSpaceRoom;
    const spaceId =
        active && (active.roomId === roomId || spaceStore.isRoomInSpace(active.roomId, roomId))
            ? active.roomId
            : undefined;
    // A new channel or Space gets a new model, so the section never shows the previous channel's people.
    return <Section key={`${roomId}:${spaceId ?? ""}`} room={room} spaceId={spaceId} />;
}
