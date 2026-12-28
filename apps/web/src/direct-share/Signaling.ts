import { ClientEvent, type MatrixClient, type ReceivedToDeviceMessage } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { DIRECT_SHARE_SIGNAL_TYPE } from "./content";

const logger = rootLogger.getChild("DirectShare");

/**
 * A message that sets up a direct connection for a share, always sent Olm-encrypted to one device:
 * - offer: someone who wants the files asks a device that has them to connect, with their WebRTC offer.
 * - answer: the device that has them accepts, with its WebRTC answer.
 * - decline: it will not, and why.
 * - online: an offer arrived too late to answer (the device was offline when it was sent); this says the device is
 *   online now, so the person who wants the files can send a fresh offer.
 */
export interface DirectShareSignal {
    v: 1;
    /** The share's id. */
    share: string;
    /** The room the share was sent in. */
    room: string;
    /** One connection attempt, chosen by whoever sends the offer. */
    session: string;
    kind: "offer" | "answer" | "decline" | "online";
    sdp?: string;
    reason?: "stopped" | "busy" | "changed";
    /**
     * On an offer sent because the last one was answered with "online": the session of that last one. It proves this
     * one is fresh, whatever the two clocks say.
     */
    replaces?: string;
    /** When it was sent, by the sender's clock. */
    ts: number;
}

/** The device a signal came from, as Olm authenticated it. */
export interface SignalSender {
    userId: string;
    deviceId: string;
}

function isSignal(content: unknown): content is DirectShareSignal {
    const signal = content as Partial<DirectShareSignal> | undefined;
    return (
        !!signal &&
        signal.v === 1 &&
        typeof signal.share === "string" &&
        typeof signal.room === "string" &&
        typeof signal.session === "string" &&
        typeof signal.ts === "number" &&
        (signal.kind === "offer" ||
            signal.kind === "answer" ||
            signal.kind === "decline" ||
            signal.kind === "online") &&
        (signal.replaces === undefined || typeof signal.replaces === "string") &&
        (signal.sdp === undefined || (typeof signal.sdp === "string" && signal.sdp.length < 64 * 1024))
    );
}

/** Sends and receives {@link DirectShareSignal}s as encrypted to-device messages. */
export class Signaling {
    private readonly onMessage = ({ message, encryptionInfo }: ReceivedToDeviceMessage): void => {
        if (message.type !== DIRECT_SHARE_SIGNAL_TYPE) return;
        // Only Olm-encrypted messages: Olm tells which user and device really sent them. A message in the clear, or
        // one claiming another sender, could be anyone, including the homeserver.
        if (!encryptionInfo || encryptionInfo.sender !== message.sender || !encryptionInfo.senderDevice) return;
        if (!isSignal(message.content)) return;
        this.listener(message.content, { userId: encryptionInfo.sender, deviceId: encryptionInfo.senderDevice });
    };

    public constructor(
        private readonly client: MatrixClient,
        private readonly listener: (signal: DirectShareSignal, from: SignalSender) => void,
    ) {
        client.on(ClientEvent.ReceivedToDeviceMessage, this.onMessage);
    }

    public dispose(): void {
        this.client.off(ClientEvent.ReceivedToDeviceMessage, this.onMessage);
    }

    /**
     * Sends a signal to one device.
     * @returns Whether it was handed to the homeserver; to-device messages give no word of delivery.
     */
    public async send(to: SignalSender, signal: Omit<DirectShareSignal, "v" | "ts">): Promise<boolean> {
        try {
            // The devices of someone we share no encrypted room with may not be known yet; without them the message
            // would not be encrypted for anyone.
            await this.client.getCrypto()?.getUserDeviceInfo([to.userId], true);
            await this.client.encryptAndSendToDevice(DIRECT_SHARE_SIGNAL_TYPE, [to], {
                ...signal,
                v: 1,
                ts: Date.now(),
            });
            return true;
        } catch (error) {
            logger.warn(`Could not send a ${signal.kind} to ${to.userId}`, error);
            return false;
        }
    }
}
