/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";
import { type AccessTokens } from "matrix-js-sdk/src/matrix";
import decryptAESSecretStorageItem from "matrix-js-sdk/src/utils/decryptAESSecretStorageItem";
import encryptAESSecretStorageItem from "matrix-js-sdk/src/utils/encryptAESSecretStorageItem";
import { type AESEncryptedSecretStoragePayload } from "matrix-js-sdk/src/types";

import * as StorageAccess from "../StorageAccess";

/**
 * Utility functions related to the storage and retrieval of access tokens
 */

/*
 * Names used when storing the tokens in indexeddb or localstorage
 */
export const ACCESS_TOKEN_STORAGE_KEY = "mx_access_token";
export const REFRESH_TOKEN_STORAGE_KEY = "mx_refresh_token";
/*
 * Names of the tokens. Used as part of the calculation to derive AES keys during encryption in persistTokenInStorage,
 * and decryption in restoreSessionFromStorage.
 */
export const ACCESS_TOKEN_NAME = "access_token";
export const REFRESH_TOKEN_NAME = "refresh_token";
/*
 * Keys for localstorage items which indicate whether we expect a token in indexeddb.
 */
export const HAS_ACCESS_TOKEN_STORAGE_KEY = "mx_has_access_token";
export const HAS_REFRESH_TOKEN_STORAGE_KEY = "mx_has_refresh_token";

/**
 * Derive the localStorage key used to hold a token when writing it to IndexedDB fails.
 *
 * This is deliberately distinct from `storageKey` itself. Very old sessions may still have a
 * plain token sitting at `storageKey` in localStorage, from before tokens were moved into
 * IndexedDB, and those are *not* authoritative — IndexedDB may well hold a newer value. A token
 * at the fallback key, by contrast, is only ever written by {@link persistTokenInStorage} when
 * the IndexedDB write failed, and is cleared again as soon as one succeeds, so it is always at
 * least as new as anything in IndexedDB.
 *
 * @param storageKey - the primary storage key, eg {@link ACCESS_TOKEN_STORAGE_KEY}
 */
export function getFallbackStorageKey(storageKey: string): string {
    return `${storageKey}_fallback`;
}

/**
 * The pickle key is a string of unspecified length and format.  For AES, we need a 256-bit Uint8Array. So we HKDF the pickle key to generate the AES key.  The AES key should be zeroed after it is used.
 * @param pickleKey
 * @returns AES key
 */
async function pickleKeyToAesKey(pickleKey: string): Promise<Uint8Array<ArrayBuffer>> {
    const pickleKeyBuffer = new Uint8Array(pickleKey.length);
    for (let i = 0; i < pickleKey.length; i++) {
        pickleKeyBuffer[i] = pickleKey.charCodeAt(i);
    }
    const hkdfKey = await crypto.subtle.importKey("raw", pickleKeyBuffer, "HKDF", false, ["deriveBits"]);
    pickleKeyBuffer.fill(0);
    return new Uint8Array(
        await crypto.subtle.deriveBits(
            {
                name: "HKDF",
                hash: "SHA-256",
                // @ts-ignore: https://github.com/microsoft/TypeScript-DOM-lib-generator/pull/879
                salt: new Uint8Array(32),
                info: new Uint8Array(0),
            },
            hkdfKey,
            256,
        ),
    );
}

/**
 * Try to decrypt a token retrieved from storage. Returns successfully decrypted token, or throws if
 * decryption failed.
 *
 * @param pickleKey Pickle key: used to derive the encryption key, or undefined if the token is not encrypted.
 *   Must be the same as provided to {@link persistTokenInStorage}.
 * @param token token to be decrypted.
 * @param tokenName Name of the token. Used in logging, but also used as an input when generating the actual AES key,
 *    so the same value must be provided to {@link persistTokenInStorage}.
 *
 * @returns the decrypted token, or the plain text token.
 */
export async function tryDecryptToken(
    pickleKey: string,
    token: AESEncryptedSecretStoragePayload,
    tokenName: string,
): Promise<string> {
    const encrKey = await pickleKeyToAesKey(pickleKey);
    const decryptedToken = await decryptAESSecretStorageItem(token, encrKey, tokenName);
    encrKey.fill(0);
    return decryptedToken;
}

/** Persist a token in IndexedDB, with an encrypted fallback when a pickle key is available. */
async function persistTokenInStorage(
    storageKey: string,
    tokenName: string,
    token: string | undefined,
    pickleKey: string | undefined,
    hasTokenStorageKey: string,
    canWrite?: () => boolean,
): Promise<void> {
    let valueToStore: AESEncryptedSecretStoragePayload | string | undefined;
    if (pickleKey && token) {
        try {
            const encrKey = await pickleKeyToAesKey(pickleKey);
            try {
                valueToStore = await encryptAESSecretStorageItem(token, encrKey, tokenName);
            } finally {
                encrKey.fill(0);
            }
        } catch (error) {
            logger.warn(`Could not encrypt ${tokenName}; it will stay in memory`, error);
        }
    } else if (!window.electron) {
        valueToStore = token;
    }

    if (canWrite && !canWrite()) return;
    if (token) localStorage.setItem(hasTokenStorageKey, "true");
    else localStorage.removeItem(hasTokenStorageKey);

    const fallbackKey = getFallbackStorageKey(storageKey);
    try {
        await StorageAccess.idbSave("account", storageKey, valueToStore);
    } catch (error) {
        logger.error(`Failed to write ${tokenName} to IndexedDB`, error);
        if (canWrite && !canWrite()) return;
        // A failed refresh must take precedence over a stale IndexedDB token on restart.
        localStorage.setItem(
            fallbackKey,
            JSON.stringify(valueToStore && typeof valueToStore === "object" ? valueToStore : null),
        );
        localStorage.removeItem(storageKey);
        return;
    }

    if (canWrite && !canWrite()) return;
    localStorage.removeItem(fallbackKey);
    localStorage.removeItem(storageKey);
}

/** Reads an encrypted fallback, a tombstone, or a legacy plaintext fallback for migration. */
export function readFallbackToken(value: string): string | AESEncryptedSecretStoragePayload | undefined {
    if (value === "null") return;
    if (!value.startsWith("{")) return value;
    try {
        const payload = JSON.parse(value);
        if (
            typeof payload?.ciphertext === "string" &&
            typeof payload.iv === "string" &&
            typeof payload.mac === "string"
        ) {
            return payload;
        }
    } catch {
        // Old releases stored plaintext tokens. The session restore will write a new encrypted copy.
    }
    return value;
}

/**
 * Wraps {@link persistTokenInStorage} with accessToken & refreshToken storage keys
 *
 * @param tokens - The tokens to persist
 * @param pickleKey - Pickle key: used to derive the key used to encrypt token.
 *     When absent, browsers may store the token in IndexedDB. Desktop keeps it in memory.
 * @param canWrite - Asked just before each token is written; a token is not written if it says no, such as for
 *     tokens refreshed by a client whose session was replaced while they were being encrypted.
 */
export async function persistTokens(
    pickleKey: string | undefined,
    tokens: AccessTokens,
    canWrite?: () => boolean,
): Promise<void> {
    await persistTokenInStorage(
        ACCESS_TOKEN_STORAGE_KEY,
        ACCESS_TOKEN_NAME,
        tokens.accessToken,
        pickleKey,
        HAS_ACCESS_TOKEN_STORAGE_KEY,
        canWrite,
    );
    await persistTokenInStorage(
        REFRESH_TOKEN_STORAGE_KEY,
        REFRESH_TOKEN_NAME,
        tokens.refreshToken,
        pickleKey,
        HAS_REFRESH_TOKEN_STORAGE_KEY,
        canWrite,
    );
}
