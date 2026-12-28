import React from "react";
import { composeStories } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@test-utils";

import * as stories from "./LinkPreviewsView.stories";

const {
    Default,
    Video,
    VideoInCall,
    VideoPost,
    VideoShownInCall,
    RowInCall,
    WithoutPicture,
    Compact,
    SquarePicture,
    Ask,
    Loading,
    Unavailable,
    OfferAlways,
    SeveralLinks,
} = composeStories(stories);

describe("LinkPreviewsView", () => {
    it.each([
        ["a page", Default],
        ["a video", VideoInCall],
        ["a link without a picture", WithoutPicture],
        ["a preview that came late", Compact],
        ["a square picture", SquarePicture],
        ["several links", SeveralLinks],
    ])("shows %s", async (_name, Story) => {
        const { container } = render(<Story />);
        // The blurred version goes once the picture is there.
        await waitFor(() => expect(container.querySelector("canvas")).toBeNull());
        expect(container).toMatchSnapshot();
    });

    it("always says where a link really leads", () => {
        render(<Default />);
        const link = screen.getByRole("link", { name: /^Design Builder/ });
        expect(link).toHaveAttribute("href", "https://example.org/design");
        expect(link).toHaveAttribute("rel", "noreferrer noopener");
        expect(screen.getByText("example.org")).toBeInTheDocument();
    });

    it("shows nothing when there are no links", () => {
        const { container } = render(<Default items={[]} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("asks before getting a preview, and can be stopped", () => {
        const show = fn();
        const cancel = fn();
        const { unmount } = render(<Ask show={show} />);
        fireEvent.click(screen.getByRole("button", { name: "Show" }));
        expect(show).toHaveBeenCalledWith("https://example.org/brand-kit");
        unmount();
        render(<Loading cancel={cancel} />);
        fireEvent.click(screen.getByRole("button", { name: "Stop loading the preview" }));
        expect(cancel).toHaveBeenCalledWith("https://example.org/brand-kit");
    });

    it("keeps the link when there is no preview", () => {
        render(<Unavailable />);
        expect(screen.getByRole("link", { name: "example.org" })).toBeInTheDocument();
        expect(screen.getByText("No preview for this site")).toBeInTheDocument();
    });

    it("offers to always show previews", () => {
        const answerAlways = fn();
        render(<OfferAlways answerAlways={answerAlways} />);
        fireEvent.click(screen.getByRole("button", { name: "Always" }));
        fireEvent.click(screen.getByRole("button", { name: "Not now" }));
        expect(answerAlways.mock.calls).toEqual([[true], [false]]);
    });

    it("shows the other links, and fewer again", () => {
        const toggleAll = fn();
        const { unmount } = render(<SeveralLinks toggleAll={toggleAll} />);
        fireEvent.click(screen.getByRole("button", { name: "3 more links" }));
        expect(toggleAll).toHaveBeenCalled();
        unmount();
        render(<SeveralLinks hiddenCount={0} expanded />);
        expect(screen.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
    });

    describe("videos", () => {
        const [video] = Video.args.items!;

        it("loads the player only once it is asked for", () => {
            const play = fn();
            const { container, unmount } = render(<Video play={play} />);
            expect(container.querySelector("iframe")).toBeNull();
            fireEvent.click(screen.getByRole("button", { name: "Play Never gonna give you up" }));
            expect(play).toHaveBeenCalledWith(video.url);
            unmount();
            render(<VideoInCall items={[{ ...video, player: "about:blank", watchTogether: "offer" }]} />);
            expect(screen.getByTitle("Never gonna give you up")).toHaveAttribute("sandbox");
            // It would be over the player's own buttons.
            expect(screen.queryByRole("button")).toBeNull();
        });

        it("leads to the site when it cannot play here", () => {
            const { container } = render(<Video items={[{ ...video, playable: undefined }]} />);
            expect(screen.queryByRole("button")).toBeNull();
            expect(container.querySelector("svg")).not.toBeNull();
        });

        it("does not draw a second play button", () => {
            const { container } = render(<Video items={[{ ...video, playable: undefined, drawnPlay: true }]} />);
            expect(container.querySelector("svg")).toBeNull();
        });

        it("keeps the words of a post while its video plays", () => {
            const play = fn();
            const { container, unmount } = render(<VideoPost play={play} />);
            // The picture has a play button drawn into it.
            expect(container.querySelector("svg")).toBeNull();
            fireEvent.click(screen.getByRole("button", { name: "Play Never gonna give you up" }));
            expect(play).toHaveBeenCalledWith(video.url);
            unmount();
            const [post] = VideoPost.args!.items!;
            // A small square one is not taken for the face of whoever wrote it.
            const small = render(
                <VideoPost items={[{ ...post, picture: { ...post.picture!, width: 320, height: 320 } }]} />,
            );
            expect(screen.getByRole("button", { name: "Play Never gonna give you up" })).toBeInTheDocument();
            small.unmount();
            render(<VideoPost items={[{ ...post, player: "about:blank" }]} />);
            expect(screen.getByTitle("Never gonna give you up")).toHaveAttribute("src", "about:blank");
            expect(screen.getByText(post.description!)).toBeInTheDocument();
        });

        it("offers to watch it together only in a call", () => {
            const watchTogether = fn();
            const { unmount } = render(<Video />);
            expect(screen.queryByText("Watch together")).toBeNull();
            unmount();
            render(<VideoInCall watchTogether={watchTogether} />);
            fireEvent.click(screen.getByRole("button", { name: "Watch together" }));
            expect(watchTogether).toHaveBeenCalledWith(video.url);
        });

        it("says whether it was added to the call", () => {
            const { unmount } = render(<VideoShownInCall />);
            expect(screen.getByRole("button", { name: "Added to the call" })).toHaveAttribute("aria-disabled", "true");
            unmount();
            render(<VideoShownInCall items={[{ ...video, watchTogether: "failed" }]} />);
            expect(screen.getByRole("button", { name: "Could not be added" })).toBeInTheDocument();
        });

        it("offers it in a row and on a picture too", () => {
            const watchTogether = fn();
            const { unmount } = render(<RowInCall watchTogether={watchTogether} />);
            fireEvent.click(screen.getByRole("button", { name: "Watch together" }));
            unmount();
            render(
                <VideoInCall
                    items={[{ ...video, video: false, watchTogether: "offer" }]}
                    watchTogether={watchTogether}
                />,
            );
            fireEvent.click(screen.getByRole("button", { name: "Watch together" }));
            expect(watchTogether).toHaveBeenCalledTimes(2);
        });
    });

    it("shows a post with the face of whoever wrote it", () => {
        const [page] = Default.args.items!;
        const picture = { ...page.picture!, width: 200, height: 200 };
        const { container } = render(<Default items={[{ ...page, post: true, picture }]} />);
        expect(container.querySelector("[data-post]")).toHaveTextContent(page.description!);
        expect(container.querySelector("[data-narrow]")).toBeNull();
    });

    it("shows a picture once it has loaded, and its blurred version until then or when it is broken", () => {
        const [page] = Default.args.items!;
        // An address that never loads by itself.
        const picture = { ...page.picture!, src: "about:blank" };
        const { container } = render(<Default items={[{ ...page, icon: undefined, picture }]} />);
        const image = container.querySelector("img")!;
        expect(container.querySelector("canvas")).not.toBeNull();
        fireEvent.load(image);
        expect(image).toHaveAttribute("data-loaded");
        expect(container.querySelector("canvas")).toBeNull();
        fireEvent.error(image);
        expect(container.querySelector("img")).toBeNull();
    });
});
