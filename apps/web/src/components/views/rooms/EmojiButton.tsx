/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import classNames from "classnames";
import React, { type JSX, type ReactNode, useContext } from "react";
import { ReactionIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import { type Room } from "matrix-js-sdk/src/matrix";
import { type CustomEmoji } from "@element-hq/web-shared-components";

import { _t } from "../../../languageHandler";
import ContextMenu, { aboveLeftOf, type MenuProps, useContextMenu } from "../../structures/ContextMenu";
import { CollapsibleButton, OverflowMenuContext } from "./CollapsibleButton";
import { EmojiPickerWithRecents } from "../../../emojipicker/EmojiPickerWithRecents";

interface IEmojiButtonProps {
    /** Called with the chosen emoji: Unicode text, or a custom emoji's `mxc://` URL and the emoji. */
    addEmoji: (unicode: string, customEmoji?: CustomEmoji) => boolean;
    /** The room whose custom emoji to offer, along with the user's own and enabled ones. */
    room?: Room;
    /** Whether {@link addEmoji} can take custom emoji. Without it the picker offers only Unicode emoji. */
    showCustomEmoji?: boolean;
    menuPosition?: MenuProps;
    className?: string;
    /** Replaces Compound's reaction icon, e.g. with one that comes alive on hover. */
    icon?: ReactNode;
}

export function EmojiButton({
    addEmoji,
    room,
    showCustomEmoji = false,
    menuPosition,
    className,
    icon,
}: IEmojiButtonProps): JSX.Element {
    const overflowMenuCloser = useContext(OverflowMenuContext);
    const [menuDisplayed, button, openMenu, closeMenu] = useContextMenu();

    let contextMenu: React.ReactElement | null = null;
    if (menuDisplayed && button.current) {
        const position = menuPosition ?? aboveLeftOf(button.current.getBoundingClientRect());
        const onFinished = (): void => {
            closeMenu();
            overflowMenuCloser?.();
        };

        contextMenu = (
            <ContextMenu {...position} onFinished={onFinished} managed={false} focusLock>
                <EmojiPickerWithRecents
                    onChoose={addEmoji}
                    onFinished={onFinished}
                    room={room}
                    showCustomEmoji={showCustomEmoji}
                />
            </ContextMenu>
        );
    }

    const computedClassName = classNames("mx_EmojiButton", className, {
        mx_EmojiButton_highlight: menuDisplayed,
    });

    // TODO: replace ContextMenuTooltipButton with a unified representation of
    // the header buttons and the right panel buttons
    return (
        <>
            <CollapsibleButton
                className={computedClassName}
                onClick={openMenu}
                title={_t("common|emoji")}
                inputRef={button}
            >
                {icon ?? <ReactionIcon />}
            </CollapsibleButton>

            {contextMenu}
        </>
    );
}
