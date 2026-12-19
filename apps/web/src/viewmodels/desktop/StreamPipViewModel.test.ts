// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room, RoomEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { StreamPipViewModel } from "./StreamPipViewModel";
import { StreamWatching } from "../../utils/call/StreamWatching";
import { EngineSound } from "../../utils/call/stream-sound-mocks";
import type { ElementCall } from "../../models/Call";
import type {
    AetherMediaVolumeController,
    AetherScreenShareMediaItem,
    AetherVideoAttachmentHandle,
} from "../../components/views/voip/AetherCallPresentationTypes";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { RemotePlayViewModel } from "./RemotePlayViewModel";

const ROOM_ID = "!voice:server";
const BOB = "@bob:server";
const CAROL = "@carol:server";

/** A stream's sound, as a controller the engine just gave out. */
function sound(volume = 1): AetherMediaVolumeController {
    return new EngineSound(volume).controller();
}

function share(
    userId: string,
    name: string,
    volume: AetherMediaVolumeController | null = sound(),
    video: AetherVideoAttachmentHandle | null = { attach: vi.fn(), detach: vi.fn() },
): AetherScreenShareMediaItem {
    return {
        id: `s-${userId}`,
        userId,
        identity: `${userId}:DEVICE`,
        displayName: name,
        local: false,
        videoEnabled: true,
        audioEnabled: true,
        unencryptedWarning: false,
        encryptionStatus: "okay",
        video,
        streamAudioVolume: volume,
    };
}

describe("StreamPipViewModel", () => {
    const stage = {};
    let client: MatrixClient;
    let room: Room;
    let watching: StreamWatching;
    let call: ElementCall;
    const onStartMoving = vi.fn();
    const onResize = vi.fn();

    beforeEach(() => {
        client = stubClient();
        room = new Room(ROOM_ID, client, "@me:server");
        room.name = "General Voice";
        vi.mocked(client.getRoom).mockImplementation((id) => (id === ROOM_ID ? room : null));
        watching = new StreamWatching();
        call = { roomId: ROOM_ID, streamWatching: watching } as unknown as ElementCall;
        vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
    });

    afterEach(() => {
        watching.reset();
        vi.restoreAllMocks();
    });

    const create = (): StreamPipViewModel => new StreamPipViewModel({ client, call, onStartMoving, onResize });

    it("shows whose stream it is, in which channel, with its picture and sound", () => {
        const bob = share(BOB, "Bob", sound(0.4));
        watching.setStreams(stage, [bob]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        expect(vm.getSnapshot()).toEqual({
            streamerName: "Bob",
            avatarUrl: undefined,
            initialLetter: "B",
            channelName: "General Voice",
            video: bob.video,
            hasVolumeControl: true,
            volumePercent: 40,
            muted: false,
        });
        vm.dispose();
    });

    it("shows no picture while the stream has none, and no volume for a stream without sound", () => {
        const bob = { ...share(BOB, "Bob", null), videoEnabled: false };
        watching.setStreams(stage, [bob]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        expect(vm.getSnapshot()).toMatchObject({ video: null, hasVolumeControl: false, muted: false });
        vm.dispose();
    });

    it("follows the stream the user most recently chose to watch, and the channel's name", () => {
        watching.setStreams(stage, [share(BOB, "Bob"), share(CAROL, "Carol")]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        watching.watch(`${CAROL}:DEVICE`);
        expect(vm.getSnapshot().streamerName).toBe("Carol");

        room.name = "Gaming";
        room.emit(RoomEvent.Name, room);
        expect(vm.getSnapshot().channelName).toBe("Gaming");
        vm.dispose();
    });

    it("keeps showing a stream that ended until the window closes", () => {
        watching.setStreams(stage, [share(BOB, "Bob")]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        watching.setStreams(stage, []);
        expect(vm.getSnapshot().streamerName).toBe("Bob");
        vm.dispose();
    });

    it("stops watching, staying in the call", () => {
        watching.setStreams(stage, [share(BOB, "Bob")]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        vm.stopWatching();
        expect(watching.watchedStream).toBeNull();
        vm.dispose();
    });

    it("goes back to the call with the stream in view", () => {
        watching.setStreams(stage, [share(BOB, "Bob")]);
        watching.watch(`${BOB}:DEVICE`);
        const focus = vi.spyOn(watching, "focus");
        const vm = create();
        vm.returnToCall();
        expect(focus).toHaveBeenCalledWith(`${BOB}:DEVICE`);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith({
            action: Action.ViewRoom,
            room_id: ROOM_ID,
            view_call: true,
            metricsTrigger: "WebFloatingCallWindow",
        });
        vm.dispose();
    });

    it("sets the stream's volume, up to twice as loud, and hears a muted stream again when turned up", () => {
        const engine = new EngineSound();
        const volume = engine.controller();
        watching.setStreams(stage, [share(BOB, "Bob", volume)]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();

        vm.toggleMuted();
        expect(vm.getSnapshot().muted).toBe(true);
        expect(engine.muted).toBe(true);

        // Down to silence keeps it muted.
        vm.setVolume(0);
        expect(engine.volume).toBe(0);
        expect(vm.getSnapshot()).toMatchObject({ volumePercent: 0, muted: true });

        vm.setVolume(250);
        expect(engine.volume).toBe(2);
        expect(vm.getSnapshot()).toMatchObject({ volumePercent: 200, muted: false });
        expect(watching.isMuted(volume)).toBe(false);

        vm.toggleMuted();
        expect(vm.getSnapshot().muted).toBe(true);
        expect(engine.muted).toBe(true);
        vm.dispose();
    });

    it("plays a muted stream at the volume it is turned up to", () => {
        const engine = new EngineSound();
        watching.setStreams(stage, [share(BOB, "Bob", engine.controller())]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();

        vm.toggleMuted();
        vm.setVolume(150);
        expect(engine.volume).toBe(1.5);
        expect(vm.getSnapshot()).toMatchObject({ volumePercent: 150, muted: false });
        vm.dispose();
    });

    it("shows a game the user plays straight from its host, and the call's picture once it stops coming that way", () => {
        const bob = share(BOB, "Bob");
        watching.setStreams(stage, [bob]);
        watching.watch(`${BOB}:DEVICE`);
        let picture: MediaStream | null = null;
        const listeners = new Set<() => void>();
        const remotePlay = {
            directPictureOf: (identity: string) => (identity === `${BOB}:DEVICE` ? picture : null),
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        };
        vi.spyOn(RemotePlayViewModel, "of").mockReturnValue(remotePlay as unknown as RemotePlayViewModel);
        const vm = create();
        expect(vm.getSnapshot().video).toBe(bob.video);

        // The game's picture starts coming straight from its host, and the call stops sending its own copy.
        picture = new MediaStream();
        for (const listener of listeners) listener();
        const element = document.createElement("video");
        vm.getSnapshot().video?.attach(element);
        expect(element.srcObject).toBe(picture);
        vm.getSnapshot().video?.detach(element);
        expect(element.srcObject).toBeNull();

        // The direct connection closed: the call sends its own picture again.
        picture = null;
        const resumed = share(BOB, "Bob");
        watching.setStreams(stage, [resumed]);
        for (const listener of listeners) listener();
        expect(vm.getSnapshot().video).toBe(resumed.video);

        vm.dispose();
        expect(listeners.size).toBe(0);
    });

    it("ignores sound controls for a stream without sound", () => {
        watching.setStreams(stage, [share(BOB, "Bob", null)]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        vm.setVolume(50);
        vm.toggleMuted();
        expect(vm.getSnapshot()).toMatchObject({ volumePercent: 100, muted: false });
        vm.dispose();
    });

    it("hands dragging and resizing to the window it floats in", () => {
        watching.setStreams(stage, [share(BOB, "Bob")]);
        watching.watch(`${BOB}:DEVICE`);
        const vm = create();
        const event = {} as never;
        vm.onStartMoving(event);
        expect(onStartMoving).toHaveBeenCalledWith(event);
        vm.onResize();
        expect(onResize).toHaveBeenCalledOnce();
        vm.dispose();
    });
});
