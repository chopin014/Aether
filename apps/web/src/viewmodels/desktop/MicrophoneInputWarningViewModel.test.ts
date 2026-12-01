/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INPUT_WARNING_DELAY_MS, MicrophoneInputWarningViewModel } from "./MicrophoneInputWarningViewModel";
import { type Call, ElementCall } from "../../models/Call";
import { CallStoreEvent } from "../../stores/CallStore";
import {
    type MicrophoneInputProblem,
    type MicrophoneInputProblemListener,
} from "../../audio/desktop/MicrophoneProcessor";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { UserTab } from "../../components/views/dialogs/UserTab";

/** Stands in for the microphone processor, reporting whatever problem the test sets. */
class FakeMicrophone {
    public inputProblem: MicrophoneInputProblem | null = null;
    public readonly listeners = new Set<MicrophoneInputProblemListener>();
    public onInputProblem(listener: MicrophoneInputProblemListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    public set(problem: MicrophoneInputProblem | null): void {
        this.inputProblem = problem;
        for (const listener of this.listeners) listener(problem);
    }
}

describe("MicrophoneInputWarningViewModel", () => {
    let store: EventEmitter & { connectedCalls: Set<Call> };
    let microphone: FakeMicrophone;
    let call: ElementCall;
    let vm: MicrophoneInputWarningViewModel;

    /** Element Call reports whether the user has the microphone on. */
    const setMicrophoneOn = (on: boolean): void => call.handleDeviceMute({ audio_enabled: on, video_enabled: false });
    const connect = (): void => {
        store.connectedCalls.add(call);
        store.emit(CallStoreEvent.ConnectedCalls);
    };
    const leave = (): void => {
        store.connectedCalls.clear();
        store.emit(CallStoreEvent.ConnectedCalls);
    };

    beforeEach(() => {
        vi.useFakeTimers();
        store = Object.assign(new EventEmitter(), { connectedCalls: new Set<Call>() });
        microphone = new FakeMicrophone();
        // The real model's mute notifications, without its transport.
        call = Object.create(ElementCall.prototype) as ElementCall;
        Object.defineProperty(call, "client", { value: { getUserId: () => "@me:example.org" } });
        Object.defineProperty(call, "speakingUserIds", { value: new Set<string>(), writable: true });
        vm = new MicrophoneInputWarningViewModel({ callStore: store, microphone });
    });
    afterEach(() => {
        vm.dispose();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("warns about an unmuted microphone that the call cannot hear, once the problem lasts", () => {
        connect();
        setMicrophoneOn(true);
        microphone.set("muted");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS - 1);
        expect(vm.getSnapshot().problem).toBeNull();
        vi.advanceTimersByTime(1);
        expect(vm.getSnapshot().problem).toBe("muted");

        // Another problem replaces it at once, and the warning goes as soon as the microphone works.
        microphone.set("no_input");
        expect(vm.getSnapshot().problem).toBe("no_input");
        microphone.set(null);
        expect(vm.getSnapshot().problem).toBeNull();
    });

    it("does not warn about a short glitch", () => {
        connect();
        setMicrophoneOn(true);
        microphone.set("no_input");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS / 2);
        microphone.set(null);
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBeNull();
    });

    it("does not warn while the user has muted themselves, or outside a call", () => {
        microphone.set("no_input");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBeNull();

        connect();
        setMicrophoneOn(false);
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBeNull();

        // Unmuting gives the microphone's sound time to arrive before it warns.
        setMicrophoneOn(true);
        expect(vm.getSnapshot().problem).toBeNull();
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBe("no_input");

        setMicrophoneOn(false);
        expect(vm.getSnapshot().problem).toBeNull();
        setMicrophoneOn(true);
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        leave();
        expect(vm.getSnapshot().problem).toBeNull();
    });

    it("stays dismissed until the microphone has worked and stopped again", () => {
        connect();
        setMicrophoneOn(true);
        microphone.set("muted");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        vm.dismiss();
        expect(vm.getSnapshot().problem).toBeNull();
        microphone.set("no_input");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBeNull();

        microphone.set(null);
        microphone.set("muted");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBe("muted");
    });

    it("warns again in the next call after a dismissal", () => {
        connect();
        setMicrophoneOn(true);
        microphone.set("muted");
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        vm.dismiss();
        leave();
        connect();
        vi.advanceTimersByTime(INPUT_WARNING_DELAY_MS);
        expect(vm.getSnapshot().problem).toBe("muted");
    });

    it("opens the voice settings", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        vm.openVoiceSettings();
        expect(dispatch).toHaveBeenCalledWith({ action: Action.ViewUserSettings, initialTabId: UserTab.Voice });
    });

    it("stops listening when disposed", () => {
        connect();
        vm.dispose();
        expect(microphone.listeners.size).toBe(0);
        expect(store.listenerCount(CallStoreEvent.ConnectedCalls)).toBe(0);
    });
});
