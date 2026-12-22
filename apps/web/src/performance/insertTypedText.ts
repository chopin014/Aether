import { TimelineRenderingType } from "../contexts/RoomContext";
import { Action } from "../dispatcher/actions";
import defaultDispatcher from "../dispatcher/dispatcher";
import { type ActionPayload } from "../dispatcher/payloads";
import { type ComposerInsertPayload, ComposerType } from "../dispatcher/payloads/ComposerInsertPayload";
import { MatrixClientPeg } from "../MatrixClientPeg";
import { isMetaSpace } from "../stores/spaces";
import { composerKeyBuffer } from "./ComposerKeyBuffer";

/** The room that the server clicked on last opened, for what is typed after it. */
let openedByServer: { serverId: string; roomId: string } | undefined;

/** Keep `text` for the room that a server just clicked on is about to open. It is left out if that has no messages. */
function keepForOpeningRoom(serverId: string, text: string): void {
    openedByServer = undefined;
    let opened: ActionPayload | undefined;
    const token = defaultDispatcher.register((payload: ActionPayload) => {
        if (payload.action === Action.ViewRoom || payload.action === Action.ViewHomePage) opened ??= payload;
    });
    // The click has asked for the room by now, so that comes first. A server that is open already asks for none.
    setTimeout(() => {
        defaultDispatcher.unregister(token);
        if (!opened?.room_id) return;
        openedByServer = { serverId, roomId: opened.room_id };
        if (text) composerKeyBuffer.keep(opened.room_id, text);
    }, 0);
}

/**
 * Put what someone typed while the app was starting in the message box of the open room, after its draft, and the focus
 * with it, so they can go on typing.
 *
 * It is there when this returns: the next keys reach the message box directly, and must come after the text.
 *
 * @param text - What the desktop host caught. Can be empty when something is opening, with the text to come.
 * @param clickedId - The room or server it was typed for, if someone clicked on one first. It then only goes to the
 *     message box of that room, whenever that is there, or of the room that the server opens.
 * @param opening - Whether the room or server was just opened. More text for a server goes to the room it opened.
 */
export function insertTypedText(text: string, clickedId?: string, opening = false): void {
    if (clickedId) {
        const isServer = isMetaSpace(clickedId) || !!MatrixClientPeg.get()?.getRoom(clickedId)?.isSpaceRoom();
        if (isServer && opening) {
            keepForOpeningRoom(clickedId, text);
            return;
        }
        const roomOfServer = openedByServer?.serverId === clickedId ? openedByServer.roomId : undefined;
        const roomId = isServer ? roomOfServer : clickedId;
        if (roomId && text) composerKeyBuffer.keep(roomId, text);
        return;
    }
    if (composerKeyBuffer.insert(text)) return;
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
