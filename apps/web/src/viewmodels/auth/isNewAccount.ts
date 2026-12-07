/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { DefaultTagID } from "../../stores/room-list-v3/skip-list/tag";

/**
 * Whether an account is new, or as good as: it hasn't joined any room of its own yet. The room a server puts every
 * new account in for its notices (matrix.org's "Official Account") doesn't count.
 */
export function isNewAccount(client: MatrixClient): boolean {
    return !client
        .getRooms()
        .some((room) => room.getMyMembership() === KnownMembership.Join && !room.tags[DefaultTagID.ServerNotice]);
}
