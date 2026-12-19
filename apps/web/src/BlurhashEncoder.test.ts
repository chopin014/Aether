import { describe, expect, it, vi } from "vitest";

import { BlurhashEncoder } from "./BlurhashEncoder";

const workerFactory = vi.hoisted(() => vi.fn());
const workerCall = vi.hoisted(() => vi.fn());

vi.mock("./workers/blurhashWorkerFactory", () => ({
    default: workerFactory,
}));

vi.mock("./WorkerManager", () => ({
    WorkerManager: vi.fn().mockImplementation(function () {
        return { call: workerCall };
    }),
}));

describe("BlurhashEncoder", () => {
    it("defers worker creation until getBlurhash is called", async () => {
        const encoder = BlurhashEncoder.instance;
        expect(workerFactory).not.toHaveBeenCalled();

        workerCall.mockResolvedValue({ blurhash: "LKO2?U%2Tw=w]~RBVZRi};RPxuwH" });
        const fakeImageData = { data: new Uint8ClampedArray(4), width: 1, height: 1 } as ImageData;

        await expect(encoder.getBlurhash(fakeImageData)).resolves.toBe("LKO2?U%2Tw=w]~RBVZRi};RPxuwH");
        expect(workerFactory).toHaveBeenCalledTimes(1);

        await encoder.getBlurhash(fakeImageData);
        expect(workerFactory).toHaveBeenCalledTimes(1);
    });
});
