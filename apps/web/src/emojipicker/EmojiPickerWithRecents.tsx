/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { useEffect, useMemo, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { EmojiPicker, type CustomEmojiCategory, type EmojiPickerProps } from "@element-hq/web-shared-components";
import * as recent from "./recent";
import { getWebRovingAction } from "../accessibility/RovingTabIndex";
import { ImagePackStore } from "../stores/image-packs/ImagePackStore";
import { customEmojiCategories } from "./customEmojiCategories";
import { MatrixClientPeg } from "../MatrixClientPeg";

/**
 * The custom emoji usable in the room, or everywhere without one, as picker categories. Packs enabled from rooms the
 * user isn't in arrive a little later, so the categories are worked out again when one does.
 */
function useCustomEmojiCategories(room: Room | undefined): CustomEmojiCategory[] {
    const [fetched, setFetched] = useState(0);
    useEffect(() => {
        try {
            return ImagePackStore.instance.onRemotePackFetched(() => setFetched((count) => count + 1));
        } catch {
            // Without a client there are no packs to wait for.
            return undefined;
        }
    }, []);
    return useMemo(() => {
        // `fetched` changing is what makes this run again.
        void fetched;
        const client = room?.client ?? MatrixClientPeg.get();
        if (!client) return [];
        try {
            return customEmojiCategories(ImagePackStore.instance.getPacks(room?.roomId), client);
        } catch (error) {
            logger.warn("Could not read the emoji packs for the picker", error);
            return [];
        }
    }, [room, fetched]);
}

/** Props for {@link EmojiPickerWithRecents}. */
interface Props extends Omit<EmojiPickerProps, "recentEmojis" | "onRecordRecent" | "getAction" | "customCategories"> {
    /** The room the picker is for, whose custom emoji it offers along with the user's own and enabled ones. */
    room?: Room;
    /** Whether to offer custom emoji at all, for places that can only use Unicode emoji. Defaults to true. */
    showCustomEmoji?: boolean;
}

/**
 * Wrapped version of the shared-components emoji picker that passes in
 * the recent emojis from the web app's local storage, the custom emoji
 * from emoji packs (also passes in the web roving actions).
 */
export function EmojiPickerWithRecents({
    selectedEmojis,
    onChoose,
    onFinished,
    isEmojiDisabled,
    room,
    showCustomEmoji = true,
}: Props): React.ReactNode {
    // There isn't anything for us to key the memoisation off here. This will just
    // update when the component mounts which is probably good enough.
    const recentEmojis = useMemo(() => recent.get(), []);
    const customCategories = useCustomEmojiCategories(room);

    return (
        <EmojiPicker
            selectedEmojis={selectedEmojis}
            onChoose={onChoose}
            onFinished={onFinished}
            isEmojiDisabled={isEmojiDisabled}
            getAction={getWebRovingAction}
            recentEmojis={recentEmojis}
            onRecordRecent={recent.add}
            customCategories={showCustomEmoji ? customCategories : undefined}
        />
    );
}
