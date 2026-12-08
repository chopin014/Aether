import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
    DEFAULT_STREAM_SETTINGS,
    GuestStream,
    HostStream,
    sendableCodecs,
    STREAM_FPS,
    StreamEvent,
    streamBitrate,
} from "./RemotePlayStream";

const OPTIONS = { iceServers: [] };

/** A moving picture to share, as a game would be. */
function shareCanvas(): { track: MediaStreamTrack; stop: () => void } {
    const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
    const g = canvas.getContext("2d")!;
    let n = 0;
    const timer = setInterval(() => {
        g.fillStyle = `hsl(${(n += 9) % 360} 70% 50%)`;
        g.fillRect(0, 0, 640, 360);
    }, 16);
    const track = canvas.captureStream(STREAM_FPS).getVideoTracks()[0];
    const stop = (): void => {
        clearInterval(timer);
        track.stop();
    };
    return { track, stop };
}

/** A tone to share as the game's sound. */
async function shareSound(): Promise<{ track: MediaStreamTrack; stop: () => void }> {
    // The browser makes no sound before someone has used the page.
    const button = document.body.appendChild(document.createElement("button"));
    await userEvent.click(button);
    button.remove();
    const context = new AudioContext();
    await context.resume();
    const tone = context.createOscillator();
    const out = context.createMediaStreamDestination();
    tone.connect(out);
    tone.start();
    const track = out.stream.getAudioTracks()[0];
    const stop = (): void => {
        track.stop();
        void context.close();
    };
    return { track, stop };
}

/** Peer connections made by a test, to look into. */
function recordPeers(list: RTCPeerConnection[]): (config: RTCConfiguration) => RTCPeerConnection {
    return (config) => {
        const pc = new RTCPeerConnection(config);
        list.push(pc);
        return pc;
    };
}

async function connect(track: MediaStreamTrack): Promise<{ host: HostStream; guest: GuestStream }> {
    const offered = await HostStream.offer([track], OPTIONS);
    const answered = await GuestStream.answer(offered.sdp, OPTIONS);
    await offered.stream.accept(answered.sdp);
    return { host: offered.stream, guest: answered.stream };
}

describe("RemotePlayStream", () => {
    const cleanups: (() => void)[] = [];
    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) cleanup();
    });

    it("sends the game straight to the player, with input one way and answers the other", async () => {
        const share = shareCanvas();
        const { host, guest } = await connect(share.track);
        cleanups.push(
            share.stop,
            () => host.close(),
            () => guest.close(),
        );

        await expect.poll(() => guest.picture, { timeout: 10_000 }).not.toBeNull();
        await expect.poll(() => host.ready && guest.ready, { timeout: 10_000 }).toBe(true);

        const atHost = new Promise<Uint8Array>((resolve) => host.once(StreamEvent.Packet, resolve));
        expect(guest.send(new Uint8Array([1, 2, 3]))).toBe(true);
        expect([...(await atHost)]).toEqual([1, 2, 3]);
        const atGuest = new Promise<Uint8Array>((resolve) => guest.once(StreamEvent.Packet, resolve));
        expect(host.send(new Uint8Array([4, 5]))).toBe(true);
        expect([...(await atGuest)]).toEqual([4, 5]);

        const cursorAtGuest = new Promise<string>((resolve) => guest.once(StreamEvent.Cursor, resolve));
        await expect.poll(() => host.sendCursor('{"status":"visible"}'), { timeout: 10_000 }).toBe(true);
        expect(await cursorAtGuest).toBe('{"status":"visible"}');

        // The player sees how it goes, about once a second.
        await expect.poll(() => guest.stats?.fps ?? 0, { timeout: 5_000 }).toBeGreaterThan(0);
        const preferred = ["H264", "AV1", "VP8"].find((codec) =>
            RTCRtpReceiver.getCapabilities("video")?.codecs.some((c) => c.mimeType === `video/${codec}`),
        );
        expect(guest.stats?.codec).toBe(preferred);
        expect(guest.stats).toMatchObject({ width: 640, height: 360, relayed: false, encodeMs: null });
        await expect.poll(() => guest.stats?.bufferMs ?? null, { timeout: 5_000 }).not.toBeNull();
        // The host reads its end too: what it sends, and how long encoding takes.
        await expect.poll(() => host.stats?.encodeMs ?? null, { timeout: 5_000 }).not.toBeNull();
        expect(host.stats).toMatchObject({ codec: preferred, relayed: false, decodeMs: null });
    });

    it("tunes a copy of the shared track for play, and leaves the call's track alone", async () => {
        const share = shareCanvas();
        cleanups.push(share.stop);
        await share.track.applyConstraints({ frameRate: 30 });
        const pcs: RTCPeerConnection[] = [];
        const offered = await HostStream.offer([share.track], {
            ...OPTIONS,
            createPeer: (config) => {
                const pc = new RTCPeerConnection(config);
                pcs.push(pc);
                return pc;
            },
        });
        const sender = pcs[0].getSenders().find((s) => s.track?.kind === "video")!;
        expect(sender.track).not.toBe(share.track);
        expect(sender.track?.contentHint).toBe("motion");
        expect(share.track.contentHint).toBe("");
        // A share the call capped lower still goes to the player at the full frame rate.
        expect(sender.track?.getSettings().frameRate).toBe(STREAM_FPS);
        expect(share.track.getSettings().frameRate).toBe(30);
        const [encoding] = sender.getParameters().encodings;
        expect(encoding.maxFramerate).toBe(STREAM_FPS);
        expect(encoding.maxBitrate).toBe(streamBitrate(640, 360));

        offered.stream.close();
        expect(sender.track?.readyState ?? "ended").toBe("ended");
        expect(share.track.readyState).toBe("live");
    });

    it("closes the player's end when the host closes, and sends nothing before it is open", async () => {
        const share = shareCanvas();
        cleanups.push(share.stop);
        const offered = await HostStream.offer([share.track], OPTIONS);
        const answered = await GuestStream.answer(offered.sdp, OPTIONS);
        expect(answered.stream.send(new Uint8Array([1]))).toBe(false);
        await offered.stream.accept(answered.sdp);
        await expect.poll(() => answered.stream.ready, { timeout: 10_000 }).toBe(true);

        const closed = new Promise<void>((resolve) => answered.stream.once(StreamEvent.Closed, resolve));
        offered.stream.close();
        await closed;
        expect(answered.stream.isClosed).toBe(true);
        expect(answered.stream.picture).toBeNull();
        expect(answered.stream.send(new Uint8Array([1]))).toBe(false);
    });

    it("sends the game's sound too, in stereo and 10 ms packets, as a copy", async () => {
        const share = shareCanvas();
        const sound = await shareSound();
        cleanups.push(share.stop, sound.stop);
        const hosts: RTCPeerConnection[] = [];
        const guests: RTCPeerConnection[] = [];
        const offered = await HostStream.offer([share.track, sound.track], {
            ...OPTIONS,
            createPeer: recordPeers(hosts),
        });
        const answered = await GuestStream.answer(offered.sdp, { ...OPTIONS, createPeer: recordPeers(guests) });
        await offered.stream.accept(answered.sdp);
        cleanups.push(
            () => offered.stream.close(),
            () => answered.stream.close(),
        );
        const guest = answered.stream;
        await expect.poll(() => guest.sound, { timeout: 10_000 }).not.toBeNull();
        expect(guest.sound?.getAudioTracks()).toHaveLength(1);
        // The sound has a stream of its own, so the picture is never held back to line up with it.
        expect(guest.picture?.getAudioTracks()).toEqual([]);
        const sender = hosts[0].getSenders().find((s) => s.track?.kind === "audio")!;
        expect(sender.track).not.toBe(sound.track);

        const audioIn = async (): Promise<{ packets: number; channels?: number }> => {
            const report = await guests[0].getStats();
            let found = { packets: 0, channels: undefined as number | undefined };
            report.forEach((entry) => {
                if (entry.type !== "inbound-rtp" || entry.kind !== "audio") return;
                found = { packets: entry.packetsReceived ?? 0, channels: report.get(entry.codecId)?.channels };
            });
            return found;
        };
        await expect.poll(async () => (await audioIn()).packets, { timeout: 10_000 }).toBeGreaterThan(0);
        const first = await audioIn();
        const at = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const second = await audioIn();
        const perSecond = ((second.packets - first.packets) * 1000) / (performance.now() - at);
        // 10 ms packets come about 100 times a second; the usual 20 ms ones, 50.
        expect(perSecond).toBeGreaterThan(80);
        expect(second.channels).toBe(2);

        offered.stream.close();
        expect(sender.track?.readyState ?? "ended").toBe("ended");
        expect(sound.track.readyState).toBe("live");
    });

    it("sends no sound without a picture", async () => {
        const sound = await shareSound();
        cleanups.push(sound.stop);
        const hosts: RTCPeerConnection[] = [];
        const offered = await HostStream.offer([sound.track], { ...OPTIONS, createPeer: recordPeers(hosts) });
        cleanups.push(() => offered.stream.close());
        expect(hosts[0].getSenders().filter((s) => s.track)).toEqual([]);
    });

    it("takes a new route on the same connection, and carries on over it", async () => {
        const share = shareCanvas();
        const { host, guest } = await connect(share.track);
        cleanups.push(
            share.stop,
            () => host.close(),
            () => guest.close(),
        );
        await expect.poll(() => host.ready && guest.ready && !!guest.picture, { timeout: 10_000 }).toBe(true);
        const picture = guest.picture;
        expect(host.wasConnected).toBe(true);
        expect(host.lost).toBe(false);

        const offer = await host.restart();
        expect(offer).toMatch(/a=ice-ufrag/);
        await host.accept(await guest.renegotiate(offer!));
        await expect.poll(() => host.ready && guest.ready, { timeout: 10_000 }).toBe(true);
        expect(guest.picture).toBe(picture);
        const atHost = new Promise<Uint8Array>((resolve) => host.once(StreamEvent.Packet, resolve));
        expect(guest.send(new Uint8Array([7]))).toBe(true);
        expect([...(await atHost)]).toEqual([7]);

        // An unanswered try is withdrawn by the next.
        expect(await host.restart()).not.toBeNull();
        const again = await host.restart();
        await host.accept(await guest.renegotiate(again!));
        await expect.poll(() => host.ready && guest.ready, { timeout: 10_000 }).toBe(true);
    });

    it("follows the share to another window on the same connection, and asks for a new one to add sound", async () => {
        const first = shareCanvas();
        const second = shareCanvas();
        const sound = await shareSound();
        cleanups.push(first.stop, second.stop, sound.stop);
        const hosts: RTCPeerConnection[] = [];
        const offered = await HostStream.offer([first.track], { ...OPTIONS, createPeer: recordPeers(hosts) });
        const answered = await GuestStream.answer(offered.sdp, OPTIONS);
        await offered.stream.accept(answered.sdp);
        const host = offered.stream;
        const guest = answered.stream;
        cleanups.push(
            () => host.close(),
            () => guest.close(),
        );
        await expect.poll(() => guest.picture, { timeout: 10_000 }).not.toBeNull();
        const sender = hosts[0].getSenders().find((s) => s.track?.kind === "video")!;
        const firstCopy = sender.track!;

        expect(await host.useTracks([second.track])).toBe(true);
        expect(sender.track).not.toBe(firstCopy);
        expect(sender.track).not.toBe(second.track);
        expect(sender.track?.contentHint).toBe("motion");
        expect(firstCopy.readyState).toBe("ended");
        expect(first.track.readyState).toBe("live");
        // The same tracks again change nothing.
        const secondCopy = sender.track;
        expect(await host.useTracks([second.track])).toBe(true);
        expect(sender.track).toBe(secondCopy);
        await expect.poll(() => guest.picture, { timeout: 5_000 }).not.toBeNull();

        expect(await host.useTracks([second.track, sound.track])).toBe(false);
    });

    it("sends the game as the host sets it, changing what it can on the way", async () => {
        const share = shareCanvas();
        cleanups.push(share.stop);
        const hosts: RTCPeerConnection[] = [];
        // A codec other than the usual first choice, where this browser has one.
        const codec = sendableCodecs().find((name) => name === "VP8") ?? sendableCodecs()[0];
        const settings = { ...DEFAULT_STREAM_SETTINGS, frameRate: 30, maxHeight: 180, codec };
        const offered = await HostStream.offer([share.track], {
            ...OPTIONS,
            settings,
            createPeer: recordPeers(hosts),
        });
        const answered = await GuestStream.answer(offered.sdp, OPTIONS);
        await offered.stream.accept(answered.sdp);
        cleanups.push(
            () => offered.stream.close(),
            () => answered.stream.close(),
        );
        const sender = hosts[0].getSenders().find((s) => s.track?.kind === "video")!;
        expect(sender.getParameters().encodings[0]).toMatchObject({
            maxFramerate: 30,
            scaleResolutionDownBy: 2,
            maxBitrate: streamBitrate(320, 180, 30),
        });
        expect(sender.track?.getSettings().frameRate).toBe(30);
        await expect.poll(() => answered.stream.stats?.codec ?? null, { timeout: 10_000 }).toBe(codec);
        await expect.poll(() => answered.stream.stats?.height ?? null, { timeout: 10_000 }).toBe(180);

        // Frame rate, size and bitrate change on the way.
        expect(
            await offered.stream.applySettings({ ...settings, frameRate: 60, maxHeight: null, maxKbps: 25_000 }),
        ).toBe(true);
        expect(sender.getParameters().encodings[0]).toMatchObject({
            maxFramerate: 60,
            scaleResolutionDownBy: 1,
            maxBitrate: 25_000_000,
        });
        expect(sender.track?.getSettings().frameRate).toBe(60);
        // Another codec needs a new connection.
        expect(await offered.stream.applySettings({ ...settings, codec: "H264" })).toBe(codec === "H264");
    });

    it("refuses a description that is not one", async () => {
        await expect(GuestStream.answer("not a description", OPTIONS)).rejects.toThrow(/./);
    });
});
