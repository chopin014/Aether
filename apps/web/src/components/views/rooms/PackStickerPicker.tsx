/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { StickerPickerView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { StickerPickerViewModel } from "../../../viewmodels/composer/StickerPickerViewModel";
import { ImagePackStore } from "../../../stores/image-packs/ImagePackStore";

/** Props for {@link PackStickerPicker}. */
interface Props {
    /** The room to send stickers to. */
    room: Room;
    /** The thread to send stickers to, if any. */
    threadId: string | null;
    /** Called once a sticker is sent. */
    onFinished: () => void;
}

/** The stickers from the room's emoji and sticker packs, sent with a click. */
export function PackStickerPicker({ room, threadId, onFinished }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () => new StickerPickerViewModel({ room, threadId, store: ImagePackStore.instance, onSent: onFinished }),
    );
    return <StickerPickerView vm={vm} />;
}
