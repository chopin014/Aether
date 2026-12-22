/*
 * Copyright 2024 New Vector Ltd.
 * Copyright 2024 The Matrix.org Foundation C.I.C.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React from "react";
import { render, createEvent, fireEvent, waitFor } from "test-utils-rtl";
import fetchMock from "@fetch-mock/vitest";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import ImageView from "./ImageView";
import { FileDownloader } from "../../../utils/FileDownloader";
import Modal from "../../../Modal";
import ErrorDialog from "../dialogs/ErrorDialog";

vi.mock("../../../utils/FileDownloader");

describe("<ImageView />", () => {
    afterEach(() => {
        vi.resetAllMocks();
        vi.restoreAllMocks();
    });

    it("renders correctly", () => {
        const { container } = render(<ImageView src="https://example.com/image.png" onFinished={vi.fn()} />);
        expect(container).toMatchSnapshot();
    });

    it("should download on click", async () => {
        fetchMock.get("https://example.com/image.png", "TESTFILE");
        const { getByRole } = render(
            <ImageView src="https://example.com/image.png" name="filename.png" onFinished={vi.fn()} />,
        );
        fireEvent.click(getByRole("button", { name: "Download" }));
        await waitFor(() =>
            expect(vi.mocked(FileDownloader).mock.instances[0].download).toHaveBeenCalledWith({
                blob: expect.anything(),
                name: "filename.png",
            }),
        );
        expect(fetchMock).toHaveFetched("https://example.com/image.png");
    });

    it("should use event as download source if given", async () => {
        stubClient();

        const event = new MatrixEvent({
            event_id: "$eventId",
            type: "m.image",
            content: {
                body: "fromEvent.png",
                url: "mxc://test.dummy/fromEvent.png",
                file_name: "filename.png",
            },
            origin_server_ts: new Date(2000, 0, 1, 0, 0, 0, 0).getTime(),
        });

        fetchMock.get("http://this.is.a.url/test.dummy/fromEvent.png", "TESTFILE");
        const { getByRole } = render(
            <ImageView src="https://test.dummy/fromSrc.png" name="fromName.png" onFinished={vi.fn()} mxEvent={event} />,
        );
        fireEvent.click(getByRole("button", { name: "Download" }));
        await waitFor(() =>
            expect(vi.mocked(FileDownloader).mock.instances[0].download).toHaveBeenCalledWith({
                blob: expect.anything(),
                name: "fromEvent.png",
            }),
        );
        expect(fetchMock).toHaveFetched("http://this.is.a.url/test.dummy/fromEvent.png");
    });

    it("should start download on Ctrl+S", async () => {
        fetchMock.get("https://example.com/image.png", "TESTFILE");

        const { container } = render(
            <ImageView src="https://example.com/image.png" name="filename.png" onFinished={vi.fn()} />,
        );

        const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
        dialog?.focus();

        fireEvent.keyDown(dialog!, { key: "s", code: "KeyS", ctrlKey: true });

        await waitFor(() => {
            expect(vi.mocked(FileDownloader).mock.instances[0].download).toHaveBeenCalledWith({
                blob: expect.anything(),
                name: "filename.png",
            });
        });

        expect(fetchMock).toHaveFetched("https://example.com/image.png");
    });

    it("should handle download errors", async () => {
        const modalSpy = vi.spyOn(Modal, "createDialog");
        fetchMock.get("https://example.com/image.png", { status: 500 });
        const { getByRole } = render(
            <ImageView src="https://example.com/image.png" name="filename.png" onFinished={vi.fn()} />,
        );
        fireEvent.click(getByRole("button", { name: "Download" }));
        await waitFor(() =>
            expect(modalSpy).toHaveBeenCalledWith(
                ErrorDialog,
                expect.objectContaining({
                    title: "Download failed",
                }),
            ),
        );
    });

    describe("with a preview", () => {
        const preview = { src: "https://example.com/thumb.png", width: 800, height: 600 };
        const props = {
            src: "https://example.com/image.png",
            width: 4000,
            height: 3000,
            thumbnailInfo: { positionX: 10, positionY: 20, width: 400, height: 300 },
            preview,
            onFinished: vi.fn(),
        };

        beforeEach(() => {
            // The space for the picture: the largest it can be drawn is 2000 pixels wide
            vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2000);
            vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1800);
        });

        const previewImage = (container: HTMLElement): HTMLImageElement | null =>
            container.querySelector<HTMLImageElement>(".mx_ImageView_preview");
        const picture = (container: HTMLElement): HTMLImageElement =>
            container.querySelector<HTMLImageElement>(".mx_ImageView_image")!;

        function arrive(image: HTMLImageElement, width: number, height: number): void {
            Object.defineProperty(image, "naturalWidth", { value: width });
            Object.defineProperty(image, "naturalHeight", { value: height });
            fireEvent.load(image);
        }

        /** Moves the picture with the mouse, and does not let go. */
        function drag(image: HTMLImageElement, x: number, y: number): void {
            const at = (event: Event, pageX: number, pageY: number): Event =>
                Object.defineProperties(event, { pageX: { value: pageX }, pageY: { value: pageY } });
            fireEvent(image, at(createEvent.mouseDown(image, { button: 0 }), 0, 0));
            fireEvent(image, at(createEvent.mouseMove(image), x, y));
        }

        const placeOf = (image: HTMLImageElement): string[] =>
            [...image.style.transform.matchAll(/translate[XY]\((.*?)\)/g)].map((match) => match[1]);

        it("shows it at the size of the picture before the picture arrives", () => {
            const { container } = render(<ImageView {...props} />);
            const { style } = picture(container);
            expect(previewImage(container)!.src).toBe("https://example.com/thumb.png");
            expect(previewImage(container)!.style.cssText).toBe(style.cssText);
            expect([style.width, style.height]).toEqual(["4000px", "3000px"]);
            expect(style.transform).toContain("scale(0.475)");
            expect(style.transform).toContain("translateX(0px)");
        });

        it("puts the picture in its place, with the zoom kept", () => {
            const { container, getByRole } = render(<ImageView {...props} />);
            fireEvent.click(getByRole("button", { name: "Zoom in" }));
            expect(picture(container).style.transform).toContain("scale(0.575)");

            arrive(picture(container), 4000, 3000);

            const { style } = picture(container);
            expect(previewImage(container)).toBeNull();
            expect(style.width).toBe("");
            expect(style.transform).toContain("scale(0.575)");
        });

        it("fits the picture again when it is not the size the sender said", () => {
            const { container } = render(<ImageView {...props} />);
            arrive(picture(container), 8000, 6000);
            expect(picture(container).style.transform).toContain("scale(0.2375)");
        });

        it.each([
            ["centers a picture of another size again", 800, 600, ["0px", "0px"]],
            ["leaves the picture where the preview was moved to", 4000, 3000, ["700px", "50px"]],
        ])("%s", (_name, width, height, place) => {
            const { container, getByRole } = render(<ImageView {...props} />);
            fireEvent.click(getByRole("button", { name: "Zoom in" }));
            drag(picture(container), 700, 50);
            expect(placeOf(picture(container))).toEqual(["700px", "50px"]);

            arrive(picture(container), width, height);
            expect(placeOf(picture(container))).toEqual(place);
        });

        it.each([
            ["no size", { width: undefined, height: undefined }],
            ["a size of another shape", { width: 3000, height: 4000 }],
            ["a size that makes no sense", { width: -4000, height: -3000 }],
        ])("waits for the picture when the sender gave %s", (_name, size) => {
            const { container } = render(<ImageView {...props} {...size} />);
            expect(previewImage(container)).toBeNull();
            expect(picture(container).style.transform).toContain("scale(0)");

            arrive(picture(container), 4000, 3000);
            expect(picture(container).style.transform).toContain("scale(0.475)");
        });
    });
});
