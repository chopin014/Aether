/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ConnectionError, HTTPError, safeGetRetryAfterMs } from "matrix-js-sdk/src/matrix";

/** The longest single wait, whatever the homeserver asks for; asking again early just gets another answer. */
export const MAX_RATE_LIMIT_WAIT_MS = 5 * 60_000;
/** How many times one request is sent before giving up. */
export const MAX_ATTEMPTS = 50;
/** How many dropped connections one request survives, when it is safe to send twice. */
const CONNECTION_RETRIES = 3;

/** How a request is retried. */
export interface RetryOptions {
    /** Stops waiting and gives up. */
    signal?: AbortSignal;
    /** Told when a wait starts, with when it ends, and when it is over, with undefined. */
    onWait?: (until: number | undefined) => void;
    /**
     * Whether a dropped connection is retried too. Only for requests that do the same thing when sent twice, such as
     * setting a state event: a room creation whose answer was lost may still have created the room.
     */
    retryConnectionErrors?: boolean;
}

/** Resolves after `ms`, or rejects with the signal's reason once it aborts. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = (): void => {
            clearTimeout(timer);
            reject(signal!.reason);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * Send a request, waiting out the homeserver's rate limit (HTTP 429, `M_LIMIT_EXCEEDED`) for as long as it asks, up to
 * {@link MAX_RATE_LIMIT_WAIT_MS} at a time. Creating many rooms in a row reaches Synapse's room creation limit after
 * about ten, and sending many state events reaches its message limit.
 * @throws the request's own error when it is not a rate limit, or after {@link MAX_ATTEMPTS}; the signal's reason
 *     once it aborts.
 */
export async function withRateLimitRetry<T>(
    request: () => Promise<T>,
    { signal, onWait, retryConnectionErrors = false }: RetryOptions = {},
): Promise<T> {
    let connectionFailures = 0;
    for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted();
        let delay: number;
        try {
            return await request();
        } catch (error) {
            if (signal?.aborted) throw signal.reason;
            if (attempt >= MAX_ATTEMPTS) throw error;
            if (error instanceof HTTPError && error.isRateLimitError()) {
                // Without a hint, back off: 2, 4, 8 … seconds, up to a minute.
                const fallback = 1000 * 2 ** Math.min(attempt, 6);
                delay = Math.min(Math.max(safeGetRetryAfterMs(error, fallback), 100), MAX_RATE_LIMIT_WAIT_MS);
            } else if (
                retryConnectionErrors &&
                error instanceof ConnectionError &&
                connectionFailures < CONNECTION_RETRIES
            ) {
                delay = 1000 * 2 ** connectionFailures++;
            } else {
                throw error;
            }
        }
        onWait?.(Date.now() + delay);
        try {
            await wait(delay, signal);
        } finally {
            onWait?.(undefined);
        }
    }
}
