import type { RemotePlayPadApi, RemotePlayPadType } from "shared-types";

import { encodeDeskFrame, type DeskFrame } from "./RemotePlayDesk";
import { PAD_STATE_BYTES, writePadState, type PadState } from "./RemotePlayPad";
import type { PadSink } from "./RemotePlaySeats";

/**
 * Names for opens, unique across hosting sessions in this page and, starting at a random point, very likely across
 * page loads too: an answer for an open of an earlier session must not match one of a later session.
 */
let nextOpenId = Math.floor(Math.random() * 2 ** 40);

/** The host's virtual controllers, made by the desktop app. */
export class DesktopPadSink implements PadSink {
    /** The open each seat's controller came from, while open. */
    private readonly opens = new Map<number, number>();
    /** The open the keyboard and mouse came from, while open. */
    private deskOpen: number | null = null;

    public constructor(private readonly api: RemotePlayPadApi) {}

    public open(seat: number, padType: RemotePlayPadType = "xbox360"): void {
        const id = nextOpenId++;
        this.opens.set(seat, id);
        this.api.open(seat, id, padType);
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

    public openDesk(): void {
        const id = nextOpenId++;
        this.deskOpen = id;
        this.api.openDesk(id);
    }

    /** Whether an answer about the keyboard and mouse is about the current ones. */
    public isCurrentDesk(id: number): boolean {
        return this.deskOpen === id;
    }

    public applyDesk(frame: DeskFrame): void {
        this.api.applyDesk(encodeDeskFrame(frame));
    }

    public closeDesk(): void {
        this.deskOpen = null;
        this.api.closeDesk();
    }
}
