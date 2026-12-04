/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { type MatrixClient, MatrixError } from "matrix-js-sdk/src/matrix";
import { copyPlainTextToClipboard } from "@element-hq/element-web-shared-utils";

import { ArrivalSetupViewModel, toUserId } from "./ArrivalSetupViewModel";
import { OwnProfileStore } from "../../stores/OwnProfileStore";
import { editImage } from "../../components/views/dialogs/ImageCropDialog";
import { startDmOnFirstMessage } from "../../utils/direct-messages";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";

const colors = (accent: string): object => ({ accent });
const themeState = {
    groups: [
        {
            id: "aether",
            themes: [
                { id: "aether-dark", colors: colors("dark") },
                { id: "aether-light", colors: colors("light") },
            ],
        },
        { id: "discord", themes: [{ id: "discord-onyx", colors: colors("onyx") }] },
    ],
    selectedId: "aether-dark",
};
const selectTheme = vi.fn();
vi.mock("../settings/ColorThemeViewModel", () => ({
    ColorThemeViewModel: class {
        public getSnapshot = (): typeof themeState => themeState;
        public subscribe = (): (() => void) => () => {};
        public selectTheme = selectTheme;
        public dispose = vi.fn();
    },
}));

const voice = {
    snapshot: {
        devicesVisible: true,
        inputLevel: { level: -37 as number | null, open: true, threshold: null },
        audioInputs: [{ id: "mic", label: "Desk microphone" }],
        audioInputId: "mic",
        audioOutputs: [{ id: "out", label: "Headphones" }],
        audioOutputId: "out",
    },
    disposed: 0,
    setAudioInput: vi.fn(),
    setAudioOutput: vi.fn(),
    previewSound: vi.fn(),
};
vi.mock("../settings/DesktopVoiceVideoSettingsViewModel", () => ({
    DesktopVoiceVideoSettingsViewModel: class {
        public getSnapshot = (): typeof voice.snapshot => voice.snapshot;
        public subscribe = (): (() => void) => () => {};
        public setAudioInput = voice.setAudioInput;
        public setAudioOutput = voice.setAudioOutput;
        public previewSound = voice.previewSound;
        public dispose = (): void => {
            voice.disposed++;
        };
    },
}));
vi.mock("../../components/views/dialogs/ImageCropDialog", () => ({ editImage: vi.fn() }));
vi.mock("../../utils/direct-messages", () => ({
    startDmOnFirstMessage: vi.fn(),
    DirectoryMember: class {
        public constructor(public readonly result: object) {}
    },
}));
vi.mock("@element-hq/element-web-shared-utils", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    copyPlainTextToClipboard: vi.fn().mockResolvedValue(true),
}));

function makeClient(): MatrixClient {
    return {
        getSafeUserId: () => "@maya:example.org",
        getUserIdLocalpart: () => "maya",
        getDomain: () => "example.org",
        setDisplayName: vi.fn().mockResolvedValue({}),
        setAvatarUrl: vi.fn().mockResolvedValue({}),
        uploadContent: vi.fn().mockResolvedValue({ content_uri: "mxc://example.org/me" }),
        getProfileInfo: vi.fn(),
    } as unknown as MatrixClient;
}

describe("ArrivalSetupViewModel", () => {
    let client: MatrixClient;
    let onFinished: Mock<() => void>;

    beforeEach(() => {
        client = makeClient();
        onFinished = vi.fn();
        vi.spyOn(OwnProfileStore.instance, "displayName", "get").mockReturnValue(null);
        vi.spyOn(OwnProfileStore.instance, "getHttpAvatarUrl").mockReturnValue(null);
        voice.disposed = 0;
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });

    const make = (): ArrivalSetupViewModel => new ArrivalSetupViewModel({ client, onFinished });

    it("starts on the profile with the person's name and the looks on offer", () => {
        const vm = make();
        expect(vm.getSnapshot()).toMatchObject({
            step: "profile",
            userId: "@maya:example.org",
            displayName: "maya",
            theme: "aether-dark",
        });
        expect(vm.getSnapshot().themes.map((t) => [t.id, t.kind])).toEqual([
            ["aether-dark", "night"],
            ["aether-light", "day"],
            ["discord-onyx", "onyx"],
        ]);
    });

    it("saves a new name and picture before moving on", async () => {
        const picture = new File(["x"], "me.png", { type: "image/png" });
        vi.mocked(editImage).mockResolvedValue(picture);
        const createObjectURL = vi.fn(() => "blob:me");
        vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
        const vm = make();

        vm.setDisplayName("  Maya Lin ");
        await vm.chooseAvatar(picture);
        expect(vm.getSnapshot()).toMatchObject({ avatarUrl: "blob:me", avatarBusy: false });

        await vm.next();
        expect(client.setDisplayName).toHaveBeenCalledWith("Maya Lin");
        expect(client.uploadContent).toHaveBeenCalledWith(picture);
        expect(client.setAvatarUrl).toHaveBeenCalledWith("mxc://example.org/me");
        expect(vm.getSnapshot().step).toBe("look");
        vi.unstubAllGlobals();
    });

    it("leaves an unchanged profile alone, and stays when saving fails", async () => {
        const vm = make();
        await vm.next();
        expect(client.setDisplayName).not.toHaveBeenCalled();
        expect(vm.getSnapshot().step).toBe("look");

        const other = make();
        vi.mocked(client.setDisplayName).mockRejectedValue(new Error("offline"));
        other.setDisplayName("Maya");
        await other.next();
        expect(other.getSnapshot()).toMatchObject({ step: "profile", saving: false, profileError: "save_failed" });
    });

    it("applies the look chosen", () => {
        make().selectTheme("aether-light");
        expect(selectTheme).toHaveBeenCalledWith("aether-light");
    });

    it("opens the microphone only for the sound check", async () => {
        const vm = make();
        vm.skip();
        vm.skip();
        expect(vm.getSnapshot()).toMatchObject({
            step: "sound",
            microphone: { access: "granted", hearing: true, inputId: "mic", outputId: "out" },
        });
        // Halfway between quiet and loud.
        expect(vm.getSnapshot().microphone.level).toBeCloseTo(0.5);

        vm.setInput("other");
        expect(voice.setAudioInput).toHaveBeenCalledWith("other");
        vm.playTestSound();
        expect(voice.previewSound).toHaveBeenCalledWith("join");

        vm.skip();
        expect(vm.getSnapshot()).toMatchObject({ step: "people", microphone: { level: 0, hearing: false } });
        expect(voice.disposed).toBe(1);
    });

    it("says when the microphone isn't allowed", async () => {
        const vm = make();
        Object.defineProperty(navigator, "mediaDevices", {
            configurable: true,
            value: { getUserMedia: vi.fn().mockRejectedValue(new Error("denied")) },
        });
        await vm.allowMicrophone();
        expect(vm.getSnapshot().microphone.access).toBe("denied");
    });

    it("copies the person's address", async () => {
        const vm = make();
        await vm.copyAddress();
        expect(copyPlainTextToClipboard).toHaveBeenCalledWith("@maya:example.org");
        expect(vm.getSnapshot().copied).toBe(true);
    });

    it("finds someone by username and starts a conversation with them", async () => {
        vi.mocked(client.getProfileInfo).mockResolvedValue({ displayname: "Alex" });
        const vm = make();
        await vm.findPerson("alex");
        expect(client.getProfileInfo).toHaveBeenCalledWith("@alex:example.org");
        expect(vm.getSnapshot().search).toEqual({
            state: "found",
            person: { userId: "@alex:example.org", displayName: "Alex", avatarUrl: undefined },
        });

        await vm.messagePerson();
        expect(onFinished).toHaveBeenCalled();
        expect(startDmOnFirstMessage).toHaveBeenCalledWith(client, [
            expect.objectContaining({ result: expect.objectContaining({ user_id: "@alex:example.org" }) }),
        ]);
    });

    it("says when no one has that username", async () => {
        vi.mocked(client.getProfileInfo).mockRejectedValue(new MatrixError({ errcode: "M_NOT_FOUND" }, 404));
        const vm = make();
        await vm.findPerson("@nobody:example.org");
        expect(vm.getSnapshot().search).toEqual({ state: "not_found" });
        await vm.findPerson("not a name");
        expect(vm.getSnapshot().search).toEqual({ state: "not_found" });
    });

    it("joins a server from an invite and goes into the app", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch");
        const vm = make();
        vm.joinServer("not an invite");
        expect(vm.getSnapshot().inviteInvalid).toBe(true);
        expect(onFinished).not.toHaveBeenCalled();

        vm.joinServer("#friends:example.org");
        expect(dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_alias: "#friends:example.org", auto_join: true }),
        );
        expect(onFinished).toHaveBeenCalledTimes(1);
    });

    it("goes into the app after the last step", async () => {
        const vm = make();
        vm.skip();
        vm.skip();
        vm.skip();
        await vm.next();
        expect(onFinished).toHaveBeenCalledTimes(1);
    });
});

describe("toUserId", () => {
    it.each([
        ["alex", "@alex:example.org"],
        ["@alex", "@alex:example.org"],
        ["alex:other.org", "@alex:other.org"],
        [" @alex:other.org ", "@alex:other.org"],
        ["", null],
        ["two words", null],
    ])("reads %j as %j", (typed, id) => {
        expect(toUserId(typed, "example.org")).toBe(id);
    });
});
