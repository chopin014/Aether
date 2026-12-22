import { TimelineRenderingType } from "../contexts/RoomContext";
import { Action } from "../dispatcher/actions";
import defaultDispatcher from "../dispatcher/dispatcher";
import { type ComposerInsertPayload } from "../dispatcher/payloads/ComposerInsertPayload";

/**
 * Put what someone typed while the app was starting in the message box of the open room, and the focus with it, so
 * they can go on typing.
 *
 * @param text - What the desktop host caught. Nothing happens without any.
 */
export function insertTypedText(text: string | void): void {
    if (!text) return;
    defaultDispatcher.fire(Action.FocusSendMessageComposer);
    defaultDispatcher.dispatch<ComposerInsertPayload>({
        action: Action.ComposerInsert,
        text,
        timelineRenderingType: TimelineRenderingType.Room,
    });
}
