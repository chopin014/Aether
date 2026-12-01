/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// The search index process, started by seshat.ts with utilityProcess.fork. Every request is answered on the parent
// port with its id.

import { type SeshatModule, SeshatOperations, type SeshatRequest } from "./seshat-operations.js";

const operations = new SeshatOperations(async (): Promise<SeshatModule | null> => {
    try {
        return await import("@matrix-org/seshat");
    } catch (e) {
        if ((<NodeJS.ErrnoException>e).code === "MODULE_NOT_FOUND") {
            console.log("Seshat isn't installed, event indexing is disabled.");
            return null;
        }
        throw e;
    }
});

process.parentPort.on("message", ({ data }: { data: SeshatRequest }) => {
    void operations.handle(data).then((response) => process.parentPort.postMessage(response));
});
