/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { DirectShareDialogViewModel } from "./DirectShareDialogViewModel";

describe("DirectShareDialogViewModel", () => {
    const items = [{ name: "Modpack", kind: "folder" as const, size: 1 }];

    it("shows what the dialog was opened with", () => {
        const vm = new DirectShareDialogViewModel({ mode: "send", items, serverLimit: 10, onFinished: vi.fn() });
        expect(vm.getSnapshot()).toEqual({ mode: "send", items, serverLimit: 10 });
        vm.dispose();
    });

    it("closes saying whether the person went ahead", () => {
        const onFinished = vi.fn();
        const vm = new DirectShareDialogViewModel({ mode: "download", items: [], serverLimit: null, onFinished });
        vm.confirm();
        vm.cancel();
        expect(onFinished.mock.calls).toEqual([[true], [false]]);
        vm.dispose();
    });
});
