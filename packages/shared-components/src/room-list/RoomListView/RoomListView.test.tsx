/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React from "react";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { composeStories } from "@storybook/react-vite";
import { describe, it, expect, vi } from "vitest";

import * as stories from "./RoomListView.stories";

// Stable UUIDs so snapshots don't change between runs.
let uuidCounter = 0;
vi.spyOn(crypto, "randomUUID").mockImplementation(
    () => `00000000-0000-0000-0000-${String(++uuidCounter).padStart(12, "0")}` as ReturnType<typeof crypto.randomUUID>,
);

const {
    Default,
    DesktopChannels,
    Loading,
    Empty,
    EmptyServer,
    EmptyServerWithoutCreatePermission,
    InvitedServer,
    EmptyWithoutCreatePermission,
    WithActiveFilter,
    SmallFlatList,
    LargeFlatList,
    SmallSectionList,
    LargeSectionList,
    EmptyPeopleFilter,
    EmptyRoomsFilter,
    EmptyUnreadFilter,
    EmptyInvitesFilter,
    EmptyMentionsFilter,
    Toast,
} = composeStories(stories);

const renderWithMockContext = (component: React.ReactElement): ReturnType<typeof render> => {
    return render(component, {
        wrapper: ({ children }) => (
            <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 52 }}>
                {children}
            </VirtuosoMockContext.Provider>
        ),
    });
};

describe("<RoomListView />", () => {
    it("renders Default story", () => {
        const { container } = renderWithMockContext(<Default />);
        expect(container).toMatchSnapshot();
    });

    it("renders Loading story", () => {
        const { container } = renderWithMockContext(<Loading />);
        expect(container).toMatchSnapshot();
    });

    it("renders Empty story", () => {
        const { container } = renderWithMockContext(<Empty />);
        expect(container).toMatchSnapshot();
    });

    it("renders EmptyWithoutCreatePermission story", () => {
        const { container } = renderWithMockContext(<EmptyWithoutCreatePermission />);
        expect(container).toMatchSnapshot();
    });

    it("renders WithActiveFilter story", () => {
        const { container } = renderWithMockContext(<WithActiveFilter />);
        expect(container).toMatchSnapshot();
    });

    it("renders SmallFlatList story", () => {
        const { container } = renderWithMockContext(<SmallFlatList />);
        expect(container).toMatchSnapshot();
    });

    it("renders LargeFlatList story", () => {
        const { container } = renderWithMockContext(<LargeFlatList />);
        expect(container).toMatchSnapshot();
    });

    it("renders SmallSectionList story", () => {
        const { container } = renderWithMockContext(<SmallSectionList />);
        expect(container).toMatchSnapshot();
    });

    it("renders LargeSectionList story", () => {
        const { container } = renderWithMockContext(<LargeSectionList />);
        expect(container).toMatchSnapshot();
    });

    it("renders EmptyPeopleFilter story", () => {
        const { container } = renderWithMockContext(<EmptyPeopleFilter />);
        expect(container).toMatchSnapshot();
    });

    it("renders EmptyRoomsFilter story", () => {
        const { container } = renderWithMockContext(<EmptyRoomsFilter />);
        expect(container).toMatchSnapshot();
    });

    it("renders EmptyUnreadFilter story", () => {
        const { container } = renderWithMockContext(<EmptyUnreadFilter />);
        expect(container).toMatchSnapshot();
    });

    it("renders EmptyInvitesFilter story", () => {
        const { container } = renderWithMockContext(<EmptyInvitesFilter />);
        expect(container).toMatchSnapshot();
    });

    it("renders EmptyMentionsFilter story", () => {
        const { container } = renderWithMockContext(<EmptyMentionsFilter />);
        expect(container).toMatchSnapshot();
    });

    it("renders Toast story", () => {
        const { container } = renderWithMockContext(<Toast />);
        expect(container).toMatchSnapshot();
    });

    it("should call onToggleFilter when filter is clicked", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<Default />);

        await user.click(screen.getByRole("option", { name: "People" }));

        expect(Default.args.onToggleFilter).toHaveBeenCalled();
    });

    it("should call createRoom when New room button is clicked", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<Empty />);

        await user.click(screen.getByRole("button", { name: "New room" }));

        expect(Empty.args.createRoom).toHaveBeenCalled();
    });

    it("should call createChatRoom when Start chat button is clicked", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<Empty />);

        await user.click(screen.getByRole("button", { name: "Start chat" }));

        expect(Empty.args.createChatRoom).toHaveBeenCalled();
    });

    it("offers channel creation in an empty server", async () => {
        renderWithMockContext(<EmptyServer />);
        expect(screen.getByText("No channels yet")).toBeVisible();
        expect(screen.queryByRole("button", { name: "Start chat" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "New room" })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Create channel" }));
        expect(EmptyServer.args.createRoom).toHaveBeenCalled();
    });

    it("explains an empty server without offering creation to members without permission", () => {
        renderWithMockContext(<EmptyServerWithoutCreatePermission />);
        expect(screen.getByText("No channels are available yet.")).toBeVisible();
        expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("asks to accept a server's invitation to see its channels, without offering to create one", () => {
        renderWithMockContext(<InvitedServer />);
        expect(screen.getByText("Accept the invitation to see this server's channels.")).toBeVisible();
        expect(screen.queryByText("No channels yet")).not.toBeInTheDocument();
        expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("should call onToggleFilter when Show all chats is clicked in unread empty state", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<EmptyUnreadFilter />);

        await user.click(screen.getByRole("button", { name: "Show all chats" }));

        expect(EmptyUnreadFilter.args.onToggleFilter).toHaveBeenCalled();
    });

    it("should call onToggleFilter when See all activity is clicked in invites empty state", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<EmptyInvitesFilter />);

        await user.click(screen.getByRole("button", { name: "See all activity" }));

        expect(EmptyInvitesFilter.args.onToggleFilter).toHaveBeenCalled();
    });

    it("should call onToggleFilter when See all activity is clicked in mentions empty state", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<EmptyMentionsFilter />);

        await user.click(screen.getByRole("button", { name: "See all activity" }));

        expect(EmptyMentionsFilter.args.onToggleFilter).toHaveBeenCalled();
    });

    it("should call closeToast when close button is clicked on toast", async () => {
        const user = userEvent.setup();
        renderWithMockContext(<Toast />);

        await user.click(screen.getByRole("button", { name: "Close" }));

        expect(Toast.args.closeToast).toHaveBeenCalled();
    });
});

it("uses category navigation without Element primary filters in the desktop Space list", () => {
    renderWithMockContext(<DesktopChannels />);
    expect(screen.queryByRole("button", { name: "Unread" })).not.toBeInTheDocument();
    expect(screen.getByRole("treegrid")).toBeVisible();
});
