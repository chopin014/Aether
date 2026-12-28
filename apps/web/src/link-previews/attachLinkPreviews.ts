import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import {
    EventStatus,
    EventType,
    type MatrixClient,
    MatrixEvent,
    MatrixEventEvent,
    RelationType,
    type Room,
} from "matrix-js-sdk/src/matrix";
import { sleep } from "matrix-js-sdk/src/utils";
import { type RoomMessageEventContent } from "matrix-js-sdk/src/types";

import { uploadFile } from "../ContentMessages";
import { mediaFromMxc } from "../customisations/Media";
import { LocalRoom } from "../models/LocalRoom";
import { readUpTo } from "../utils/fetchSmallFile";
import { LinkPictures, MAX_PICTURE_BYTES } from "./LinkPictures";
import { type LinkPreview, type LinkPreviewImage } from "./LinkPreview";
import {
    bareEntry,
    type LinkPreviewEntry,
    LINK_PREVIEWS_FIELD,
    makeEntry,
    UNSTABLE_LINK_PREVIEWS_FIELD,
    withinSize,
} from "./linkPreviewBundle";

const logger = rootLogger.getChild("attachLinkPreviews");

/**
 * How long a message to an encrypted conversation waits for previews that are still being made. Nobody else can make
 * them there without telling someone about the link. It counts from sending the message, which is seldom right after
 * writing the link.
 */
const WAIT_MS = 2500;
/** How long a message waits for its previews in all. A picture that is not uploaded by then is left out. */
const PICTURES_MS = 10_000;
/** A message with more links than this says nothing about the rest. */
const MAX_PREVIEWS = 5;

/** What to send about a link in a message: what is known of its preview by then, or only that it may have one. */
export interface LinkPreviewToSend {
    url: string;
    /** One that was sent before, for an edited message. It is sent again as it was. */
    sent?: LinkPreviewEntry;
    /** One made here. Nothing when the page has none. */
    made?: LinkPreview | null;
    /** One that is still being made. */
    making?: Promise<LinkPreview | null>;
}

/** The last message of each conversation that is still waiting for its previews. */
const waiting = new Map<string, Promise<void>>();

/**
 * Puts link previews into a message that is about to be sent, uploading their pictures first. The message is shown
 * in the timeline as being sent meanwhile, and later messages wait for it so that they stay in order.
 *
 * @param previews - Nothing when the message should not say anything about previews.
 * @param content - The message, which is changed.
 * @param edited - Whether it is a new version of a message, which is not shown until it is sent.
 * @returns whether the message was cancelled meanwhile, so that it must not be sent.
 */
export async function attachLinkPreviews(
    client: MatrixClient,
    room: Room,
    previews: LinkPreviewToSend[] | undefined,
    content: RoomMessageEventContent,
    { edited = false } = {},
): Promise<boolean> {
    // The links are read from what was written, which is not always what is sent.
    const toSend = previews?.filter(({ url }) => content.body.includes(url)).slice(0, MAX_PREVIEWS);
    const before = waiting.get(room.roomId);
    if (!before && (!toSend || toSend.every(({ sent }) => sent))) {
        if (toSend)
            setEntries(
                content,
                toSend.map(({ sent }) => sent!),
            );
        return false;
    }

    // Nothing is waited for before this message has its place, or a later one could go first.
    const attaching = new Attaching(client, room, content);
    const work = (async (): Promise<void> => {
        try {
            if (!edited) attaching.showSending(toSend ?? []);
            if (toSend) setEntries(content, await attaching.entries(toSend));
        } catch (e) {
            // A message without previews is better than none.
            logger.warn("Could not add link previews to a message", e);
        }
        await before;
    })();
    const done = work
        .catch(() => {})
        // The message itself is sent right after this, before any that waited for it.
        .then(() => sleep(0))
        .then(() => {
            if (waiting.get(room.roomId) === done) waiting.delete(room.roomId);
        });
    waiting.set(room.roomId, done);
    try {
        await work;
    } finally {
        attaching.finish();
    }
    return attaching.cancelled;
}

function setEntries(content: RoomMessageEventContent, entries: LinkPreviewEntry[]): void {
    const fitting = withinSize(entries, content);
    Object.assign(content, {
        [LINK_PREVIEWS_FIELD]: fitting.map(({ stable }) => stable),
        [UNSTABLE_LINK_PREVIEWS_FIELD]: fitting.map(({ unstable }) => unstable),
    });
}

/** One message whose previews are being made ready. */
class Attaching {
    private readonly abort = new AbortController();
    /** Resolves when nothing more is waited for, because it took too long or the message was cancelled. */
    private readonly stopped = new Promise<undefined>((resolve) => {
        this.abort.signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    private readonly timer = setTimeout(() => this.abort.abort(), PICTURES_MS);
    private encrypted = true;
    private event?: MatrixEvent;
    public cancelled = false;

    public constructor(
        private readonly client: MatrixClient,
        private readonly room: Room,
        private readonly content: RoomMessageEventContent,
    ) {}

    /** Shows the message in the timeline with what is there of its previews, before anything is uploaded. */
    public showSending(previews: LinkPreviewToSend[]): void {
        if (this.room instanceof LocalRoom) return;
        const entries = previews.map(({ url, made, sent }) => {
            if (sent || made === null) return sent;
            return made ? makeEntry(url, made, made.image && localPicture(made.image)) : bareEntry(url);
        });
        const content = { ...this.content };
        if (previews.length) {
            setEntries(
                content,
                entries.filter((entry) => !!entry),
            );
        }
        const txnId = this.client.makeTxnId();
        const event = new MatrixEvent({
            type: EventType.RoomMessage,
            content,
            event_id: `~${this.room.roomId}:${txnId}`,
            sender: this.client.getSafeUserId(),
            room_id: this.room.roomId,
            origin_server_ts: Date.now(),
        });
        const relation = content["m.relates_to"];
        const inThread = relation && "rel_type" in relation && relation.rel_type === RelationType.Thread;
        const thread = inThread ? this.room.getThread(relation.event_id) : null;
        if (thread) event.setThread(thread);
        event.setTxnId(txnId);
        event.setStatus(EventStatus.SENDING);
        event.on(MatrixEventEvent.Status, (_event, status) => {
            if (status !== EventStatus.CANCELLED) return;
            this.cancelled = true;
            this.abort.abort();
        });
        this.room.addPendingEvent(event, txnId);
        // Shown the same way as any message that is being encrypted.
        this.room.updatePendingEvent(event, EventStatus.ENCRYPTING);
        this.event = event;
    }

    /** Makes the previews ready to be sent. */
    public async entries(previews: LinkPreviewToSend[]): Promise<LinkPreviewEntry[]> {
        this.encrypted = this.room.hasEncryptionStateEvent() || (await this.isEncrypted());
        // Elsewhere the homeserver can make the previews that are not ready, from what it reads anyway.
        const late = sleep(this.encrypted ? WAIT_MS : 0).then(() => undefined);
        const entries = await Promise.all(
            previews.map(async ({ url, sent, made: ready, making }) => {
                if (sent) return sent;
                let made = ready;
                try {
                    if (making) made = await Promise.race([making, late]);
                } catch (e) {
                    logger.debug("Could not make a link preview", e);
                }
                if (made === undefined) return bareEntry(url);
                // The page has none. In an encrypted conversation nobody else has to find that out again.
                if (!made) return this.encrypted ? undefined : bareEntry(url);
                return makeEntry(url, made, made.image && (await this.upload(made.image)));
            }),
        );
        return entries.filter((entry) => !!entry);
    }

    private async isEncrypted(): Promise<boolean> {
        const crypto = this.client.getCrypto();
        if (!crypto) return false;
        const encrypted = await Promise.race([crypto.isEncryptionEnabledInRoom(this.room.roomId), this.stopped]);
        // Not knowing is not the same as not encrypted.
        if (encrypted === undefined)
            throw new Error("Could not find out in time whether the conversation is encrypted");
        return encrypted;
    }

    /** Uploads a picture, encrypted when the message will be. */
    private async upload(image: LinkPreviewImage): Promise<LinkPreviewImage | undefined> {
        // There is no conversation yet to know how to send it to.
        if (this.room instanceof LocalRoom) return undefined;
        if (!image.blob && image.mxc && !this.encrypted) return image;
        try {
            const uploaded = await Promise.race([this.uploadNow(image), this.stopped]);
            if (!uploaded && !this.cancelled) logger.warn("The picture of a link preview took too long to upload");
            return uploaded;
        } catch (e) {
            logger.warn("Could not upload the picture of a link preview", e);
            return undefined;
        }
    }

    private async uploadNow(image: LinkPreviewImage): Promise<LinkPreviewImage> {
        const blob = image.blob ?? (await this.download(image));
        const { url, file } = await uploadFile(this.client, this.room.roomId, blob, undefined, this.abort);
        if (this.encrypted && !file) throw new Error("The picture was not encrypted");
        if (file) LinkPictures.instance.add(file.url, blob);
        return { ...image, mxc: file ? undefined : url, file, mimetype: blob.type, size: blob.size };
    }

    private async download({ mxc, src }: LinkPreviewImage): Promise<Blob> {
        const address = mxc ? mediaFromMxc(mxc, this.client).srcHttp : src;
        if (!address) throw new Error("Nowhere to get the picture from");
        const response = await fetch(address, { signal: this.abort.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await readUpTo(response, MAX_PICTURE_BYTES);
        if (!data) throw new Error("Too large");
        return new Blob([data], { type: response.headers.get("content-type") ?? "" });
    }

    /** Takes the message out of the timeline again, right before the real one gets there. */
    public finish(): void {
        clearTimeout(this.timer);
        if (this.event && !this.cancelled) this.room.removePendingEvent(this.event.getId()!);
    }
}

let localPictures = 0;

/** A stand-in for a picture that is not uploaded yet. It is only in the message that is shown, not in the one sent. */
function localPicture(image: LinkPreviewImage): LinkPreviewImage {
    if (!image.blob) return image;
    const url = `mxc://local.invalid/${++localPictures}`;
    LinkPictures.instance.add(url, image.blob);
    const key = { alg: "", key_ops: [], kty: "", k: "", ext: true };
    return { ...image, mxc: undefined, file: { url, key, iv: "", hashes: {}, v: "" } };
}
