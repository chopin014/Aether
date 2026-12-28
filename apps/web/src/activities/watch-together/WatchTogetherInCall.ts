import { CallEvent, type ElementCall } from "../../models/Call";
import { watchableLink } from "./watchableLinks";

/** What a call has for showing something to everyone in it. */
export interface WatchTogetherPlayer {
    /**
     * Plays a link for everyone, or adds it after what is playing.
     * @returns whether it could be added.
     */
    showLink(link: string): Promise<boolean>;
}

/** Whether there is a call to watch something together in right now, for the parts of the app outside of the call. */
export class WatchTogetherInCall {
    private static internalInstance?: WatchTogetherInCall;

    public static get instance(): WatchTogetherInCall {
        return (this.internalInstance ??= new WatchTogetherInCall());
    }

    private readonly players = new Map<ElementCall, WatchTogetherPlayer>();
    private readonly listeners = new Set<() => void>();

    /** Takes the player of a call that is open. */
    public addPlayer(call: ElementCall, player: WatchTogetherPlayer): void {
        this.players.set(call, player);
        call.on(CallEvent.SoundboardTransport, this.notify);
        this.notify();
    }

    /** Forgets the player of a call that is not open any more. */
    public removePlayer(call: ElementCall): void {
        this.players.delete(call);
        call.off(CallEvent.SoundboardTransport, this.notify);
        this.notify();
    }

    /** What to open in the call for a link, or nothing when there is no call or the link is not for that. */
    public linkFor(url: string): string | undefined {
        return this.player && watchableLink(url, !!window.electron?.siteView);
    }

    /**
     * Shows a link to everyone in the call.
     * @returns whether it could be added.
     */
    public async show(link: string): Promise<boolean> {
        return (await this.player?.showLink(link)) ?? false;
    }

    /** Calls back when there may be a call for this now, or none any more. */
    public subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => void this.listeners.delete(listener);
    }

    private get player(): WatchTogetherPlayer | undefined {
        for (const [call, player] of this.players) {
            // It is only there while connected, and without it nothing can be sent to the others.
            if (call.soundboardTransport) return player;
        }
    }

    private readonly notify = (): void => {
        this.listeners.forEach((listener) => listener());
    };
}
