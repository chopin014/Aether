/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "test-utils-rtl";
import userEvent from "@testing-library/user-event";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { RecoveryKitDialog, showRecoveryKit } from "./RecoveryKitDialog";
import Modal from "../../../Modal";
import { RECOVERY_KIT_ACCOUNT_DATA_TYPE } from "../../../viewmodels/encryption/recoveryKitRecord";

function makeClient(): MatrixClient {
    return {
        getSafeUserId: () => "@maya:matrix.org",
        getCrypto: () => undefined,
        setAccountData: vi.fn(async () => ({})),
    } as unknown as MatrixClient;
}

describe("RecoveryKitDialog", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("shows the kit, and puts it off until later on Escape", async () => {
        const client = makeClient();
        const onFinished = vi.fn();
        render(<RecoveryKitDialog client={client} onFinished={onFinished} />);

        expect(screen.getByRole("dialog", { name: "Keep your messages yours, for good" })).toBeInTheDocument();
        await userEvent.keyboard("{Escape}");
        expect(onFinished).toHaveBeenCalled();
        expect(client.setAccountData).toHaveBeenCalledWith(
            RECOVERY_KIT_ACCOUNT_DATA_TYPE,
            expect.objectContaining({ state: "later" }),
        );
    });

    it("opens over the app, and stays open when the person clicks beside it", async () => {
        const createDialog = vi.spyOn(Modal, "createDialog").mockReturnValue({} as never);
        const client = makeClient();
        showRecoveryKit(client);
        expect(createDialog).toHaveBeenCalledWith(
            RecoveryKitDialog,
            { client },
            "mx_RecoveryKitDialog_wrapper",
            false,
            false,
            expect.objectContaining({ onBeforeClose: expect.any(Function) }),
        );
        const { onBeforeClose } = createDialog.mock.calls[0][5]!;
        expect(await onBeforeClose!("backgroundClick")).toBe(false);
        expect(await onBeforeClose!()).toBe(true);
    });
});
