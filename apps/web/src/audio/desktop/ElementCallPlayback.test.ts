import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// These run the installed fork's own code, so a lost or reworded patch fails here rather than in a call.
const require = createRequire(import.meta.url);
const bundle = readFileSync(
    path.join(path.dirname(require.resolve("@element-hq/element-call-component")), "element-call.js"),
    "utf8",
);

/** The bundle's text from `start` up to, but not including, `end`. */
function slice(start: string, end: string): string {
    const from = bundle.indexOf(start);
    const to = bundle.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error(`Could not find ${start} in the Element Call bundle`);
    return bundle.slice(from, to);
}

const Z = { Source: { ScreenShare: "screen_share", ScreenShareAudio: "screen_share_audio" } };

describe("Element Call playback", () => {
    describe("a share whose sound comes straight from its sharer", () => {
        const code = slice("const aetherGuardQuiet = (publication) => {", "\treturn {\n\t\tget localIdentity()");
        const quiet = runInNewContext(
            `(() => { const quietShares = new Set(); const quietSound = new Set(); ${code};
                return { applyQuiet, quietShares, quietSound }; })()`,
            { Z },
        ) as {
            applyQuiet: (room: unknown, identity: string) => void;
            quietShares: Set<string>;
            quietSound: Set<string>;
        };

        function fakeSound(): {
            room: unknown;
            publication: {
                source: string;
                isDesired: boolean;
                requestedDisabled: boolean | undefined;
                setEnabled: (enabled: boolean) => void;
                emitTrackUpdate: () => void;
            };
            server: ReturnType<typeof vi.fn>;
        } {
            const server = vi.fn();
            const publication = {
                source: Z.Source.ScreenShareAudio,
                isDesired: true,
                requestedDisabled: undefined as boolean | undefined,
                setEnabled(enabled: boolean) {
                    publication.requestedDisabled = !enabled;
                    server(enabled);
                },
                emitTrackUpdate: vi.fn(),
            };
            const room = {
                remoteParticipants: new Map([["bob", { trackPublications: new Map([["sound", publication]]) }]]),
            };
            return { room, publication, server };
        }

        it("is not sent by the server again when the person undeafens", () => {
            const { room, publication, server } = fakeSound();
            quiet.quietShares.add("bob");
            quiet.quietSound.add("bob");
            quiet.applyQuiet(room, "bob");
            expect(server).toHaveBeenLastCalledWith(false);

            // Deafening and undeafening sets every sound the call plays; the server's copy must stay off.
            publication.setEnabled(false);
            publication.setEnabled(true);
            expect(server).not.toHaveBeenCalledWith(true);

            // Once it no longer comes straight, the call's own rule applies again.
            quiet.quietShares.delete("bob");
            quiet.quietSound.delete("bob");
            quiet.applyQuiet(room, "bob");
            expect(publication.requestedDisabled).toBeUndefined();
            expect(publication.emitTrackUpdate).toHaveBeenCalled();
        });

        it("stays off when the person deafened while it came straight", () => {
            const { room, publication, server } = fakeSound();
            quiet.quietSound.add("bob");
            quiet.applyQuiet(room, "bob");
            publication.setEnabled(false);
            quiet.quietSound.delete("bob");
            quiet.applyQuiet(room, "bob");
            expect(server).toHaveBeenLastCalledWith(false);
            expect(publication.requestedDisabled).toBe(true);
            expect(publication.emitTrackUpdate).not.toHaveBeenCalled();
        });
    });

    it("keeps the context that plays people louder than 100% on the device's clock", () => {
        const code = slice("let aetherBoostContext;", "const aetherAudioListeners");
        const started: unknown[] = [];
        class FakeAudioContext {
            public state = "running";
            public readonly destination = {};
            public createConstantSource(): unknown {
                const source = {
                    offset: { value: 1 },
                    connect: vi.fn(),
                    start: () => started.push(source),
                };
                return source;
            }
        }
        const boost = runInNewContext(`(() => { ${code}; return aetherBoostRemoteAudio; })()`, {
            AudioContext: FakeAudioContext,
            V: { warn: vi.fn() },
        }) as (track: unknown) => void;
        const track = () => ({ attachedElements: [], setAudioContext: vi.fn() });
        boost(track());
        boost(track());
        // One inaudible, never-silent source for the shared context, however many people are boosted.
        expect(started).toHaveLength(1);
        const [source] = started as { offset: { value: number }; connect: ReturnType<typeof vi.fn> }[];
        expect(source.offset.value).toBeGreaterThan(0);
        expect(source.offset.value).toBeLessThan(1e-10);
        expect(source.connect).toHaveBeenCalled();
    });
});
