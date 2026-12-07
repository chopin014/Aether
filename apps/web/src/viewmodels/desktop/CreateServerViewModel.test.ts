/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { CreateServerViewModel, previewDiscordImport } from "./CreateServerViewModel";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { OwnProfileStore } from "../../stores/OwnProfileStore";
import { showServerNotListedToast } from "../../toasts/ServerNotListedToast";
import { type createServer as defaultCreateServer } from "../../utils/servers/createServer";
import { type loadDiscordTemplate } from "../../utils/servers/discord/loadDiscordTemplate";
import {
    type continueDiscordImport,
    type DiscordImportProgress,
    type startDiscordImport,
} from "../../utils/servers/discord/discordImport";
import { type DiscordTemplate } from "../../utils/servers/discord/DiscordTemplate";
import { type DiscordImportPlan, type PlannedChannel } from "../../utils/servers/discord/discordImportPlan";

const TEMPLATE: DiscordTemplate = {
    code: "abc",
    name: "Gaming Hangout",
    roles: [
        { id: "0", name: "@everyone", permissions: String(1 << 10), raw: {} },
        { id: "1", name: "Mods", permissions: "8", raw: {} },
    ],
    channels: [
        { id: "1", type: 4, name: "Text", position: 0 },
        { id: "2", type: 0, name: "general", position: 0, parentId: "1" },
        { id: "3", type: 5, name: "news", position: 1, parentId: "1" },
        { id: "4", type: 13, name: "Town hall", position: 0, rateLimitPerUser: 0 },
    ].map((channel) => ({ overwrites: [], nsfw: false, rateLimitPerUser: 0, ...channel })),
};

vi.mock("../../toasts/ServerNotListedToast", () => ({ showServerNotListedToast: vi.fn() }));

describe("CreateServerViewModel", () => {
    let client: MatrixClient;
    let createServer: Mock<typeof defaultCreateServer>;
    const spaceStore = { setActiveSpace: vi.fn() };
    const onFinished = vi.fn();

    const make = (canChooseAudience = true): CreateServerViewModel =>
        new CreateServerViewModel({ client, onFinished, canChooseAudience, createServer, spaceStore });

    beforeEach(() => {
        client = {
            getUserIdLocalpart: () => "alice",
            isVersionSupported: vi.fn().mockResolvedValue(false),
            doesServerSupportUnstableFeature: vi.fn().mockResolvedValue(true),
        } as unknown as MatrixClient;
        createServer = vi
            .fn<typeof defaultCreateServer>()
            .mockResolvedValue({ spaceId: "!s:x", textChannelId: "!t:x", voiceChannelId: "!v:x" });
        vi.spyOn(OwnProfileStore.instance, "displayName", "get").mockReturnValue("Alice");
        vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        URL.createObjectURL = vi.fn((file: Blob) => `blob:${(file as File).name}`);
        URL.revokeObjectURL = vi.fn();
    });
    afterEach(() => vi.restoreAllMocks());

    it("starts on the first screen with a name made from the user's", async () => {
        const vm = make();
        expect(vm.getSnapshot()).toMatchObject({ step: "start", name: "Alice's server", audience: "friends" });
        await vi.waitFor(() => expect(vm.getSnapshot().canExplore).toBe(true));
    });

    it("falls back to the user ID's localpart for the default name", () => {
        vi.spyOn(OwnProfileStore.instance, "displayName", "get").mockReturnValue(null);
        expect(make().getSnapshot().name).toBe("alice's server");
    });

    it("walks create → audience → customise and back", () => {
        const vm = make();
        vm.startCreate();
        expect(vm.getSnapshot().step).toBe("audience");
        vm.chooseAudience("community");
        expect(vm.getSnapshot()).toMatchObject({ step: "customise", audience: "community" });
        vm.back();
        expect(vm.getSnapshot().step).toBe("audience");
        vm.back();
        expect(vm.getSnapshot().step).toBe("start");
    });

    it("skips the audience question when community servers are not allowed", () => {
        const vm = make(false);
        vm.startCreate();
        expect(vm.getSnapshot().step).toBe("customise");
        vm.back();
        expect(vm.getSnapshot().step).toBe("start");
    });

    it("previews the icon and frees replaced previews", () => {
        const vm = make();
        vm.setAvatar(new File(["a"], "a.png"));
        expect(vm.getSnapshot().avatarUrl).toBe("blob:a.png");
        vm.setAvatar(new File(["b"], "b.png"));
        expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:a.png");
        vm.dispose();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:b.png");
    });

    it("creates the server, switches to it and opens its text channel", async () => {
        const vm = make();
        const avatar = new File(["a"], "a.png");
        vm.setAvatar(avatar);
        vm.chooseAudience("community");
        vm.setName("  Club  ");
        createServer.mockImplementation(async (_client, _opts, onStep) => {
            onStep?.("channels");
            expect(vm.getSnapshot()).toMatchObject({ busy: true, progress: "Setting up channels…" });
            return { spaceId: "!s:x", textChannelId: "!t:x", voiceChannelId: "!v:x" };
        });

        await vm.create();

        expect(createServer).toHaveBeenCalledWith(
            client,
            { name: "Club", audience: "community", avatar },
            expect.any(Function),
        );
        expect(spaceStore.setActiveSpace).toHaveBeenCalledWith("!s:x", false);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_id: "!t:x" }),
        );
        expect(onFinished).toHaveBeenCalled();
    });

    it("does nothing without a name and reports failures", async () => {
        const vm = make();
        vm.setName("   ");
        await vm.create();
        expect(createServer).not.toHaveBeenCalled();

        vm.setName("Club");
        createServer.mockRejectedValue(new Error("nope"));
        await vm.create();
        expect(vm.getSnapshot()).toMatchObject({
            busy: false,
            error: "Your server could not be created. Check your connection and try again.",
        });
    });

    it("joins a typed invite through the room view", () => {
        const vm = make();
        vm.startJoin();
        vm.setJoinAddress("nonsense");
        vm.join();
        expect(vm.getSnapshot().error).toMatch(/doesn't look right/);
        expect(onFinished).not.toHaveBeenCalled();

        vm.setJoinAddress("#aether:matrix.org");
        expect(vm.getSnapshot().error).toBeUndefined();
        vm.join();
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({
                action: Action.ViewRoom,
                room_alias: "#aether:matrix.org",
                via_servers: [],
                auto_join: true,
            }),
        );
        expect(onFinished).toHaveBeenCalled();
    });

    it("opens Discover on public servers", () => {
        make().explore();
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith({ action: Action.ViewDiscover, section: "spaces" });
    });

    it("tells the owner when the homeserver would not list a community server", async () => {
        createServer.mockResolvedValue({
            spaceId: "!s:x",
            textChannelId: "!t:x",
            voiceChannelId: "!v:x",
            listing: "refused",
        });
        const vm = make();
        vm.setName(" Club ");
        await vm.create();
        expect(showServerNotListedToast).toHaveBeenCalledWith(client, "!s:x", "Club");
    });

    it("stays quiet when the server was listed", async () => {
        createServer.mockResolvedValue({
            spaceId: "!s:x",
            textChannelId: "!t:x",
            voiceChannelId: "!v:x",
            listing: "listed",
        });
        await make().create();
        expect(showServerNotListedToast).not.toHaveBeenCalled();
    });

    describe("importing from Discord", () => {
        let loadTemplate: Mock<typeof loadDiscordTemplate>;
        let startImport: Mock<typeof startDiscordImport>;
        let continueImport: Mock<typeof continueDiscordImport>;
        const space = { roomId: "!s:x" } as Room;

        const makeImporting = (canChooseAudience = true, resumeImport?: Room): CreateServerViewModel =>
            new CreateServerViewModel({
                client,
                onFinished,
                canChooseAudience,
                spaceStore,
                loadTemplate,
                startImport,
                continueImport,
                resumeImport,
            });

        const preview = async (vm: CreateServerViewModel): Promise<void> => {
            vm.startImport();
            vm.setImportLink("https://discord.new/abc");
            await vm.loadImport();
        };

        beforeEach(() => {
            loadTemplate = vi.fn<typeof loadDiscordTemplate>().mockResolvedValue({ template: TEMPLATE });
            startImport = vi.fn<typeof startDiscordImport>().mockResolvedValue({
                spaceId: "!s:x",
                firstTextChannelId: "!general:x",
            });
            continueImport = vi.fn<typeof continueDiscordImport>().mockResolvedValue({ spaceId: "!s:x" });
            (client as unknown as { getRoom: (id: string) => Room | null }).getRoom = (id) =>
                id === "!s:x" ? space : null;
            onFinished.mockClear();
        });

        it("walks from the link to a preview of the server", async () => {
            const vm = makeImporting();
            vm.startImport();
            expect(vm.getSnapshot().step).toBe("import");
            vm.setImportLink("https://discord.gg/abc");
            await vm.loadImport();
            expect(vm.getSnapshot().error).toMatch(/doesn't look like a Discord template link/);
            expect(loadTemplate).not.toHaveBeenCalled();

            vm.setImportLink("https://discord.new/abc");
            expect(vm.getSnapshot().error).toBeUndefined();
            const loading = vm.loadImport();
            expect(vm.getSnapshot()).toMatchObject({ busy: true, progress: "Loading the template…" });
            await loading;

            expect(loadTemplate).toHaveBeenCalledWith("abc");
            expect(vm.getSnapshot()).toMatchObject({ step: "importPreview", busy: false, name: "Gaming Hangout" });
            expect(vm.getSnapshot().importPreview).toMatchObject({
                channelCount: 3,
                roleCount: 1,
                categories: [
                    { key: "", channels: [{ name: "Town hall", kind: "voice", convertedFrom: "Stage" }] },
                    {
                        key: "1",
                        name: "Text",
                        channels: [
                            { name: "general", kind: "text", readOnly: true },
                            { name: "news", kind: "text", readOnly: true, convertedFrom: "Announcement" },
                        ],
                    },
                ],
            });

            vm.back();
            expect(vm.getSnapshot().step).toBe("import");
            vm.back();
            expect(vm.getSnapshot().step).toBe("start");
        });

        it.each([
            ["not_found", /doesn't know this template/],
            ["rate_limited", /Discord is busy/],
            ["failed", /couldn't be loaded/],
        ] as const)("explains a %s template", async (failure, message) => {
            loadTemplate.mockResolvedValue({ failure });
            const vm = makeImporting();
            await preview(vm);
            expect(vm.getSnapshot()).toMatchObject({
                step: "import",
                busy: false,
                error: expect.stringMatching(message),
            });
        });

        it("refuses a template too large to record before creating anything", async () => {
            const channels = Array.from({ length: 1000 }, (_, i) => ({
                id: String(i + 10),
                type: 0,
                name: "n".repeat(100),
                position: i,
                overwrites: [],
                nsfw: false,
                rateLimitPerUser: 0,
            }));
            loadTemplate.mockResolvedValue({ template: { ...TEMPLATE, channels } });
            const vm = makeImporting();
            await preview(vm);
            expect(vm.getSnapshot()).toMatchObject({
                step: "import",
                error: expect.stringMatching(/too many channels/),
            });
        });

        it("creates the server, showing progress, then opens its first text channel", async () => {
            const vm = makeImporting();
            await preview(vm);
            vm.setName("  My hangout ");
            vm.setAudience("community");
            startImport.mockImplementation(async (_client, plan, _options, onProgress) => {
                expect(vm.getSnapshot()).toMatchObject({ step: "importing", busy: true, importTotal: 3 });
                onProgress({ creatingServer: true, done: 0, total: 3 });
                expect(vm.getSnapshot().progress).toBe("Creating your server…");
                onProgress({ creatingServer: false, done: 1, total: 3, channel: "general", spaceId: "!s:x" });
                expect(vm.getSnapshot()).toMatchObject({
                    importDone: 1,
                    progress: "Creating channel 2 of 3: general",
                });
                onProgress({ creatingServer: false, done: 3, total: 3, spaceId: "!s:x" });
                expect(vm.getSnapshot().progress).toBe("Finishing up…");
                return { spaceId: "!s:x", firstTextChannelId: "!general:x" };
            });

            await vm.runImport();

            expect(startImport).toHaveBeenCalledWith(
                client,
                expect.objectContaining({ code: "abc" }),
                { name: "My hangout", audience: "community" },
                expect.any(Function),
                expect.any(AbortSignal),
            );
            expect(spaceStore.setActiveSpace).toHaveBeenCalledWith("!s:x", false);
            expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
                expect.objectContaining({ action: Action.ViewRoom, room_id: "!general:x" }),
            );
            expect(onFinished).toHaveBeenCalled();
        });

        it("keeps a friends server when community servers are not allowed", async () => {
            const vm = makeImporting(false);
            await preview(vm);
            vm.setAudience("community");
            expect(vm.getSnapshot().audience).toBe("friends");
            await vm.runImport();
            expect(startImport.mock.calls[0][2]).toEqual({ name: "Gaming Hangout", audience: "friends" });
        });

        it("counts down while the homeserver asks to slow down", async () => {
            vi.useFakeTimers();
            try {
                const vm = makeImporting();
                await preview(vm);
                let report!: (progress: DiscordImportProgress) => void;
                startImport.mockImplementation(
                    (_client, _plan, _options, onProgress) =>
                        new Promise(() => {
                            report = onProgress;
                        }),
                );
                void vm.runImport();
                report({ creatingServer: false, done: 4, total: 9, channel: "a", waitingUntil: Date.now() + 8000 });
                expect(vm.getSnapshot().progress).toBe("Your homeserver asked to slow down. Continuing in 8 seconds…");
                vi.advanceTimersByTime(7000);
                expect(vm.getSnapshot().progress).toBe("Your homeserver asked to slow down. Continuing in 1 second…");
                report({ creatingServer: false, done: 4, total: 9, channel: "a" });
                vi.advanceTimersByTime(5000);
                expect(vm.getSnapshot().progress).toBe("Creating channel 5 of 9: a");
                vm.dispose();
            } finally {
                vi.useRealTimers();
            }
        });

        it("offers to carry on after a failure, in the server already created", async () => {
            const vm = makeImporting();
            await preview(vm);
            startImport.mockImplementation(async (_client, _plan, _options, onProgress) => {
                onProgress({ creatingServer: false, done: 2, total: 3, channel: "news", spaceId: "!s:x" });
                throw new Error("connection lost");
            });
            await vm.runImport();
            expect(vm.getSnapshot()).toMatchObject({
                step: "importing",
                busy: false,
                canRetryImport: true,
                importDone: 2,
                error: expect.stringMatching(/stopped before it finished/),
            });
            expect(onFinished).not.toHaveBeenCalled();
            vm.back();
            expect(vm.getSnapshot().step).toBe("importing");

            await vm.retryImport();
            expect(continueImport).toHaveBeenCalledWith(client, space, expect.any(Function), expect.any(AbortSignal));
            expect(startImport).toHaveBeenCalledOnce();
            // Without a text channel, the server itself opens.
            expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
                expect.objectContaining({ action: Action.ViewRoom, room_id: "!s:x" }),
            );
            expect(onFinished).toHaveBeenCalled();
        });

        it("starts again when the server itself was never created", async () => {
            const vm = makeImporting();
            await preview(vm);
            startImport.mockRejectedValueOnce(new Error("refused"));
            await vm.runImport();
            await vm.retryImport();
            expect(startImport).toHaveBeenCalledTimes(2);
            expect(continueImport).not.toHaveBeenCalled();
        });

        it("finishes a stopped import when opened for one", async () => {
            const vm = makeImporting(true, space);
            expect(vm.getSnapshot()).toMatchObject({ step: "importing", busy: true });
            await vi.waitFor(() => expect(onFinished).toHaveBeenCalled());
            expect(continueImport).toHaveBeenCalledWith(client, space, expect.any(Function), expect.any(AbortSignal));
        });

        it("pauses the import when the flow closes", async () => {
            const vm = makeImporting();
            await preview(vm);
            let signal!: AbortSignal;
            startImport.mockImplementation(async (_client, _plan, _options, _onProgress, abort) => {
                signal = abort!;
                return new Promise((_resolve, reject) => abort!.addEventListener("abort", () => reject(abort!.reason)));
            });
            const running = vm.runImport();
            vm.dispose();
            await running;
            expect(signal.aborted).toBe(true);
            expect(onFinished).not.toHaveBeenCalled();
        });
    });

    describe("previewDiscordImport", () => {
        const channel = (overrides: Partial<PlannedChannel>): PlannedChannel => ({
            key: "1",
            name: "a",
            kind: "text",
            source: "text",
            category: null,
            rank: "V",
            private: false,
            readOnly: false,
            ...overrides,
        });
        const plan = (overrides: Partial<DiscordImportPlan>): DiscordImportPlan => ({
            code: "abc",
            name: "Club",
            categories: [],
            channels: [],
            roles: [],
            skipped: { slowMode: 0, ageRestricted: 0, userLimit: 0, bitrate: 0, unsupported: 0 },
            ...overrides,
        });

        it("says how channels change", () => {
            const { changes } = previewDiscordImport(
                plan({
                    channels: [
                        channel({ source: "announcement", readOnly: true }),
                        channel({ source: "announcement", readOnly: true }),
                        channel({ source: "forum" }),
                        channel({ source: "media" }),
                        channel({ source: "stage", kind: "voice" }),
                        channel({ readOnly: true }),
                        channel({ private: true }),
                    ],
                }),
            );
            expect(changes).toEqual([
                "2 announcement channels become text channels where only moderators post.",
                "2 forum or media channels become text channels.",
                "1 stage channel becomes a voice channel.",
                "1 channel where @everyone couldn't send messages lets only moderators post.",
                "1 private channel becomes invite only. Invite people to it yourself.",
            ]);
        });

        it("says what is not imported", () => {
            const basics = previewDiscordImport(plan({})).notImported;
            expect(basics).toHaveLength(4);
            expect(basics[2]).toMatch(/^Permissions beyond/);

            const { notImported, roleCount, categories } = previewDiscordImport(
                plan({
                    roles: [
                        { id: "0", name: "@everyone", permissions: "0", raw: {} },
                        { id: "5", name: "Admin", permissions: "8", raw: {} },
                    ],
                    categories: [{ key: "1", name: "Empty", rank: "V" }],
                    skipped: { slowMode: 2, ageRestricted: 1, userLimit: 3, bitrate: 1, unsupported: 4 },
                }),
            );
            expect(roleCount).toBe(1);
            expect(categories).toEqual([{ key: "1", name: "Empty", channels: [] }]);
            expect(notImported.slice(2)).toEqual([
                "Roles and their permissions: Aether has no roles yet, so they are saved with the server for later.",
                "Server settings such as verification level, the AFK channel and system messages.",
                "Slow mode on 2 channels.",
                "The age-restricted label on 1 channel.",
                "User limits on 3 voice channels.",
                "Custom audio quality on 1 voice channel.",
                "4 channels of kinds Aether doesn't have, such as threads.",
            ]);
        });
    });
});
