import { DESK_STATE_BYTES, readDeskState, writeDeskState, type DeskState } from "./RemotePlayDesk";
import { PAD_STATE_BYTES, readPadState, writePadState, type PadState } from "./RemotePlayPad";

/**
 * The fast, lossy half of remote play: input from guest to host, and acknowledgements and rumble back.
 *
 * Packets may cross the call's media server, so they are sealed with AES-256-GCM under keys that only the host and
 * the one guest device they agreed on know: the host makes a fresh secret for each grant and sends it to that device
 * alone, Olm encrypted. Without it nobody, including other people in the call and the media server, can make a packet
 * either device accepts. The packet header is authenticated too, and each direction has its own key and counter,
 * which is also the nonce, so a nonce is never used twice with one key.
 *
 * States are absolute, so an older packet of a kind than the newest one taken is worthless: receivers drop it, which
 * also makes replaying a captured packet useless. Each kind counts on its own, so a keyboard state overtaking a
 * controller state on the way does not void it.
 */

export const CHANNEL_VERSION = 1;

/** What a packet carries. */
export enum PacketKind {
    /** Guest to host: a controller state. */
    PadState = 1,
    /** Host to guest: the newest state taken, for the guest's latency readout. */
    Ack = 2,
    /** Guest to host: a keyboard and mouse state, only from a guest given control. */
    DeskState = 3,
    /** Host to guest: current motor magnitudes. */
    Rumble = 4,
    /** Guest to host: keeps a seat alive while the controller is disabled. */
    Heartbeat = 5,
}

/** The bytes of a grant id. */
export const GRANT_ID_BYTES = 16;
/** The bytes of a grant secret. */
export const GRANT_SECRET_BYTES = 32;

/** Version, kind, the first eight bytes of the grant id, sequence number. Authenticated, not encrypted. */
const HEADER_BYTES = 14;
const GRANT_TAG_BYTES = 8;
const TAG_BYTES = 16;
/** No packet is bigger than this; anything larger is dropped before any work. */
export const MAX_PACKET_BYTES = 128;

const PAD_PLAINTEXT_BYTES = 4 + PAD_STATE_BYTES;
const DESK_PLAINTEXT_BYTES = 4 + DESK_STATE_BYTES;
const ACK_PLAINTEXT_BYTES = 12;

export type Role = "host" | "guest";

/** A controller state as sent: `sentAt` is the guest's clock in milliseconds, echoed back for latency. */
export interface PadPacket {
    readonly sentAt: number;
    readonly state: PadState;
    readonly revision?: number;
}

/** A keyboard and mouse state as sent; `sentAt` as for {@link PadPacket}. */
export interface DeskPacket {
    readonly sentAt: number;
    readonly state: DeskState;
    readonly revision?: number;
}

/** What the host last took from a guest. */
export interface AckPacket {
    /** The newest sequence number taken. */
    readonly seq: number;
    /** That packet's `sentAt`, unchanged. */
    readonly echo: number;
    /** Milliseconds between the host receiving that packet and sending this acknowledgement. */
    readonly held: number;
    /** What the host does with the guest's input right now. */
    readonly status: SeatStatus;
}

/**
 * - `waiting`: granted, but the host waits for the controller to be at rest before using it, so a button held while
 *   asking to play does not reach the game.
 * - `applying`: input drives the virtual controller.
 * - `paused`: the host paused remote input; the virtual controller is at rest.
 */
export type SeatStatus = "waiting" | "applying" | "paused";
const STATUSES: readonly SeatStatus[] = ["waiting", "applying", "paused"];

/** Current magnitude of each motor, from 0 to 255. */
export interface RumbleState {
    readonly strong: number;
    readonly weak: number;
}

export type OpenedPacket =
    | { kind: PacketKind.PadState; seq: number; pad: PadPacket }
    | { kind: PacketKind.DeskState; seq: number; desk: DeskPacket }
    | { kind: PacketKind.Rumble; seq: number; rumble: RumbleState }
    | { kind: PacketKind.Heartbeat; seq: number; sentAt: number }
    | { kind: PacketKind.Ack; seq: number; ack: AckPacket };

const SENDS: Record<Role, readonly PacketKind[]> = {
    guest: [PacketKind.PadState, PacketKind.DeskState, PacketKind.Heartbeat],
    host: [PacketKind.Ack, PacketKind.Rumble],
};

async function directionKey(secret: Uint8Array, grantId: Uint8Array, direction: Role): Promise<CryptoKey> {
    const base = await crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: grantId as BufferSource,
            info: new TextEncoder().encode(`io.aether.remote_play.v1 from ${direction}`),
        },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
}

const nonceFor = (seq: number): Uint8Array<ArrayBuffer> => {
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setUint32(8, seq, false);
    return nonce;
};

/** Reads a packet's grant tag without opening it, to find the channel it belongs to. */
export function grantTagOf(packet: Uint8Array): string | null {
    if (packet.byteLength < HEADER_BYTES + TAG_BYTES || packet.byteLength > MAX_PACKET_BYTES) return null;
    if (packet[0] !== CHANNEL_VERSION) return null;
    return toHex(packet.subarray(2, 2 + GRANT_TAG_BYTES));
}

/** The tag {@link grantTagOf} reads for a grant id. */
export function grantTag(grantId: Uint8Array): string {
    return toHex(grantId.subarray(0, GRANT_TAG_BYTES));
}

function toHex(bytes: Uint8Array): string {
    let hex = "";
    for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
    return hex;
}

/** One side of one grant's packet channel. */
export class RemotePlayChannel {
    private sendSeq = 0;
    /** The newest sequence number opened, per kind. */
    private readonly receivedSeq = new Map<PacketKind, number>();

    private constructor(
        public readonly role: Role,
        private readonly grantId: Uint8Array,
        private readonly sendKey: CryptoKey,
        private readonly receiveKey: CryptoKey,
    ) {}

    /** Derives both directions' keys from the grant's secret. */
    public static async create(role: Role, grantId: Uint8Array, secret: Uint8Array): Promise<RemotePlayChannel> {
        if (grantId.byteLength !== GRANT_ID_BYTES || secret.byteLength !== GRANT_SECRET_BYTES) {
            throw new Error("Invalid remote play grant");
        }
        const other: Role = role === "host" ? "guest" : "host";
        const [sendKey, receiveKey] = await Promise.all([
            directionKey(secret, grantId, role),
            directionKey(secret, grantId, other),
        ]);
        return new RemotePlayChannel(role, grantId.slice(), sendKey, receiveKey);
    }

    public get tag(): string {
        return grantTag(this.grantId);
    }

    /** The newest sequence number opened so far, of any kind. */
    public get newestReceived(): number {
        return Math.max(0, ...this.receivedSeq.values());
    }

    /** Seals a controller state. Guests only. */
    public sealPad(pad: PadPacket): Promise<Uint8Array> {
        const plaintext = new Uint8Array(PAD_PLAINTEXT_BYTES + (pad.revision === undefined ? 0 : 4));
        const view = new DataView(plaintext.buffer);
        view.setUint32(0, pad.sentAt >>> 0, false);
        writePadState(view, 4, pad.state);
        if (pad.revision !== undefined) view.setUint32(PAD_PLAINTEXT_BYTES, pad.revision, false);
        return this.seal(PacketKind.PadState, plaintext);
    }

    /** Seals a keyboard and mouse state. Guests only. */
    public sealDesk(desk: DeskPacket): Promise<Uint8Array> {
        const plaintext = new Uint8Array(DESK_PLAINTEXT_BYTES + (desk.revision === undefined ? 0 : 4));
        const view = new DataView(plaintext.buffer);
        view.setUint32(0, desk.sentAt >>> 0, false);
        writeDeskState(view, 4, desk.state);
        if (desk.revision !== undefined) view.setUint32(DESK_PLAINTEXT_BYTES, desk.revision, false);
        return this.seal(PacketKind.DeskState, plaintext);
    }

    /** Seals a keepalive with no input. Guests only. */
    public sealHeartbeat(sentAt: number): Promise<Uint8Array> {
        const plaintext = new Uint8Array(4);
        new DataView(plaintext.buffer).setUint32(0, sentAt, false);
        return this.seal(PacketKind.Heartbeat, plaintext);
    }

    /** Seals an acknowledgement. Hosts only. */
    public sealAck(ack: AckPacket): Promise<Uint8Array> {
        const plaintext = new Uint8Array(ACK_PLAINTEXT_BYTES);
        const view = new DataView(plaintext.buffer);
        view.setUint32(0, ack.seq >>> 0, false);
        view.setUint32(4, ack.echo >>> 0, false);
        view.setUint16(8, Math.max(0, Math.min(0xffff, Math.round(ack.held))), false);
        view.setUint8(10, STATUSES.indexOf(ack.status));
        return this.seal(PacketKind.Ack, plaintext);
    }

    /** Seals the current motor magnitudes. Hosts only. */
    public sealRumble({ strong, weak }: RumbleState): Promise<Uint8Array> {
        return this.seal(PacketKind.Rumble, Uint8Array.of(strong, weak));
    }

    private async seal(kind: PacketKind, plaintext: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
        if (!SENDS[this.role].includes(kind)) throw new Error(`A ${this.role} cannot send this packet`);
        // A counter that wrapped would reuse a nonce. At hundreds of packets a second that takes months: stop instead.
        if (this.sendSeq >= 0xffffffff) throw new Error("Remote play channel exhausted");
        const seq = ++this.sendSeq;
        const header = new Uint8Array(HEADER_BYTES);
        header[0] = CHANNEL_VERSION;
        header[1] = kind;
        header.set(this.grantId.subarray(0, GRANT_TAG_BYTES), 2);
        new DataView(header.buffer).setUint32(10, seq, false);
        const ciphertext = new Uint8Array(
            await crypto.subtle.encrypt(
                { name: "AES-GCM", iv: nonceFor(seq), additionalData: header, tagLength: 128 },
                this.sendKey,
                plaintext,
            ),
        );
        const packet = new Uint8Array(HEADER_BYTES + ciphertext.byteLength);
        packet.set(header);
        packet.set(ciphertext, HEADER_BYTES);
        return packet;
    }

    /**
     * Opens a packet from the other side, or returns null for anything not sealed for this grant and direction, and
     * for anything not newer than what was already opened.
     */
    public async open(packet: Uint8Array): Promise<OpenedPacket | null> {
        if (grantTagOf(packet) !== this.tag) return null;
        const kind = packet[1] as PacketKind;
        if (!SENDS[this.role === "host" ? "guest" : "host"].includes(kind)) return null;
        const header = packet.slice(0, HEADER_BYTES);
        const seq = new DataView(header.buffer).getUint32(10, false);
        if (seq <= (this.receivedSeq.get(kind) ?? 0)) return null;
        let plaintext: Uint8Array;
        try {
            plaintext = new Uint8Array(
                await crypto.subtle.decrypt(
                    { name: "AES-GCM", iv: nonceFor(seq), additionalData: header, tagLength: 128 },
                    this.receiveKey,
                    packet.slice(HEADER_BYTES),
                ),
            );
        } catch {
            return null;
        }
        // Decryption is asynchronous: a newer packet may have been opened meanwhile.
        if (seq <= (this.receivedSeq.get(kind) ?? 0)) return null;
        const view = new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength);
        if (kind === PacketKind.PadState) {
            if (plaintext.byteLength !== PAD_PLAINTEXT_BYTES && plaintext.byteLength !== PAD_PLAINTEXT_BYTES + 4)
                return null;
            const state = readPadState(view, 4);
            if (!state) return null;
            this.receivedSeq.set(kind, seq);
            return {
                kind,
                seq,
                pad: {
                    sentAt: view.getUint32(0, false),
                    state,
                    ...(plaintext.byteLength > PAD_PLAINTEXT_BYTES && {
                        revision: view.getUint32(PAD_PLAINTEXT_BYTES, false),
                    }),
                },
            };
        }
        if (kind === PacketKind.DeskState) {
            if (plaintext.byteLength !== DESK_PLAINTEXT_BYTES && plaintext.byteLength !== DESK_PLAINTEXT_BYTES + 4)
                return null;
            const state = readDeskState(view, 4);
            if (!state) return null;
            this.receivedSeq.set(kind, seq);
            return {
                kind,
                seq,
                desk: {
                    sentAt: view.getUint32(0, false),
                    state,
                    ...(plaintext.byteLength > DESK_PLAINTEXT_BYTES && {
                        revision: view.getUint32(DESK_PLAINTEXT_BYTES, false),
                    }),
                },
            };
        }
        if (kind === PacketKind.Heartbeat) {
            if (plaintext.byteLength !== 4) return null;
            this.receivedSeq.set(kind, seq);
            return { kind, seq, sentAt: view.getUint32(0, false) };
        }
        if (kind === PacketKind.Rumble) {
            if (plaintext.byteLength !== 2) return null;
            this.receivedSeq.set(kind, seq);
            return { kind, seq, rumble: { strong: plaintext[0], weak: plaintext[1] } };
        }
        if (plaintext.byteLength !== ACK_PLAINTEXT_BYTES) return null;
        const status = STATUSES[view.getUint8(10)];
        if (!status) return null;
        this.receivedSeq.set(kind, seq);
        return {
            kind: PacketKind.Ack,
            seq,
            ack: {
                seq: view.getUint32(0, false),
                echo: view.getUint32(4, false),
                held: view.getUint16(8, false),
                status,
            },
        };
    }
}
