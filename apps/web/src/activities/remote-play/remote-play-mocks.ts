// Stand-ins for the call, its devices and controllers, shared by the remote play tests.

import type { RemotePlayPadType } from "shared-types";
import { vi } from "vitest";
import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import { ControlEvent, type ControlLink } from "./RemotePlayControl";
import type { DeskFrame } from "./RemotePlayDesk";
import type { GamepadLike, PadState } from "./RemotePlayPad";
import { controlContent, parseControl, type ControlBody, type ControlMessage } from "./RemotePlayProtocol";
import { sameDevice, type Device, type PadSink } from "./RemotePlaySeats";
import { Routes, type RemotePlayTransport, type TransportEventKind } from "./RemotePlayTransport";

const ROOM = "!call:example.org";

type Listener = (kind: TransportEventKind, payload: Uint8Array | null, identity: string) => void;

/**
 * Waits for encryption and the other promise chains a step of the protocol starts. Web Crypto finishes on other
 * threads, so this waits on real time, which the tests' fake timers leave alone.
 */
export async function settle(): Promise<void> {
    const until = performance.now() + 15;
    do await new Promise((resolve) => setImmediate(resolve));
    while (performance.now() < until);
}

/**
 * Moves the tests' fake clock forward the way a real one moves: a little at a time, letting packets on their way
 * arrive between steps. One big jump would make every packet still being encrypted look long delayed.
 */
export async function advance(ms: number): Promise<void> {
    if (ms > STEADY_LIMIT_MS) {
        await vi.advanceTimersByTimeAsync(ms);
    } else {
        for (let left = ms; left > 0; left -= STEP_MS) {
            await vi.advanceTimersByTimeAsync(Math.min(STEP_MS, left));
            const until = performance.now() + 1;
            do await new Promise((resolve) => setImmediate(resolve));
            while (performance.now() < until);
        }
    }
    await settle();
}
const STEP_MS = 8;
/** Longer waits are for silence, where nothing is on its way. */
const STEADY_LIMIT_MS = 2000;

/** One call: its members, their control channels and their media connections. */
export class FakeCall {
    public members: Device[] = [];
    public readonly sent: { from: Device; to: Device; body: ControlBody }[] = [];
    /** When set, the media room drops controller packets matching it. */
    public dropInput?: (from: string, to: string) => boolean;
    public dropControl?: (body: ControlBody) => boolean;
    private readonly controls: FakeControl[] = [];
    private readonly transports = new Map<string, FakeTransport>();

    public static identityOf(device: Device): string {
        return `${device.userId}:${device.deviceId}`;
    }

    public join(device: Device): { control: FakeControl; transport: FakeTransport; routes: Routes; self: Device } {
        this.members.push(device);
        const control = new FakeControl(this, device);
        this.controls.push(control);
        const transport = new FakeTransport(this, FakeCall.identityOf(device));
        for (const other of this.transports.values()) other.deliver("joined", null, transport.localIdentity);
        this.transports.set(transport.localIdentity, transport);
        return { control, transport, routes: new Routes(() => this.members), self: device };
    }

    public leave(device: Device): void {
        this.members = this.members.filter((member) => !sameDevice(member, device));
        const identity = FakeCall.identityOf(device);
        this.transports.delete(identity);
        for (const other of this.transports.values()) other.deliver("left", null, identity);
    }

    public deliverControl(from: Device, to: Device, body: ControlBody): void {
        this.sent.push({ from, to, body });
        const parsed = parseControl(controlContent(ROOM, body, Date.now()), Date.now());
        if (!parsed) throw new Error(`Invalid control message ${JSON.stringify(body)}`);
        if (this.dropControl?.(body)) return;
        const target = this.controls.find((control) => sameDevice(control.self, to));
        if (target && this.members.some((member) => sameDevice(member, from))) {
            queueMicrotask(() => target.emit(ControlEvent.Message, parsed, from));
        }
    }

    public transportOf(identity: string): FakeTransport | undefined {
        return this.transports.get(identity);
    }

    public identities(): string[] {
        return [...this.transports.keys()];
    }

    /** The last control message of an operation sent to a device. */
    public lastTo(device: Device, op: ControlBody["op"]): ControlBody | undefined {
        for (let i = this.sent.length - 1; i >= 0; i--) {
            const entry = this.sent[i];
            if (sameDevice(entry.to, device) && entry.body.op === op) return entry.body;
        }
        return undefined;
    }
}

export class FakeControl
    extends TypedEventEmitter<ControlEvent, { message: (m: ControlMessage, f: Device) => void }>
    implements ControlLink
{
    public constructor(
        private readonly call: FakeCall,
        public readonly self: Device,
    ) {
        super();
    }

    public isMember(device: Device): boolean {
        return this.call.members.some((member) => sameDevice(member, device));
    }

    public async send(to: Device, body: ControlBody): Promise<void> {
        this.call.deliverControl(this.self, to, body);
    }
}

export class FakeTransport implements RemotePlayTransport {
    private readonly listeners = new Set<Listener>();
    public readonly offersSent: Uint8Array[] = [];
    /** Participants whose stream is shown with the least delay. */
    public readonly lowLatency = new Set<string>();
    /** Whether this device's media is connected; nothing goes out or comes in while it is not. */
    public connected = true;

    public constructor(
        private readonly call: FakeCall,
        public readonly localIdentity: string,
    ) {}

    /** This device's media drops or comes back, in place. */
    public setConnected(connected: boolean): void {
        if (this.connected === connected) return;
        this.connected = connected;
        this.deliver(connected ? "online" : "offline", null, this.localIdentity);
    }

    public async sendInput(identity: string, payload: Uint8Array): Promise<boolean> {
        if (!this.connected) return false;
        if (this.call.dropInput?.(this.localIdentity, identity)) return true;
        const target = this.call.transportOf(identity);
        if (target?.connected) target.deliver("input", payload, this.localIdentity);
        return !!target;
    }

    public async sendOffer(payload: Uint8Array, identities?: string[]): Promise<boolean> {
        if (!this.connected) return false;
        this.offersSent.push(payload);
        for (const identity of identities ?? this.remoteIdentities()) {
            const target = this.call.transportOf(identity);
            if (target?.connected) target.deliver("offer", payload, this.localIdentity);
        }
        return true;
    }

    /** Participants whose shared screen the call does not send here. */
    public readonly quiet = new Set<string>();
    /** Participants whose shared screen's sound the call does not send here either. */
    public readonly quietSound = new Set<string>();
    public setShareQuiet(identity: string, quiet: boolean, sound = false): void {
        if (quiet) this.quiet.add(identity);
        else this.quiet.delete(identity);
        if (quiet && sound) this.quietSound.add(identity);
        else this.quietSound.delete(identity);
    }

    public setLowLatency(identity: string, enabled: boolean): void {
        if (enabled) this.lowLatency.add(identity);
        else this.lowLatency.delete(identity);
    }

    public subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    public remoteIdentities(): string[] {
        return this.call.identities().filter((identity) => identity !== this.localIdentity);
    }

    public deliver(kind: TransportEventKind, payload: Uint8Array | null, from: string): void {
        queueMicrotask(() => {
            for (const listener of this.listeners) listener(kind, payload, from);
        });
    }
}

export class RecordingSink implements PadSink {
    public readonly log: string[] = [];
    public open(seat: number, _padType?: RemotePlayPadType): void {
        this.log.push(`open ${seat}`);
    }
    public apply(seat: number, state: PadState): void {
        this.log.push(`apply ${seat} ${state.buttons}`);
    }
    public close(seat: number): void {
        this.log.push(`close ${seat}`);
    }
    public renew(): void {}
    /** Every keyboard and mouse frame applied, in order. */
    public readonly frames: DeskFrame[] = [];
    public openDesk(): void {
        this.log.push("open desk");
    }
    public applyDesk(frame: DeskFrame): void {
        this.frames.push(frame);
        this.log.push(`desk ${frame.buttons} ${frame.dx},${frame.dy}`);
    }
    public closeDesk(): void {
        this.log.push("close desk");
    }
}

/** A standard controller whose buttons and sticks a test sets. */
export class FakeGamepad implements GamepadLike {
    public mapping = "standard";
    public connected = true;
    public buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    public axes = [0, 0, 0, 0];
    public vibrationActuator = {
        playEffect: vi.fn<GamepadHapticActuator["playEffect"]>().mockResolvedValue("complete"),
        reset: vi.fn<GamepadHapticActuator["reset"]>().mockResolvedValue("complete"),
    };

    public press(index: number, pressed = true): void {
        this.buttons[index] = { pressed, value: pressed ? 1 : 0 };
    }
}
