/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { render, screen } from "test-utils-rtl";
import { describe, expect, it, vi } from "vitest";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import { CreateServerDialog } from "./CreateServerDialog";

const clients = vi.hoisted(() => [] as (MatrixClient | null)[]);
const resumed = vi.hoisted(() => [] as unknown[]);
vi.mock("../../../viewmodels/desktop/CreateServerViewModel", async (importOriginal) => {
    const { CreateServerViewModel } =
        await importOriginal<typeof import("../../../viewmodels/desktop/CreateServerViewModel")>();
    return {
        CreateServerViewModel: class extends CreateServerViewModel {
            public constructor(props: ConstructorParameters<typeof CreateServerViewModel>[0]) {
                clients.push(props.client);
                resumed.push(props.resumeImport);
                super({ ...props, continueImport: () => new Promise(() => {}) });
            }
        },
    };
});

describe("CreateServerDialog", () => {
    it("creates servers with the signed-in client when opened as a modal, outside the client context", () => {
        const client = stubClient();
        render(<CreateServerDialog onFinished={vi.fn()} />);
        expect(clients).toEqual([client]);
    });

    it("finishes a stopped Discord import, and can be closed while it runs", () => {
        const client = stubClient();
        const space = { roomId: "!space:x" } as Room;
        vi.mocked(client.getRoom).mockReturnValue(space);
        render(<CreateServerDialog onFinished={vi.fn()} resumeImport={space} />);
        expect(resumed.at(-1)).toBe(space);
        expect(screen.getByRole("heading", { name: "Importing your server" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Close dialog" })).toBeInTheDocument();
    });
});
