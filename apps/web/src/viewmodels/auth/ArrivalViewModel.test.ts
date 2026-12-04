/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ArrivalViewModel, type ArrivalViewModelProps } from "./ArrivalViewModel";
import { loadArrivalSession, saveArrivalSession } from "./arrivalSession";
import { type ValidatedServerConfig } from "../../utils/ValidatedServerConfig";
import { getOAuthClientId } from "../../utils/oauth/registerClient";
import { startOAuthLogin } from "../../utils/oauth/authorize";
import SettingsStore from "../../settings/SettingsStore";
import PlatformPeg from "../../PlatformPeg";

vi.mock("../../utils/oauth/registerClient", () => ({ getOAuthClientId: vi.fn() }));
vi.mock("../../utils/oauth/authorize", () => ({ startOAuthLogin: vi.fn() }));
vi.mock("../../i18n/utils", () => ({
    getAllLanguagesWithLabels: vi.fn().mockResolvedValue([
        { value: "pt-BR", label: "Portuguese (Brazil)", labelInTargetLanguage: "português (Brasil)" },
        { value: "en", label: "English", labelInTargetLanguage: "English" },
    ]),
}));

const metadata = {
    issuer: "https://account.example.org/",
    prompt_values_supported: ["create"],
} as unknown as NonNullable<ValidatedServerConfig["delegatedAuthentication"]>;

const serverConfig = {
    hsUrl: "https://matrix.example.org",
    hsName: "example.org",
    hsNameIsDifferent: false,
    isUrl: "https://vector.im",
    isDefault: true,
    isNameResolvable: true,
    warning: "",
    delegatedAuthentication: metadata,
} as ValidatedServerConfig;

function makeVm(props: Partial<ArrivalViewModelProps> = {}): ArrivalViewModel {
    return new ArrivalViewModel({
        serverConfig,
        stage: "welcome",
        openForm: vi.fn(),
        onFinished: vi.fn(),
        ...props,
    });
}

describe("ArrivalViewModel", () => {
    beforeEach(() => {
        vi.mocked(getOAuthClientId).mockResolvedValue("client-id");
        vi.mocked(startOAuthLogin).mockResolvedValue(undefined);
        window.sessionStorage.clear();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it("starts on the welcome and registers with the sign-in service at once", () => {
        const vm = makeVm();
        expect(vm.getSnapshot()).toMatchObject({ stage: "welcome", serverName: "example.org", browserOpened: false });
        expect(getOAuthClientId).toHaveBeenCalledTimes(1);
    });

    it("lists languages by their own names, capitalised", async () => {
        const vm = makeVm();
        await vi.waitFor(() => expect(vm.getSnapshot().languages).toHaveLength(2));
        expect(vm.getSnapshot().languages).toEqual([
            { value: "en", label: "English" },
            { value: "pt-BR", label: "Português (Brasil)" },
        ]);
    });

    it("waits for the browser when someone gets started, then opens the sign-up page", async () => {
        const vm = makeVm();
        vm.getStarted();
        expect(vm.getSnapshot()).toMatchObject({ stage: "browser", intent: "create", browserOpened: false });

        await vm.openBrowser();
        expect(startOAuthLogin).toHaveBeenCalledWith(
            metadata,
            "client-id",
            serverConfig.hsUrl,
            serverConfig.isUrl,
            true,
        );
        expect(vm.getSnapshot().browserOpened).toBe(true);
        // The sky's clock is kept for the way back.
        expect(loadArrivalSession()).toEqual({ clockOrigin: vm.getSnapshot().clockOrigin, intent: "create" });
    });

    it("opens the sign-in page for someone with an account", async () => {
        const vm = makeVm();
        vm.signIn();
        await vm.openBrowser();
        expect(vi.mocked(startOAuthLogin).mock.calls[0][4]).toBe(false);
    });

    it("does nothing if the person went back before the browser opened", async () => {
        const vm = makeVm();
        vm.getStarted();
        vm.goBack();
        await vm.openBrowser();
        expect(startOAuthLogin).not.toHaveBeenCalled();
        expect(vm.getSnapshot().stage).toBe("welcome");
    });

    it("comes back to the welcome with a message when the page cannot open", async () => {
        vi.mocked(getOAuthClientId).mockRejectedValue(new Error("offline"));
        const vm = makeVm();
        vm.getStarted();
        await vm.openBrowser();
        expect(vm.getSnapshot()).toMatchObject({ stage: "welcome", browserOpened: false });
        expect(vm.getSnapshot().error).toContain("example.org");
        expect(loadArrivalSession()).toBeNull();
    });

    it("hands over to the full form when the server does not sign in through the browser", () => {
        const openForm = vi.fn();
        const vm = makeVm({ openForm, serverConfig: { ...serverConfig, delegatedAuthentication: undefined } });
        vm.getStarted();
        expect(openForm).toHaveBeenCalledWith("create");
        expect(vm.getSnapshot().stage).toBe("welcome");
    });

    it("hands over to the full form to make an account where the server does not allow it in the browser", () => {
        const openForm = vi.fn();
        const vm = makeVm({
            openForm,
            serverConfig: {
                ...serverConfig,
                delegatedAuthentication: { ...metadata, prompt_values_supported: [] } as typeof metadata,
            },
        });
        vm.getStarted();
        expect(openForm).toHaveBeenCalledWith("create");
        vm.signIn();
        expect(vm.getSnapshot().stage).toBe("browser");
    });

    it("opens the full sign-in form for another server from the welcome", () => {
        const openForm = vi.fn();
        const vm = makeVm({ openForm });
        vm.changeServer();
        expect(openForm).toHaveBeenCalledWith("signin");
    });

    it("keeps to making an account when changing server on the way to the browser", () => {
        const openForm = vi.fn();
        const vm = makeVm({ openForm });
        vm.getStarted();
        vm.changeServer();
        expect(openForm).toHaveBeenCalledWith("create");
    });

    it("forgets the trip when the person goes back", async () => {
        const vm = makeVm();
        vm.getStarted();
        await vm.openBrowser();
        vm.goBack();
        expect(vm.getSnapshot()).toMatchObject({ stage: "welcome", browserOpened: false });
        expect(loadArrivalSession()).toBeNull();
    });

    it("reloads in the new language", async () => {
        const setValue = vi.spyOn(SettingsStore, "setValue").mockResolvedValue(undefined);
        const reload = vi.fn();
        vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as ReturnType<typeof PlatformPeg.get>);
        const vm = makeVm();
        vm.setLanguage("pt-BR");
        await vi.waitFor(() => expect(reload).toHaveBeenCalled());
        expect(setValue).toHaveBeenCalledWith("language", null, expect.anything(), "pt-BR");
    });

    describe("on the way back from the browser", () => {
        it("carries on the sky and follows signing in until the person arrives", () => {
            saveArrivalSession({ clockOrigin: 1234, intent: "signin" });
            const onFinished = vi.fn();
            const vm = makeVm({ stage: "returning", clockOrigin: 1234, intent: "signin", onFinished });
            expect(vm.getSnapshot()).toMatchObject({ stage: "returning", clockOrigin: 1234, intent: "signin" });
            // Nothing to prepare: the person is already signing in.
            expect(getOAuthClientId).not.toHaveBeenCalled();

            vm.setProgress("syncing");
            expect(vm.getSnapshot().progress).toBe("syncing");

            vm.arrive("Maya");
            expect(vm.getSnapshot()).toMatchObject({ stage: "arrived", displayName: "Maya" });
            // Progress no longer applies once arrived.
            vm.setProgress("securing");
            expect(vm.getSnapshot().progress).toBe("syncing");
            vm.arrive("Someone else");
            expect(vm.getSnapshot().displayName).toBe("Maya");

            vm.leave();
            expect(vm.getSnapshot().stage).toBe("leaving");
            vm.finished();
            expect(onFinished).toHaveBeenCalled();
            expect(loadArrivalSession()).toBeNull();
        });

        it("asks the person to unlock their messages on a new device before welcoming them", () => {
            const vm = makeVm({ stage: "returning", intent: "signin" });
            vm.unlock();
            expect(vm.stage).toBe("unlock");
            // Progress belongs to signing in, which is over.
            vm.setProgress("syncing");
            expect(vm.getSnapshot().progress).toBe("signing_in");
            vm.arrive("Maya");
            expect(vm.getSnapshot()).toMatchObject({ stage: "arrived", displayName: "Maya" });
            // Unlocking only follows signing in.
            vm.unlock();
            expect(vm.stage).toBe("arrived");
        });

        it("lets a new person make Aether theirs before fading into the app", () => {
            const vm = makeVm({ stage: "returning" });
            expect(vm.intent).toBe("create");
            vm.offerSetup();
            vm.arrive("Maya");
            vm.leave();
            expect(vm.stage).toBe("setup");
            vm.leave();
            expect(vm.stage).toBe("setup");
            vm.finishSetup();
            expect(vm.stage).toBe("leaving");
        });

        it("goes back to the welcome with what went wrong", () => {
            saveArrivalSession({ clockOrigin: 1, intent: "create" });
            const vm = makeVm({ stage: "returning" });
            vm.fail("Signing in didn't finish.");
            expect(vm.getSnapshot()).toMatchObject({ stage: "welcome", error: "Signing in didn't finish." });
            expect(loadArrivalSession()).toBeNull();
        });

        it("only fades out after the welcome", () => {
            const vm = makeVm({ stage: "returning" });
            vm.leave();
            expect(vm.getSnapshot().stage).toBe("returning");
        });
    });
});
