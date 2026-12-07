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
    private nextId = 0;
    /** The open each seat's controller came from, while open. */
    private readonly opens = new Map<number, number>();

    public constructor(private readonly api: RemotePlayPadApi) {}

    public open(seat: number): void {
        const id = this.nextId++;
        this.opens.set(seat, id);
        this.api.open(seat, id);
    }

    /**
     * Whether an answer from the desktop app is about the seat's current controller. The seat may have been closed
     * and opened again while the answer was on its way.
     */
    public isCurrent(seat: number, id: number): boolean {
        return this.opens.get(seat) === id;
    }

    public apply(seat: number, state: PadState): void {
        const bytes = new Uint8Array(PAD_STATE_BYTES);
        writePadState(new DataView(bytes.buffer), 0, state);
        this.api.apply(seat, bytes);
    }

    public close(seat: number): void {
        this.opens.delete(seat);
        this.api.close(seat);
    }

    public renew(): void {
        this.api.renew();
    }
}
