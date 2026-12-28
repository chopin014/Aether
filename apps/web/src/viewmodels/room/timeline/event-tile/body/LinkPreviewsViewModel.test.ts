// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventStatus, type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { type LinkPreviewItem } from "@element-hq/web-shared-components";
import { createTestClient, mkEvent } from "test-utils";

import { WatchTogetherInCall } from "../../../../../activities/watch-together/WatchTogetherInCall";
import { type LinkPreview } from "../../../../../link-previews/LinkPreview";
import { LinkPreviewCache } from "../../../../../link-previews/LinkPreviewCache";
import { MissingLinkPreviews } from "../../../../../link-previews/MissingLinkPreviews";
import { LinkPictures } from "../../../../../link-previews/LinkPictures";
import { UrlPreviewApi } from "../../../../../modules/UrlPreviewApi";
import { SettingLevel } from "../../../../../settings/SettingLevel";
import SettingsStore from "../../../../../settings/SettingsStore";
import { LinkPreviewsViewModel, type LinkPreviewsViewModelProps } from "./LinkPreviewsViewModel";

const A = "https://example.org/a";
const B = "https://example.org/b";
const VIDEO = "https://youtu.be/dQw4w9WgXcQ?t=42";
const og = { "og:title": "From the homeserver", "og:type": "website", "og:url": A };

describe("LinkPreviewsViewModel", () => {
    let client: MatrixClient;
    let vm: LinkPreviewsViewModel;
    let modules: UrlPreviewApi;
    let shown: MatrixEvent;
    let device: ReturnType<typeof vi.fn<(url: string, signal?: AbortSignal) => Promise<LinkPreview | null>>>;

    const event = (content: object = {}, body = A): MatrixEvent =>
        mkEvent({
            event: true,
            type: "m.room.message",
            user: "@ann:example.org",
            room: "!room:example.org",
            content: { msgtype: "m.text", body, ...content },
        });
    const create = (props: Partial<LinkPreviewsViewModelProps> = {}, links = [A]): LinkPreviewsViewModel => {
        shown = props.mxEvent ?? event({}, links.join(" "));
        vm = new LinkPreviewsViewModel({
            client,
            mxEvent: shown,
            visible: true,
            mediaVisible: true,
            encrypted: true,
            missing: "ask",
            device,
            modulePreviews: modules,
            ...props,
        });
        vm.setContent(null, links);
        return vm;
    };
    const items = (): LinkPreviewItem[] => vm.getSnapshot().items;
    const states = (): string[] => items().map(({ state }) => state);
    /** Whether the message's buttons offer to fetch what is missing, and pressing them. */
    const offered = (): boolean => MissingLinkPreviews.instance.has(shown);
    const showMissing = (): void => MissingLinkPreviews.instance.show(shown);
    const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve));
    /** A message that is on screen, or far above it. */
    const at = (top: number): Element => {
        const element = document.createElement("div");
        document.body.append(element);
        vi.spyOn(element, "getBoundingClientRect").mockReturnValue({ top, bottom: top + 20 } as DOMRect);
        return element;
    };

    beforeEach(() => {
        localStorage.clear();
        LinkPreviewCache.instance.clear();
        client = createTestClient();
        client.getUrlPreview = vi.fn().mockResolvedValue(og);
        modules = new UrlPreviewApi();
        device = vi.fn(async () => ({ title: "Made here" }));
    });
    afterEach(() => {
        vm.dispose();
        document.body.replaceChildren();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("shows what came with the message without asking anybody", () => {
        const mxEvent = event({ "m.url_previews": [{ "matrix:matched_url": A, "og:title": "Sent" }] });
        create({ mxEvent, missing: "homeserver" });
        expect(items()).toEqual([
            expect.objectContaining({ url: A, domain: "example.org", state: "ready", title: "Sent" }),
        ]);
        expect(client.getUrlPreview).not.toHaveBeenCalled();
        expect(device).not.toHaveBeenCalled();
    });

    it("shows none when the sender wants none, or they are turned off", () => {
        create({ mxEvent: event({ "m.url_previews": [] }), missing: "homeserver" });
        expect(items()).toEqual([]);
        create({ visible: false, missing: "homeserver" });
        expect(items()).toEqual([]);
        create({ missing: "never" });
        expect(items()).toEqual([]);
        expect(client.getUrlPreview).not.toHaveBeenCalled();
    });

    describe("when the homeserver makes them", () => {
        it("asks once, and has it the next time the message is drawn", async () => {
            create({ missing: "homeserver", encrypted: false });
            expect(states()).toEqual(["loading"]);
            await settle();
            expect(items()[0]).toMatchObject({ state: "ready", title: "From the homeserver" });
            create({ missing: "homeserver", encrypted: false });
            expect(states()).toEqual(["ready"]);
            expect(client.getUrlPreview).toHaveBeenCalledOnce();
        });

        it("keeps a message in view as tall as it is", async () => {
            create({ missing: "homeserver" });
            vm.setContent(at(100), [A]);
            await settle();
            expect(items()[0]).toMatchObject({ state: "ready", compact: true });
        });

        it("shows the whole card when nobody is looking yet", async () => {
            create({ missing: "homeserver" });
            vm.setContent(at(-5000), [A]);
            await settle();
            expect(items()[0]).toMatchObject({ state: "ready", compact: false });
        });

        it("keeps the row of a link without a preview only while it can be seen", async () => {
            client.getUrlPreview = vi.fn().mockResolvedValue({});
            create({ missing: "homeserver" });
            vm.setContent(at(100), [A]);
            await settle();
            expect(states()).toEqual(["unavailable"]);
            create({ missing: "homeserver" });
            expect(items()).toEqual([]);
        });

        it("tries again another time when it could not be reached", async () => {
            client.getUrlPreview = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(og);
            create({ missing: "homeserver" });
            await settle();
            expect(items()).toEqual([]);
            create({ missing: "homeserver" });
            await settle();
            expect(states()).toEqual(["ready"]);
        });

        it("asks again in the background for one that is old", async () => {
            LinkPreviewCache.instance.set(A, { title: "Old" }, false);
            const now = Date.now();
            vi.spyOn(Date, "now").mockReturnValue(now + 13 * 60 * 60 * 1000);
            create({ missing: "homeserver" });
            expect(items()[0].title).toBe("Old");
            await settle();
            expect(items()[0].title).toBe("Old");
            expect(LinkPreviewCache.instance.get(A)?.preview?.title).toBe("From the homeserver");
        });

        it("remembers nothing that arrives once it is gone", async () => {
            LinkPreviewCache.instance.set(A, { title: "Old" }, false);
            const now = Date.now();
            vi.spyOn(Date, "now").mockReturnValue(now + 13 * 60 * 60 * 1000);
            create({ missing: "homeserver" }, [A, B]);
            vm.dispose();
            LinkPreviewCache.instance.clear();
            await settle();
            expect(client.getUrlPreview).toHaveBeenCalledTimes(2);
            expect(LinkPreviewCache.instance.get(A)).toBeUndefined();
            expect(LinkPreviewCache.instance.get(B)).toBeUndefined();
        });
    });

    describe("in an encrypted conversation", () => {
        it("asks the person first, then the site, never the homeserver", async () => {
            create();
            expect(states()).toEqual([]);
            expect(offered()).toBe(true);
            expect(device).not.toHaveBeenCalled();
            showMissing();
            expect(states()).toEqual(["loading"]);
            expect(offered()).toBe(false);
            await settle();
            expect(items()[0]).toMatchObject({ state: "ready", title: "Made here", compact: false });
            expect(client.getUrlPreview).not.toHaveBeenCalled();
        });

        it("does not write the link to disk", async () => {
            const set = vi.spyOn(LinkPreviewCache.instance, "set");
            create({ missing: "device" });
            await settle();
            expect(set).toHaveBeenCalledWith(A, expect.anything(), false);
        });

        it("asks the homeserver when the person wants that and there is no other way", async () => {
            create({ device: undefined, missing: "device" });
            expect(offered()).toBe(true);
            expect(client.getUrlPreview).not.toHaveBeenCalled();
            showMissing();
            await settle();
            expect(client.getUrlPreview).toHaveBeenCalledOnce();
            expect(vm.getSnapshot().offerAlways).toBe(false);
        });

        it("does not get a known preview's picture from the homeserver by itself", () => {
            LinkPreviewCache.instance.set(A, { title: "T", image: { mxc: "mxc://a/b", width: 1, height: 1 } }, false);
            create();
            expect(states()).toEqual([]);
            expect(offered()).toBe(true);
        });

        it("does not get a picture that came openly, unless the homeserver may know the link", () => {
            const picture = { "matrix:matched_url": A, "og:image": "mxc://a/b" };
            const mxEvent = event({ "m.url_previews": [{ ...picture, "og:title": "Sent" }] });
            for (const missing of ["ask", "device", "never"] as const) {
                create({ mxEvent, missing });
                expect(items()[0]).toMatchObject({ state: "ready", title: "Sent", picture: undefined });
            }
            vm.setProps({ missing: "homeserver" });
            expect(items()[0].picture!.src).toBeTruthy();
            vm.setProps({ missing: "ask" });
            expect(items()[0].picture).toBeUndefined();
            create({ mxEvent, encrypted: false, missing: "never" });
            expect(items()[0].picture!.src).toBeTruthy();
            // With nothing else to it, it is like a link without a preview.
            create({ mxEvent: event({ "m.url_previews": [picture] }) });
            expect(states()).toEqual([]);
            expect(offered()).toBe(true);
        });

        it("offers to always show them, once", async () => {
            const set = vi.spyOn(SettingsStore, "setValue").mockResolvedValue();
            create();
            showMissing();
            await settle();
            expect(vm.getSnapshot().offerAlways).toBe(true);
            vm.answerAlways(true);
            expect(vm.getSnapshot().offerAlways).toBe(false);
            const room = "!room:example.org";
            expect(set).toHaveBeenCalledWith("linkPreviewsAlwaysAnswered", room, SettingLevel.ROOM_DEVICE, true);
            expect(set).toHaveBeenCalledWith("encryptedLinkPreviews", room, SettingLevel.ROOM_DEVICE, "device");
        });

        it("keeps asking when that is what the person wants", async () => {
            const set = vi.spyOn(SettingsStore, "setValue").mockResolvedValue();
            create();
            showMissing();
            await settle();
            vm.answerAlways(false);
            expect(set).toHaveBeenCalledOnce();
        });

        it("can stop looking", () => {
            device.mockReturnValue(new Promise(() => {}));
            create();
            vm.cancel(A);
            showMissing();
            vm.cancel(A);
            expect(states()).toEqual([]);
            expect(device.mock.lastCall![1]!.aborted).toBe(true);
            showMissing();
            expect(states()).toEqual(["loading"]);
            expect(device).toHaveBeenCalledTimes(2);
        });

        it("shows the links that have a preview, and does not count the others", async () => {
            const [C, D] = ["https://example.org/c", "https://example.org/d"];
            const sent = [A, C].map((url) => ({ "matrix:matched_url": url, "og:title": "Sent" }));
            const bare = [B, D].map((url) => ({ "matrix:matched_url": url }));
            create({
                mxEvent: event({ "m.url_previews": [sent[0], bare[0], sent[1], bare[1]] }, [A, B, C, D].join(" ")),
            });
            expect(items().map(({ url }) => url)).toEqual([A, C]);
            expect(vm.getSnapshot().hiddenCount).toBe(0);
            showMissing();
            // Only what is shown is looked up, and the last ones when they are.
            expect(items().map(({ url }) => url)).toEqual([A, B]);
            expect(vm.getSnapshot().hiddenCount).toBe(2);
            expect(device.mock.calls.map(([url]) => url)).toEqual([B]);
            vm.toggleAll();
            expect(device.mock.calls.map(([url]) => url)).toEqual([B, D]);
            await settle();
            expect(states()).toEqual(["ready", "ready", "ready", "ready"]);
        });

        it("asks again for a link that an edit brings", async () => {
            create();
            showMissing();
            await settle();
            vm.setContent(null, [A, B]);
            expect(items().map(({ url }) => url)).toEqual([A]);
            expect(offered()).toBe(true);
            expect(device).toHaveBeenCalledOnce();
        });

        it("offers nothing once the message is gone, or when previews are never shown", () => {
            create();
            expect(offered()).toBe(true);
            vm.dispose();
            expect(offered()).toBe(false);
            create({ missing: "never" });
            expect(offered()).toBe(false);
            create({ visible: false });
            expect(offered()).toBe(false);
        });

        it("starts over when the choice changes", async () => {
            create();
            vm.setProps({ missing: "device" });
            expect(states()).toEqual(["loading"]);
            await settle();
            expect(states()).toEqual(["ready"]);
            vm.setProps({ missing: "ask" });
            expect(states()).toEqual(["ready"]);
        });

        it("waits for the preview of a message that is being sent", () => {
            const mxEvent = event({ "m.url_previews": [{ "matrix:matched_url": A }] });
            mxEvent.setStatus(EventStatus.SENDING);
            create({ mxEvent });
            expect(states()).toEqual(["loading"]);
            expect(device).not.toHaveBeenCalled();
        });
    });

    it("shows the preview that an edit brings", () => {
        create();
        const entry = { "matrix:matched_url": A, "og:title": "Edited" };
        vm.setProps({ mxEvent: event({ "m.url_previews": [entry] }) });
        expect(items()[0]).toMatchObject({ state: "ready", title: "Edited" });
    });

    it("shows two links, and the others when asked to", () => {
        create({ missing: "device" }, [A, B, "https://example.org/c", "https://example.org/d"]);
        expect(vm.getSnapshot()).toMatchObject({ hiddenCount: 2, expanded: false });
        expect(items()).toHaveLength(2);
        vm.toggleAll();
        expect(vm.getSnapshot()).toMatchObject({ hiddenCount: 0, expanded: true });
        expect(items()).toHaveLength(4);
        vm.toggleAll();
        expect(items()).toHaveLength(2);
    });

    it("lets a module make the previews of its links", async () => {
        const getPreview = vi.fn(async () => ({ title: "From a module" }));
        vi.spyOn(modules, "handles").mockReturnValue(true);
        vi.spyOn(modules, "getPreview").mockImplementation(getPreview as never);
        const mxEvent = event();
        create({ mxEvent });
        await settle();
        expect(items()[0]).toMatchObject({ state: "ready", title: "From a module" });
        create({ mxEvent });
        expect(states()).toEqual(["ready"]);
        expect(getPreview).toHaveBeenCalledOnce();
    });

    it("shows an encrypted picture once it is decrypted, and none when media is hidden", async () => {
        const load = vi.spyOn(LinkPictures.instance, "load").mockImplementation(async (file) => {
            return LinkPictures.instance.add(file.url, new Blob(["x"]));
        });
        const file = { url: "mxc://a/b", key: { k: "k" }, iv: "", hashes: {}, v: "v2" };
        const entry = { "matrix:matched_url": A, "og:title": "T", "matrix:image:encrypted": file };
        const mxEvent = event({ "m.url_previews": [entry] });
        create({ mxEvent, mediaVisible: false });
        expect(items()[0].picture).toMatchObject({ src: undefined, width: 48 });
        expect(load).not.toHaveBeenCalled();
        vm.setProps({ mediaVisible: true });
        await settle();
        expect(items()[0].picture!.src).toMatch(/^blob:/);
    });

    describe("videos", () => {
        const entry = { "matrix:matched_url": VIDEO, "og:title": "A video", "og:type": "video.other" };
        let mxEvent: MatrixEvent;
        beforeEach(() => {
            mxEvent = event({ "m.url_previews": [entry] }, VIDEO);
        });

        it("asks YouTube for nothing until the video is started", () => {
            create({ mxEvent });
            expect(items()[0]).toMatchObject({ video: true, playable: true, player: undefined });
            vm.play(VIDEO);
            expect(items()[0].player).toBe(
                "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1&rel=0&start=42",
            );
        });

        it("plays the video of a post, and only opens a post without one", () => {
            const url = "https://x.com/SpaceX/status/1845442658397049011";
            const post = { "matrix:matched_url": url, "og:title": "SpaceX (@SpaceX)" };
            create({ mxEvent: event({ "m.url_previews": [{ ...post, "og:type": "video.other" }] }, url) });
            expect(items()[0]).toMatchObject({ post: true, video: true, playable: true, drawnPlay: true });
            vm.play(url);
            expect(items()[0].player).toContain(
                "https://platform.twitter.com/embed/Tweet.html?id=1845442658397049011&",
            );
            create({ mxEvent: event({ "m.url_previews": [post] }, url) });
            expect(items()[0]).toMatchObject({ post: true, playable: undefined });
        });

        it("can be shown in a call, only while in one", async () => {
            let inCall = false;
            let changed = (): void => {};
            const stop = vi.fn();
            const watch = WatchTogetherInCall.instance;
            vi.spyOn(watch, "linkFor").mockImplementation((url) => (inCall ? url : undefined));
            vi.spyOn(watch, "subscribe").mockImplementation((listener) => {
                changed = listener;
                return stop;
            });
            const show = vi.spyOn(watch, "show").mockResolvedValue(true);

            create({ mxEvent });
            expect(items()[0].watchTogether).toBeUndefined();
            await vm.watchTogether(VIDEO);
            expect(show).not.toHaveBeenCalled();

            inCall = true;
            changed();
            expect(items()[0].watchTogether).toBe("offer");

            vi.useFakeTimers();
            const adding = vm.watchTogether(VIDEO);
            void vm.watchTogether(VIDEO);
            expect(items()[0].watchTogether).toBe("adding");
            await adding;
            expect(show).toHaveBeenCalledOnce();
            expect(items()[0].watchTogether).toBe("added");
            vi.advanceTimersByTime(3000);
            expect(items()[0].watchTogether).toBe("offer");

            show.mockRejectedValue(new Error("No"));
            await vm.watchTogether(VIDEO);
            expect(items()[0].watchTogether).toBe("failed");

            vm.dispose();
            expect(stop).toHaveBeenCalled();
            vi.advanceTimersByTime(3000);
        });

        it("does not listen to calls for links that are nothing to watch", () => {
            const subscribe = vi.spyOn(WatchTogetherInCall.instance, "subscribe");
            create();
            expect(subscribe).not.toHaveBeenCalled();
        });
    });
});
