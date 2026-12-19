import { useEffect } from "react";

import { FirstScreen, type FirstScreenPart } from "./FirstScreen";
import { markStartup, type StartupStep } from "./StartupTimings";

/** The part of a view model this hook reads: its snapshot, and when that changes. */
interface SnapshotSource<Snapshot> {
    getSnapshot(): Snapshot;
    subscribe(listener: () => void): () => void;
}

/**
 * Tells {@link FirstScreen} that `part` is drawn, in the frame after `vm`'s snapshot first shows it, while the app's
 * first screen is still waiting for it.
 *
 * @param part - The part of the first screen the view draws.
 * @param vm - The view model the view draws.
 * @param isDrawn - Whether a snapshot of `vm` puts the part on screen. Keep it the same function between renders.
 * @param step - A startup step to mark at the same time, if any.
 */
export function useFirstScreenPart<Snapshot>(
    part: FirstScreenPart,
    vm: SnapshotSource<Snapshot>,
    isDrawn: (snapshot: Snapshot) => boolean,
    step?: StartupStep,
): void {
    useEffect(() => {
        if (FirstScreen.instance.shown) return;
        let frame: number | undefined;
        const noteWhenDrawn = (): void => {
            if (frame !== undefined || !isDrawn(vm.getSnapshot())) return;
            unsubscribe();
            frame = requestAnimationFrame(() => {
                if (step) markStartup(step);
                FirstScreen.instance.partDrawn(part);
            });
        };
        const unsubscribe = vm.subscribe(noteWhenDrawn);
        noteWhenDrawn();
        return () => {
            unsubscribe();
            if (frame !== undefined) cancelAnimationFrame(frame);
        };
    }, [part, vm, isDrawn, step]);
}
