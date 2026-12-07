/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import {
    BaseViewModel,
    type StickerPickerCategory,
    type StickerPickerViewModel as StickerPickerViewModelInterface,
    type StickerPickerViewSnapshot,
} from "@element-hq/web-shared-components";

import defaultDispatcher from "../../dispatcher/dispatcher";
import { type ImagePackStore } from "../../stores/image-packs/ImagePackStore";
import { type ImagePack, type PackImage } from "../../stores/image-packs/imagePackEvents";
import { emoteImageUrl } from "../../stores/image-packs/emoteMedia";
import { packName } from "../../stores/image-packs/packName";

/** Props for {@link StickerPickerViewModel}. */
export interface StickerPickerViewModelProps {
    /** The room the stickers are for. */
    room: Room;
    /** The thread to send stickers to, if any. */
    threadId: string | null;
    /** Where the packs come from. */
    store: ImagePackStore;
    /** Called once a sticker is sent, so the picker can close. */
    onSent: () => void;
}

/** The packs' stickers, with only those whose shortcode or description contains the (lower-cased) query. */
function stickerCategories(packs: ImagePack[], room: Room, query: string): StickerPickerCategory[] {
    const matches = (image: PackImage): boolean =>
        !query || image.shortcode.toLowerCase().includes(query) || !!image.body?.toLowerCase().includes(query);
    const categories: StickerPickerCategory[] = [];
    for (const pack of packs) {
        const stickers = pack.images.flatMap((image) => {
            const imageUrl = image.usage.has("sticker") && matches(image) ? emoteImageUrl(image.url) : null;
            return imageUrl
                ? [{ key: image.shortcode, shortcode: image.shortcode, description: image.body, imageUrl }]
                : [];
        });
        if (!stickers.length) continue;
        categories.push({
            id: pack.id,
            name: packName(pack, room.client),
            iconUrl: (pack.avatarUrl && emoteImageUrl(pack.avatarUrl)) || undefined,
            stickers,
        });
    }
    return categories;
}

/**
 * The stickers from the emoji and sticker packs usable in a room: the user's own, the ones they enabled everywhere,
 * the room's and its servers'. Choosing one sends it to the room as an `m.sticker` event.
 */
export class StickerPickerViewModel
    extends BaseViewModel<StickerPickerViewSnapshot, StickerPickerViewModelProps>
    implements StickerPickerViewModelInterface
{
    private query = "";

    public constructor(props: StickerPickerViewModelProps) {
        super(props, { query: "", categories: [] });
        this.snapshot.merge({ categories: this.categories() });
        // A pack enabled from a room the user isn't in arrives a little later.
        this.disposables.track(props.store.onRemotePackFetched(this.refresh));
    }

    /**
     * Whether the room has any stickers to pick from. Without any, the composer keeps offering the sticker widget.
     * @param store - Where the packs come from.
     * @param roomId - The room.
     */
    public static hasStickers(store: ImagePackStore, roomId: string): boolean {
        try {
            return store.getImages(roomId, "sticker").length > 0;
        } catch (error) {
            logger.warn("Could not read the sticker packs", error);
            return false;
        }
    }

    private packs(): ImagePack[] {
        try {
            return this.props.store.getPacks(this.props.room.roomId);
        } catch (error) {
            logger.warn("Could not read the sticker packs", error);
            return [];
        }
    }

    private categories(): StickerPickerCategory[] {
        return stickerCategories(this.packs(), this.props.room, this.query.trim().toLowerCase());
    }

    private refresh = (): void => {
        this.snapshot.merge({ categories: this.categories() });
    };

    public setQuery = (query: string): void => {
        this.query = query;
        this.snapshot.merge({ query, categories: this.categories() });
    };

    public sendSticker = (categoryId: string, key: string): void => {
        const image = this.packs()
            .find((pack) => pack.id === categoryId)
            ?.images.find((candidate) => candidate.shortcode === key && candidate.usage.has("sticker"));
        if (!image) return;

        const { w, h, mimetype, size } = image.info ?? {};
        // The room view sends it, as it does stickers from the sticker widget, so guests are asked to register first.
        defaultDispatcher.dispatch({
            action: "post_sticker_message",
            data: {
                content: {
                    url: image.url,
                    info: Object.fromEntries(
                        Object.entries({ w, h, mimetype, size }).filter(([, value]) => value !== undefined),
                    ),
                },
                description: image.body,
                name: image.shortcode,
                threadId: this.props.threadId,
            },
        });
        this.props.onSent();
    };
}
