import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import {
    BaseViewModel,
    type ComposerLinkPreviewItem,
    type ComposerLinkPreviewsViewActions,
    type ComposerLinkPreviewsViewSnapshot,
} from "@element-hq/web-shared-components";

import { type LinkPreviewToSend } from "../../link-previews/attachLinkPreviews";
import { devicePreviews } from "../../link-previews/devicePreview";
import { findLinksInText } from "../../link-previews/findLinks";
import { type LinkPreviewEntry, readEntries, readLinkPreviewBundle } from "../../link-previews/linkPreviewBundle";
import { type LinkPreview, linkDomain } from "../../link-previews/LinkPreview";
import { showPictures } from "../../link-previews/LinkPictures";
import { type LinkPreviewSource, modulePreviews } from "../../link-previews/linkPreviewSources";
import { type UrlPreviewApi } from "../../modules/UrlPreviewApi";
import SettingsStore from "../../settings/SettingsStore";

const logger = rootLogger.getChild("ComposerLinkPreviewsViewModel");

/** How long after the last key a link at the end of the text is taken to be complete. */
const TYPING_PAUSE_MS = 1000;
/** More characters than this at once were pasted, so a link in them is complete. */
const PASTED_LENGTH = 6;

interface Props {
    client: MatrixClient;
    /** The conversation it is for, where previews can be turned off. */
    roomId?: string;
    modulePreviews: UrlPreviewApi;
    /** The message being edited, if it is not a new one. */
    editing?: MatrixEvent;
}

interface Slot {
    /** `failed` is when the site could not be reached, which may work for whoever gets the message. */
    state: "loading" | "ready" | "none" | "failed";
    preview?: LinkPreview;
    making?: Promise<LinkPreview | null>;
    /** What was sent about it before, in a message being edited. */
    sent?: LinkPreviewEntry;
}

/**
 * The previews that go with the message being written. They are made while it is being written, on this device, so
 * that whoever gets the message has them at once and tells nobody about the link.
 */
export class ComposerLinkPreviewsViewModel
    extends BaseViewModel<ComposerLinkPreviewsViewSnapshot, Props>
    implements ComposerLinkPreviewsViewActions
{
    private text = "";
    /** The links that previews are made for, in the order they are written in. */
    private links: string[] = [];
    /** Kept while the message is being written, so that nothing is made twice as it changes. */
    private readonly slots = new Map<string, Slot>();
    private readonly removed = new Set<string>();
    private pause?: ReturnType<typeof setTimeout>;
    /** What a message being edited was sent with. */
    private readonly before?: Map<string, LinkPreviewEntry>;

    public constructor(props: Props) {
        super(props, { items: [], text: "", changed: false });
        this.disposables.track(() => clearTimeout(this.pause));
        if (!props.editing) return;

        const content = props.editing.getContent();
        const bundle = readLinkPreviewBundle(content);
        if (bundle) this.before = readEntries(content);
        for (const { url, preview } of bundle ?? []) {
            const sent = this.before!.get(url);
            // Getting a picture that is not encrypted would tell the homeserver about the link. It is still sent again.
            if (preview?.image?.mxc && props.editing.isEncrypted()) preview.image = undefined;
            this.slots.set(url, { state: preview ? "ready" : "none", preview, sent });
        }
        this.text = content.body ?? "";
        // Only what was sent is shown: starting to edit a message makes nothing new.
        this.links = findLinksInText(this.text);
        this.update();
    }

    /** Takes the text of the message as it is being written. */
    public setText(text: string): void {
        const pasted = text.length - this.text.length > PASTED_LENGTH;
        this.text = text;
        clearTimeout(this.pause);
        if (!text) {
            // The next message starts from nothing.
            this.slots.clear();
            this.removed.clear();
        }
        const links = findLinksInText(text, !pasted);
        this.setLinks([
            ...links,
            // One that is still being typed must not disappear when it was already complete before.
            ...findLinksInText(text).filter((url) => !links.includes(url) && this.slots.has(url)),
        ]);
        this.pause = setTimeout(() => this.setLinks(findLinksInText(text)), TYPING_PAUSE_MS);
    }

    public remove = (url: string): void => {
        this.removed.add(url);
        this.snapshot.merge({ changed: true });
        this.update();
    };

    /**
     * What to send about the links in the message as it is now.
     *
     * @returns nothing when the message should not say anything, so that whoever gets it can decide.
     */
    public take(): LinkPreviewToSend[] | undefined {
        clearTimeout(this.pause);
        this.setLinks(findLinksInText(this.text));
        const known = this.links.filter((url) => this.slots.has(url));
        if (!known.length) {
            // An edited message that has no links any more says so, or its previews would stay.
            return this.before ? [] : undefined;
        }
        const previews: LinkPreviewToSend[] = [];
        for (const url of this.links) {
            if (this.removed.has(url)) continue;
            const slot = this.slots.get(url);
            if (slot?.sent) previews.push({ url, sent: slot.sent });
            else if (slot?.state === "loading") previews.push({ url, making: slot.making });
            else if (slot && slot.state !== "failed") previews.push({ url, made: slot.preview ?? null });
            // A message that was sent with previews had none for this one on purpose. In all others it is left to
            // whoever gets the message.
            else if (slot || !this.before) previews.push({ url });
        }
        return previews;
    }

    private setLinks(links: string[]): void {
        if (this.isDisposed) return;
        this.links = links;
        for (const url of links) {
            if (this.slots.has(url) || this.removed.has(url) || this.wasThere(url)) continue;
            const source = this.source(url);
            if (source) this.make(url, source);
        }
        this.update();
    }

    /** Whether a message being edited had this link already, with or without a preview. */
    private wasThere(url: string): boolean {
        const { editing } = this.props;
        return !!editing && findLinksInText(editing.getContent().body ?? "").includes(url);
    }

    private source(url: string): LinkPreviewSource | undefined {
        const { modulePreviews: api, roomId } = this.props;
        // Someone who wants no previews does not want this device to ask sites for them either.
        if (!SettingsStore.getValue("urlPreviewsEnabled", roomId)) return undefined;
        if (!SettingsStore.getValue("sendLinkPreviews")) return undefined;
        return api.handles(url) ? modulePreviews(api) : devicePreviews();
    }

    private make(url: string, source: LinkPreviewSource): void {
        const making = source(url);
        const slot: Slot = { state: "loading", making };
        this.slots.set(url, slot);
        making.then(
            (preview) => {
                slot.state = preview ? "ready" : "none";
                slot.preview = preview ?? undefined;
                this.update();
            },
            (error) => {
                logger.debug("Could not make a link preview", error);
                slot.state = "failed";
                this.update();
            },
        );
    }

    private update = (): void => {
        if (this.isDisposed) return;
        const items: ComposerLinkPreviewItem[] = [];
        for (const url of this.links) {
            const slot = this.slots.get(url);
            if ((slot?.state !== "loading" && slot?.state !== "ready") || this.removed.has(url)) continue;
            items.push({
                url,
                domain: linkDomain(url),
                loading: slot.state === "loading",
                title: slot.preview?.title,
                ...(slot.preview &&
                    showPictures(slot.preview, { client: this.props.client, visible: true, onReady: this.update })),
            });
        }
        this.snapshot.merge({ items, text: this.text });
    };
}
