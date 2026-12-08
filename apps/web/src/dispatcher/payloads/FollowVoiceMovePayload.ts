import { type ActionPayload } from "../payloads";
import { type Action } from "../actions";

/** Leave the user's calls and join the call of a voice channel a moderator moved them to. */
export interface FollowVoiceMovePayload extends ActionPayload {
    action: Action.FollowVoiceMove;

    /** The voice channel the user was moved to. The user has joined it. */
    room_id: string;
}
