import type { Device } from "./RemotePlaySeats";

/**
 * What arrives on the transport: a controller packet, an announcement, a participant coming or going, this device's
 * media dropping and coming back ("offline", "online") while the transport stays bound, or its media room being
 * replaced ("reset"), which voids anything still on its way from the old one.
 */
export type TransportEventKind = "input" | "offer" | "joined" | "left" | "online" | "offline" | "reset";

/**
 * Remote play's data in the call's media room, provided by the call engine while connected. Participants are named
 * by their media identities; see {@link Routes} for the devices behind them.
 */
export interface RemotePlayTransport {
    /** This device's media identity, once connected. */
    readonly localIdentity: string | null;
    /** Whether this device's call media is connected, so data can be sent now. */
    readonly connected: boolean;
    /** Sends a sealed controller packet or acknowledgement to one participant. Lossy unless `reliable`. */
    sendInput(identity: string, payload: Uint8Array, reliable?: boolean): Promise<boolean>;
    /** Sends an announcement to everyone, or to the given participants, reliably and encrypted. */
    sendOffer(payload: Uint8Array, identities?: string[]): Promise<boolean>;
    subscribe(listener: (kind: TransportEventKind, payload: Uint8Array | null, identity: string) => void): () => void;
    /** Everyone else in the media room right now. */
    remoteIdentities(): string[];
    /** Shows a participant's stream with the least delay, at some cost in smoothness: for playing on it. */
    setLowLatency?(identity: string, enabled: boolean): void;
    /**
     * Stops or resumes the call sending a participant's shared screen here, while it comes another way: its picture,
     * and its sound when that comes the other way too.
     */
    setShareQuiet?(identity: string, quiet: boolean, sound?: boolean): void;
    /** This device's own screen share as published, video and sound, to stream it straight to a player too. */
    localShareTracks?(): MediaStreamTrack[];
}

/** A call membership, as far as routing needs it. */
export interface RoutedMembership {
    readonly userId: string;
    readonly deviceId: string;
    /**
     * The media identities the call engine may give this membership: a derived identity for newer media
     * transports, the user and device for older ones.
     */
    readonly backendIdentities?: readonly string[];
}

/** Media identity to device, both ways, from the call's current memberships. */
export class Routes {
    /**
     * @param memberships - the call's current memberships.
     * @param present - the media identities connected to this device's media room right now, used to choose
     *     between a membership's identities.
     */
    public constructor(
        private readonly memberships: () => readonly RoutedMembership[],
        private readonly present: () => readonly string[] = () => [],
    ) {}

    private static identitiesOf(membership: RoutedMembership): readonly string[] {
        return membership.backendIdentities?.length
            ? membership.backendIdentities
            : [`${membership.userId}:${membership.deviceId}`];
    }

    /** The device behind a media identity, or undefined unless exactly one membership has it. */
    public deviceOf(identity: string): Device | undefined {
        const matches = this.memberships().filter((membership) => Routes.identitiesOf(membership).includes(identity));
        if (matches.length !== 1) return undefined;
        return { userId: matches[0].userId, deviceId: matches[0].deviceId };
    }

    /** Every media identity a device in the call can have, whichever it uses now. None if it is not in the call. */
    public allIdentitiesOf(device: Device): readonly string[] {
        const membership = this.memberships().find((m) => m.userId === device.userId && m.deviceId === device.deviceId);
        return membership ? Routes.identitiesOf(membership) : [];
    }

    /**
     * The media identity of a device in the call: the one connected to this media room if any, otherwise its first.
     * Undefined if the device is not in the call.
     */
    public identityOf(device: Device): string | undefined {
        const identities = this.allIdentitiesOf(device);
        const present = this.present();
        return identities.find((identity) => present.includes(identity)) ?? identities[0];
    }
}
