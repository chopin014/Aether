/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionError, MatrixError } from "matrix-js-sdk/src/matrix";

import { MAX_ATTEMPTS, MAX_RATE_LIMIT_WAIT_MS, withRateLimitRetry } from "./withRateLimitRetry";

const limited = (retryAfterMs?: number): MatrixError =>
    new MatrixError(
        {
            errcode: "M_LIMIT_EXCEEDED",
            error: "Too Many Requests",
            ...(retryAfterMs ? { retry_after_ms: retryAfterMs } : {}),
        },
        429,
    );

describe("withRateLimitRetry", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("waits as long as the homeserver asks, then sends again", async () => {
        const request = vi.fn().mockRejectedValueOnce(limited(1500)).mockResolvedValue("ok");
        const onWait = vi.fn();

        const result = withRateLimitRetry(request, { onWait });
        await vi.advanceTimersByTimeAsync(1499);
        expect(request).toHaveBeenCalledOnce();
        expect(onWait).toHaveBeenCalledExactlyOnceWith(Date.now() + 1);
        await vi.advanceTimersByTimeAsync(1);

        await expect(result).resolves.toBe("ok");
        expect(request).toHaveBeenCalledTimes(2);
        expect(onWait).toHaveBeenLastCalledWith(undefined);
    });

    it("backs off when the homeserver gives no time, and never waits longer than the cap", async () => {
        const request = vi
            .fn()
            .mockRejectedValueOnce(new MatrixError({ errcode: "M_LIMIT_EXCEEDED" }, 429))
            .mockRejectedValueOnce(limited(24 * 60 * 60_000))
            .mockResolvedValue("ok");
        const onWait = vi.fn();
        const result = withRateLimitRetry(request, { onWait });

        await vi.advanceTimersByTimeAsync(0);
        expect(onWait).toHaveBeenLastCalledWith(Date.now() + 2000);
        await vi.advanceTimersByTimeAsync(2000);
        expect(onWait).toHaveBeenLastCalledWith(Date.now() + MAX_RATE_LIMIT_WAIT_MS);
        await vi.advanceTimersByTimeAsync(MAX_RATE_LIMIT_WAIT_MS);
        await expect(result).resolves.toBe("ok");
    });

    it("passes other errors straight on", async () => {
        const refusal = new MatrixError({ errcode: "M_FORBIDDEN" }, 403);
        const request = vi.fn().mockRejectedValue(refusal);
        await expect(withRateLimitRetry(request)).rejects.toBe(refusal);
        expect(request).toHaveBeenCalledOnce();
    });

    it("retries a dropped connection a few times only when asked to", async () => {
        const dropped = new ConnectionError("connection lost");
        const once = vi.fn().mockRejectedValue(dropped);
        await expect(withRateLimitRetry(once)).rejects.toBe(dropped);
        expect(once).toHaveBeenCalledOnce();

        const repeatable = vi.fn().mockRejectedValue(dropped);
        const result = withRateLimitRetry(repeatable, { retryConnectionErrors: true });
        const settled = result.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
        expect(await settled).toBe(dropped);
        expect(repeatable).toHaveBeenCalledTimes(4);
    });

    it("gives up after many rate limits", async () => {
        const request = vi.fn().mockRejectedValue(limited(100));
        const result = withRateLimitRetry(request);
        const settled = result.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(100 * MAX_ATTEMPTS);
        expect(await settled).toBeInstanceOf(MatrixError);
        expect(request).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    });

    it("stops waiting when aborted", async () => {
        const controller = new AbortController();
        const request = vi.fn().mockRejectedValue(limited(60_000));
        const onWait = vi.fn();
        const result = withRateLimitRetry(request, { signal: controller.signal, onWait });
        const settled = result.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(1000);
        controller.abort(new Error("stop"));
        expect(await settled).toEqual(new Error("stop"));
        expect(request).toHaveBeenCalledOnce();
        expect(onWait).toHaveBeenLastCalledWith(undefined);

        await expect(withRateLimitRetry(request, { signal: controller.signal })).rejects.toThrow("stop");
        expect(request).toHaveBeenCalledOnce();
    });
});
