/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { RemotePlayPadApi } from "shared-types";

import { PAD_STATE_BYTES, writePadState, type PadState } from "./RemotePlayPad";
import type { PadSink } from "./RemotePlaySeats";

/** The host's virtual controllers, made by the desktop app. */
export class DesktopPadSink implements PadSink {
    public constructor(private readonly api: RemotePlayPadApi) {}

    public open(seat: number): void {
        this.api.open(seat);
    }

    public apply(seat: number, state: PadState): void {
        const bytes = new Uint8Array(PAD_STATE_BYTES);
        writePadState(new DataView(bytes.buffer), 0, state);
        this.api.apply(seat, bytes);
    }

    public close(seat: number): void {
        this.api.close(seat);
    }

    public renew(): void {
        this.api.renew();
    }
}
