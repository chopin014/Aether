/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type OpenToTabPayload } from "../../dispatcher/payloads/OpenToTabPayload";
import { UserTab } from "../../components/views/dialogs/UserTab";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import DMRoomMap from "../../utils/DMRoomMap";
import { mediaFromMxc } from "../../customisations/Media";

/** A Space the signed-in person is in, as the activity screens need it. */
export interface ActivitySpace {
    id: string;
    name: string;
    avatarUrl?: string;
    memberCount: number;
}

/** Open the activity privacy settings page. */
export function openActivityPrivacySettings(): void {
    defaultDispatcher.dispatch<OpenToTabPayload>({
        action: Action.ViewUserSettings,
        initialTabId: UserTab.ActivityPrivacy,
    });
}

/** The Spaces in the person's Space bar, with their joined member counts. */
export function listActivitySpaces(): ActivitySpace[] {
    return SDKContextClass.instance.spaceStore.spacePanelSpaces.map((space) => {
        const mxc = space.getMxcAvatarUrl();
        return {
            id: space.roomId,
            name: space.name,
            avatarUrl: mxc ? (mediaFromMxc(mxc).getSquareThumbnailHttp(32) ?? undefined) : undefined,
            memberCount: space.getJoinedMemberCount(),
        };
    });
}

/**
 * The people the signed-in person counts as friends: everyone they share a joined direct conversation with, like
 * Aether's contacts page.
 */
export function listFriendIds(client: MatrixClient): Set<string> {
    const friends = new Set<string>();
    let map: DMRoomMap | undefined;
    try {
        map = DMRoomMap.shared();
    } catch {
        // Not set up yet, such as very early in startup.
        return friends;
    }
    for (const room of client.getRooms()) {
        if (room.getMyMembership() !== KnownMembership.Join) continue;
        const partner = map?.getUserIdForRoomId(room.roomId);
        if (partner && partner !== client.getUserId()) friends.add(partner);
    }
    return friends;
}
