/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";

import type BasePlatform from "../../../BasePlatform";
import PlatformPeg from "../../../PlatformPeg";
import { type DiscordTemplate, readDiscordTemplate } from "./DiscordTemplate";

/** Discord's error code for a template that does not exist. */
const UNKNOWN_TEMPLATE = 10057;

/** Why a template could not be loaded. */
export type LoadDiscordTemplateFailure = "not_found" | "rate_limited" | "failed";

/** A loaded template, or why there is none. */
export type LoadDiscordTemplateResult =
    | { template: DiscordTemplate; failure?: undefined }
    | { template?: undefined; failure: LoadDiscordTemplateFailure };

/**
 * Load a Discord server template by its code, through the platform: from the desktop app's main process, or
 * directly from the browser.
 * @param code - A code from {@link parseDiscordTemplateCode}.
 */
export async function loadDiscordTemplate(
    code: string,
    platform: Pick<BasePlatform, "fetchDiscordTemplate"> | null = PlatformPeg.get(),
): Promise<LoadDiscordTemplateResult> {
    if (!platform) return { failure: "failed" };
    try {
        const { status, body } = await platform.fetchDiscordTemplate(code);
        const errorCode = typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
        if (status === 404 || errorCode === UNKNOWN_TEMPLATE) return { failure: "not_found" };
        if (status === 429) return { failure: "rate_limited" };
        const template = status === 200 ? readDiscordTemplate(body) : undefined;
        if (!template) {
            logger.warn(`Discord answered ${status} without a usable template`);
            return { failure: "failed" };
        }
        return { template };
    } catch (error) {
        logger.warn("Could not load a Discord template", error);
        return { failure: "failed" };
    }
}
