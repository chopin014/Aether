/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type DmOngoingCallViewActions,
    type DmOngoingCallViewPerson,
    type DmOngoingCallViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { getInitialLetter } from "../../Avatar";
import { mediaFromMxc } from "../../customisations/Media";
import defaultDispatcher, { type MatrixDispatcher } from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type Call, CallEvent, ElementCall } from "../../models/Call";
import { CallStore, CallStoreEvent } from "../../stores/CallStore";

interface Props {
    client: MatrixClient;
    /** The conversation whose call is shown. */
    room: Room;
    /** Where joining navigates; the app dispatcher by default. */
    dispatcher?: MatrixDispatcher;
    /** The calls; the shared store by default. */
    callStore?: CallStore;
}

const AVATAR_SIZE = 160;

/**
 * A conversation's call as someone not in it sees it, such as after not answering it or leaving it: the people in
 * it, and joining it. Nothing is shown while this device is in the call or joining it, or while nobody is in it.
 */
export class DmOngoingCallViewModel
    extends BaseViewModel<DmOngoingCallViewSnapshot, Props>
    implements DmOngoingCallViewActions
{
    private call: Call | null = null;

    public constructor(props: Props) {
        super(props, { people: [] });
        const store = this.store;
        store.on(CallStoreEvent.Call, this.onCallChanged);
        this.disposables.track(() => store.off(CallStoreEvent.Call, this.onCallChanged));
        this.disposables.trackListener(store, CallStoreEvent.ConnectedCalls, this.update);
        this.disposables.trackListener(store, CallStoreEvent.JoiningCalls, this.update);
        this.disposables.track(() => this.watch(null));
        this.watch(store.getCall(props.room.roomId));
    }

    private get store(): CallStore {
        return this.props.callStore ?? CallStore.instance;
    }

    public joinVoice = (): void => this.join(true);

    public joinVideo = (): void => this.join(false);

    private join(voiceOnly: boolean): void {
        (this.props.dispatcher ?? defaultDispatcher).dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: this.props.room.roomId,
            view_call: true,
            skipLobby: true,
            voiceOnly,
            metricsTrigger: undefined,
        });
    }

    private readonly onCallChanged = (call: Call | null, roomId: string): void => {
        if (roomId === this.props.room.roomId) this.watch(call);
    };

    private watch(call: Call | null): void {
        this.call?.off(CallEvent.Participants, this.update);
        this.call = call;
        this.call?.on(CallEvent.Participants, this.update);
        this.update();
    }

    private readonly update = (): void => {
        if (this.isDisposed) return;
        this.snapshot.merge({ people: this.people() });
    };

    private people(): DmOngoingCallViewPerson[] {
        const call = this.call;
        if (!call) return [];
        const here = call.connected || (call instanceof ElementCall && call.joinRequested);
        if (here) return [];
        const me = this.props.client.getUserId();
        return [...call.participants.keys()]
            .filter((member) => member.userId !== me)
            .map((member) => {
                const mxc = member.getMxcAvatarUrl();
                return {
                    userId: member.userId,
                    displayName: member.name,
                    avatarUrl: mxc
                        ? (mediaFromMxc(mxc, this.props.client).getSquareThumbnailHttp(AVATAR_SIZE) ?? undefined)
                        : undefined,
                    initialLetter: getInitialLetter(member.name || member.userId) ?? "?",
                };
            })
            .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
    }
}
