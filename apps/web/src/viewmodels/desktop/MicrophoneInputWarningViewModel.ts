/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type MicrophoneInputWarningProblem,
    type MicrophoneInputWarningViewSnapshot,
    type MicrophoneInputWarningViewModel as MicrophoneInputWarningViewModelInterface,
} from "@element-hq/web-shared-components";

import { CallEvent, ElementCall } from "../../models/Call";
import { type CallStore, CallStoreEvent } from "../../stores/CallStore";
import { type MicrophoneProcessor } from "../../audio/desktop/MicrophoneProcessor";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { UserTab } from "../../components/views/dialogs/UserTab";

interface Props {
    callStore: Pick<CallStore, "connectedCalls"> & {
        on: (event: CallStoreEvent.ConnectedCalls, listener: () => void) => unknown;
        off: (event: CallStoreEvent.ConnectedCalls, listener: () => void) => unknown;
    };
    /** The processor every call's microphone goes through, which reports what keeps it from being heard. */
    microphone: Pick<MicrophoneProcessor, "inputProblem" | "onInputProblem">;
}

/**
 * How long a problem must last before the warning shows. The system's mute is reported within a second, and a short
 * glitch, or a microphone unmuted a moment before its sound arrives, is not worth a warning.
 */
export const INPUT_WARNING_DELAY_MS = 2000;

/**
 * Warns the user when the call they are in cannot hear their microphone although they have not muted it, as when a
 * headset's mute switch is on or the microphone was unplugged. Others still see them unmuted.
 */
export class MicrophoneInputWarningViewModel
    extends BaseViewModel<MicrophoneInputWarningViewSnapshot, Props>
    implements MicrophoneInputWarningViewModelInterface
{
    private call?: ElementCall;
    private showTimer?: ReturnType<typeof setTimeout>;
    /** Whether the user dismissed the current problem. It warns again once the microphone has worked. */
    private dismissed = false;

    public constructor(props: Props) {
        super(props, { problem: null });
        props.callStore.on(CallStoreEvent.ConnectedCalls, this.onCallsChanged);
        this.disposables.track(() => props.callStore.off(CallStoreEvent.ConnectedCalls, this.onCallsChanged));
        this.disposables.track(props.microphone.onInputProblem(this.update));
        this.disposables.track(() => this.call?.off(CallEvent.DeviceMute, this.update));
        this.disposables.track(() => clearTimeout(this.showTimer));
        this.onCallsChanged();
    }

    private readonly onCallsChanged = (): void => {
        const call = [...this.props.callStore.connectedCalls].find(
            (connected): connected is ElementCall => connected instanceof ElementCall,
        );
        if (call === this.call) return;
        this.call?.off(CallEvent.DeviceMute, this.update);
        this.call = call;
        call?.on(CallEvent.DeviceMute, this.update);
        this.dismissed = false;
        this.update();
    };

    /** The problem to warn about now: only in a call, while the user has the microphone on. */
    private get problem(): MicrophoneInputWarningProblem | null {
        const problem = this.props.microphone.inputProblem;
        if (!problem || this.dismissed || this.call?.deviceMuteState?.audio_enabled !== true) return null;
        return problem;
    }

    private readonly update = (): void => {
        if (!this.props.microphone.inputProblem) this.dismissed = false;
        const problem = this.problem;
        if (!problem) {
            clearTimeout(this.showTimer);
            this.showTimer = undefined;
            this.snapshot.merge({ problem: null });
        } else if (this.snapshot.current.problem) {
            // Already warning: a different problem replaces it at once.
            this.snapshot.merge({ problem });
        } else {
            this.showTimer ??= setTimeout(() => {
                this.showTimer = undefined;
                this.snapshot.merge({ problem: this.problem });
            }, INPUT_WARNING_DELAY_MS);
        }
    };

    public openVoiceSettings = (): void => {
        defaultDispatcher.dispatch({ action: Action.ViewUserSettings, initialTabId: UserTab.Voice });
    };

    public dismiss = (): void => {
        this.dismissed = true;
        this.update();
    };
}
