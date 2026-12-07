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
