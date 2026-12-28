/*
Copyright 2025 Element Creations Ltd.
SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { Suspense, type JSX } from "react";
import { render, renderHook } from "@test-utils";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

import { BaseViewModel } from "../BaseViewModel";
import { useCreateAutoDisposedViewModel } from "../useCreateAutoDisposedViewModel";

class TestViewModel extends BaseViewModel<{ count: number }, { initial: number }> {
    public constructor(props: { initial: number }) {
        super(props, { count: props.initial });
    }

    public increment(): void {
        const newCount = this.getSnapshot().count + 1;
        this.snapshot.set({ count: newCount });
    }
}

describe("useAutoDisposedViewModel", () => {
    // The sweep of view-models never committed is shared by every test, so its timer must not outlive one.
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
    });

    it("should return view-model", () => {
        const vmCreator = (): TestViewModel => new TestViewModel({ initial: 0 });
        const { result } = renderHook(() => useCreateAutoDisposedViewModel(vmCreator));
        const vm = result.current;
        expect(vm).toBeInstanceOf(TestViewModel);
        expect(vm.isDisposed).toStrictEqual(false);
    });

    it("should dispose view-model on unmount", () => {
        const vmCreator = (): TestViewModel => new TestViewModel({ initial: 0 });
        const { result, unmount } = renderHook(() => useCreateAutoDisposedViewModel(vmCreator));
        const vm = result.current;
        vm.increment();
        unmount();
        expect(vm.isDisposed).toStrictEqual(true);
    });

    it("should recreate view-model on react strict mode", async () => {
        const vmCreator = (): TestViewModel => new TestViewModel({ initial: 0 });
        const output = renderHook(() => useCreateAutoDisposedViewModel(vmCreator), { reactStrictMode: true });
        const vm = output.result.current;
        expect(vm.isDisposed).toStrictEqual(false);
    });

    describe("for a render that is never committed", () => {
        const never = new Promise<never>(() => {});
        function Suspends(): JSX.Element {
            throw never;
        }

        it("disposes the view-models it created after a while", () => {
            const created: TestViewModel[] = [];
            function Owner(): JSX.Element {
                useCreateAutoDisposedViewModel(() => {
                    const vm = new TestViewModel({ initial: 0 });
                    created.push(vm);
                    return vm;
                });
                return <div />;
            }
            // A sibling suspending on mount throws away the render that mounted the owner, which never commits.
            render(
                <Suspense fallback={<div>loading</div>}>
                    <Owner />
                    <Suspends />
                </Suspense>,
            );
            expect(created.length).toBeGreaterThan(0);
            expect(created.some((vm) => vm.isDisposed)).toBe(false);

            vi.advanceTimersByTime(5000);
            expect(created.every((vm) => vm.isDisposed)).toBe(true);
        });

        it("leaves the view-model of a committed render alone", () => {
            const { result } = renderHook(() =>
                useCreateAutoDisposedViewModel(() => new TestViewModel({ initial: 0 })),
            );
            vi.advanceTimersByTime(10000);
            expect(result.current.isDisposed).toBe(false);
        });
    });
});
