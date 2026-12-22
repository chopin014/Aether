import { TimelineRenderingType } from "../contexts/RoomContext";
import { Action } from "../dispatcher/actions";
import defaultDispatcher from "../dispatcher/dispatcher";
import { type ComposerInsertPayload, ComposerType } from "../dispatcher/payloads/ComposerInsertPayload";
import { composerKeyBuffer } from "./ComposerKeyBuffer";

/**
 * Put what someone typed while the app was starting in the message box of the open room, after its draft, and the focus with it, so
 * they can go on typing.
 *
 * It is there when this returns: the next keys reach the message box directly, and must come after the text.
 *
 * @param text - What the desktop host caught. Nothing happens without any.
 */
export function insertTypedText(text: string | void): void {
    if (!text || composerKeyBuffer.insert(text)) return;
    defaultDispatcher.fire(Action.FocusSendMessageComposer, true);
    defaultDispatcher.dispatch<ComposerInsertPayload>(
        {
            action: Action.ComposerInsert,
            text,
            atEnd: true,
            timelineRenderingType: TimelineRenderingType.Room,
            // Without the type the room passes it on to the right message box, later. Nothing is being edited yet.
            composerType: ComposerType.Send,
        },
        true,
    );
}
