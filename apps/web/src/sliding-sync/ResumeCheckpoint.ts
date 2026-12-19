import { type SyncUserProfile } from "matrix-js-sdk/src/matrix";

/** Increment when list definitions, extensions or room state profiles change. */
export const RESUME_SHAPE_VERSION = 1;

/** Inputs validated by the session owner before attempting a resume. */
export interface ResumeContext {
    baseUrl: string;
    sessionNonce: string;
    deviceKeyFingerprint: string;
    /** Includes the labs settings affecting required state. */
    shape: string;
    conn_id: string;
}

/** The ranges actually answered, never those queued for the next request. */
export type AnsweredLists = Record<string, { ranges: number[][]; count: number }>;

/** Only the sliding sync position is durable. Inbox delivery restarts without a since token. */
export interface ResumeCheckpoint extends ResumeContext {
    userId: string;
    deviceId: string;
    version: number;
    pos: string;
    lists: AnsweredLists;
    roomIds: string[];
    savedAt: number;
}

const listNames = ["recent", "spaces", "invites", "favourites", "dms", "untagged"];

function naturalNumber(value: number): boolean {
    return Number.isSafeInteger(value) && value >= 0;
}

/** Validate the six ordinary lists. A resumed connection may still be growing its ranges. */
export function validLists(lists: AnsweredLists, requireCoverage: boolean): boolean {
    return (
        !!lists &&
        Object.keys(lists).length === listNames.length &&
        listNames.every((name) => {
            const list = lists[name];
            if (!list || !naturalNumber(list.count) || !Array.isArray(list.ranges) || list.ranges.length !== 1)
                return false;
            const range = list.ranges[0];
            if (!Array.isArray(range) || range.length !== 2 || range[0] !== 0 || !naturalNumber(range[1])) return false;
            if (name === "recent") return range[1] === 19;
            if (name === "invites") return list.count === 0;
            return !requireCoverage || range[1] >= list.count - 1;
        })
    );
}

/** Require the same device, session and request shape, and every row in the committed base. */
export function validCheckpoint(
    value: ResumeCheckpoint | undefined,
    context: ResumeContext,
    userId: string,
    deviceId: string,
    rooms: ReadonlySet<string>,
): value is ResumeCheckpoint {
    return (
        !!value &&
        [context.baseUrl, context.sessionNonce, context.deviceKeyFingerprint, context.conn_id, context.shape].every(
            (field) => typeof field === "string" && field.length > 0,
        ) &&
        value.version === RESUME_SHAPE_VERSION &&
        value.userId === userId &&
        value.deviceId === deviceId &&
        value.baseUrl === context.baseUrl &&
        value.sessionNonce === context.sessionNonce &&
        value.deviceKeyFingerprint === context.deviceKeyFingerprint &&
        value.conn_id === context.conn_id &&
        value.shape === context.shape &&
        typeof value.pos === "string" &&
        !!value.pos &&
        naturalNumber(value.savedAt) &&
        validLists(value.lists, false) &&
        Array.isArray(value.roomIds) &&
        value.roomIds.length === rooms.size &&
        new Set(value.roomIds).size === rooms.size &&
        value.roomIds.every((id) => rooms.has(id))
    );
}

/** Manager input for an applied response. Only the manager can confirm joined-room reconciliation. */
export interface CheckpointResponse {
    pos: string;
    lists: AnsweredLists;
    reconciled: boolean;
    /** Complete profile projection when changed, keyed by user. */
    profiles?: Map<string, SyncUserProfile>;
    /** Sticky extension events outside the timeline, including those for rooms not yet loaded. */
    stickyEvents?: { unsigned?: { msc4354_sticky_duration_ttl_ms?: number } }[];
}
