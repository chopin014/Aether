/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React from "react";
import { render, screen, waitFor, within } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { composeStories } from "@storybook/react-vite";
import { describe, it, expect, vi } from "vitest";

import * as stories from "./RoomListItemView.stories";
import { MockViewModel } from "../../../../core/viewmodel";
import { registerTranslations, setLocale } from "../../../../core/i18n/i18n";
import pt from "../../../../i18n/strings/pt_BR.json";
import type { VoiceUserMenuViewSnapshot } from "../../../../desktop/VoiceUserMenuView";

const {
    Default,
    DesktopActiveThread,
    Selected,
    Bold,
    WithNotification,
    WithMention,
    WithVoiceCall,
    WithVideoCall,
    Invitation,
    UnsentMessage,
    NoMessagePreview,
    GroupConversation,
    WithHoverMenu,
    WithoutHoverMenu,
    DesktopVoiceParticipantSpeaking,
    DesktopVoiceChannelOccupied,
    DesktopChannelWithIcon,
    DesktopVoiceParticipantsSilent,
    DesktopVoiceParticipantsMultipleSpeaking,
    DesktopVoiceParticipantsMutedAndDeafened,
    DesktopVoiceParticipantScreenSharing,
    DesktopPrivateChannel,
    DesktopPrivateVoiceChannel,
    DesktopMutedChannel,
    DesktopUnreadChannel,
    DesktopChannelWithMentions,
    DesktopSelectedChannel,
    DesktopServerFolder,
    DesktopOpenServerFolder,
    DesktopServerFolderWithMention,
    DesktopChannelInFolder,
} = composeStories(stories);

describe("<RoomListItemView />", () => {
    it("says how many people are in a group conversation, unless a message preview shows", () => {
        const { rerender } = render(<GroupConversation />);
        expect(screen.getByText("5 members")).toBeVisible();
        rerender(<GroupConversation messagePreview="Alice: see you" />);
        expect(screen.queryByText("5 members")).not.toBeInTheDocument();
        rerender(<GroupConversation memberCount={1} />);
        expect(screen.getByText("1 member")).toBeVisible();
    });
    it("focuses the active thread independently from opening its parent channel", async () => {
        const onOpen = vi.fn();
        const onRoom = vi.fn();
        render(<DesktopActiveThread onOpenActiveThread={onOpen} onOpenRoom={onRoom} />);
        const thread = screen.getByRole("button", { name: "Open thread Release planning" });
        expect(thread).toHaveAttribute("aria-current", "true");
        await userEvent.click(thread);
        expect(onOpen).toHaveBeenCalledOnce();
        expect(onRoom).not.toHaveBeenCalled();
    });
    it("renders actual members beneath a voice channel and opens their profile separately from joining", async () => {
        const user = userEvent.setup();
        const onProfile = vi.fn();
        render(
            <Default
                channelKind="voice"
                callParticipants={[
                    { userId: "@alice:example.org", name: "Alice" },
                    { userId: "@bob:example.org", name: "Bob" },
                ]}
                onViewCallParticipant={onProfile}
            />,
        );
        const group = screen.getByRole("group", { name: "People in General" });
        expect(group).toBeVisible();
        await user.click(screen.getByRole("button", { name: "Bob" }));
        expect(onProfile).toHaveBeenCalledWith("@bob:example.org");
    });

    it("opens a voice participant's menu on right click and marks people muted for this user", async () => {
        const user = userEvent.setup();
        const menu = Object.assign(
            new MockViewModel<VoiceUserMenuViewSnapshot>({
                userId: "@bob:example.org",
                displayName: "Bob",
                isSelf: false,
                canMention: true,
                canMessage: true,
                canCall: false,
                volumePercent: 100,
                muted: true,
                soundboardMuted: false,
                videoDisabled: false,
                microphoneMuted: false,
                deafened: false,
                canVerify: false,
                isIgnored: false,
                inviteServers: [],
                roles: [],
                moveDestinations: [],
                canDisconnect: false,
                canChangeNickname: false,
            }),
            {
                viewProfile: vi.fn(),
                mention: vi.fn(),
                message: vi.fn(),
                startCall: vi.fn(),
                setVolume: vi.fn(),
                toggleMuted: vi.fn(),
                toggleSoundboardMuted: vi.fn(),
                toggleVideoDisabled: vi.fn(),
                toggleMicrophoneMuted: vi.fn(),
                toggleDeafened: vi.fn(),
                editProfile: vi.fn(),
                verify: vi.fn(),
                inviteToServer: vi.fn(),
                copyUserId: vi.fn(),
                toggleIgnore: vi.fn(),
                setRole: vi.fn(),
                moveTo: vi.fn(),
                disconnect: vi.fn(),
                toggleServerMuted: vi.fn(),
                toggleServerDeafened: vi.fn(),
                changeNickname: vi.fn(),
            },
        );
        const openMenu = vi.fn(() => menu);
        const closeMenu = vi.fn();
        render(
            <Default
                channelKind="voice"
                callParticipants={[
                    { userId: "@alice:example.org", name: "Alice" },
                    { userId: "@bob:example.org", name: "Bob", isLocallyMuted: true },
                ]}
                openCallParticipantMenu={openMenu}
                closeCallParticipantMenu={closeMenu}
            />,
        );
        const bob = screen.getByRole("button", { name: "Bob" });
        expect(within(bob).getByTestId("participant-locally-muted")).toBeInTheDocument();
        expect(bob).toHaveAttribute("aria-expanded", "false");

        await user.pointer({ keys: "[MouseRight]", target: bob });
        expect(openMenu).toHaveBeenCalledWith("@bob:example.org");
        expect(screen.getByRole("menu", { name: "Options for Bob" })).toBeVisible();
        expect(bob).toHaveAttribute("aria-expanded", "true");

        await user.keyboard("{Escape}");
        expect(closeMenu).toHaveBeenCalledOnce();
        expect(screen.queryByRole("menu", { name: "Options for Bob" })).toBeNull();
    });

    it("shows how long an occupied voice channel has had people in it", async () => {
        vi.useFakeTimers({ now: new Date("2026-10-23T12:00:00Z"), toFake: ["Date", "setInterval", "clearInterval"] });
        try {
            render(<DesktopVoiceChannelOccupied callStartedAt={Date.now() - 754_000} />);
            expect(screen.getByText("12:34")).toHaveAttribute("title", "People have been here for 12:34");
            // The channel's own icon replaces the call decoration
            expect(screen.queryByTestId("notification-decoration")?.querySelector("svg")).toBeFalsy();

            vi.advanceTimersByTime(3_600_000);
            expect(await screen.findByText("1:12:34")).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(["text", "voice"] as const)("keeps a %s channel's symbol before its custom icon", (kind) => {
        const { container } = render(<DesktopChannelWithIcon channelKind={kind} />);
        const icon = container.querySelector("img");
        expect(icon).toHaveAttribute("src", DesktopChannelWithIcon.args.channelIconUrl);
        // Any image can belong to either kind of channel, so the symbol still says which one it is
        expect(icon?.previousElementSibling).toContainElement(screen.getByTestId(`channel-kind-${kind}`));
        expect(icon?.parentElement?.nextElementSibling).toHaveTextContent("General");
    });

    it.each([
        ["text", DesktopPrivateChannel],
        ["voice", DesktopPrivateVoiceChannel],
    ] as const)("marks a private %s channel with a lock and says so", (kind, Story) => {
        render(<Story />);
        const symbol = screen.getByTestId(`channel-kind-${kind}`).parentElement;
        expect(symbol).toContainElement(screen.getByTestId("channel-private"));
        expect(screen.getByRole("option")).toHaveAccessibleDescription("Private channel");
        expect(screen.getByRole("option")).not.toHaveAccessibleName(/Private/);
    });

    it("leaves an open channel without a lock", () => {
        render(<Default channelKind="text" />);
        expect(screen.queryByTestId("channel-private")).toBeNull();
        expect(screen.getByRole("option")).not.toHaveAccessibleDescription();
    });

    it("dims a muted channel instead of showing a bell", () => {
        render(<DesktopMutedChannel />);
        expect(screen.getByTestId("room-name").closest("[class*='mutedChannel']")).not.toBeNull();
        expect(screen.queryByTestId("notification-decoration")).toBeNull();
    });

    it("doesn't dim a muted voice channel", () => {
        render(<DesktopMutedChannel channelKind="voice" />);
        expect(screen.getByTestId("room-name").closest("[class*='mutedChannel']")).toBeNull();
    });

    it("keeps an occupied channel's duration in view on a selected row, with its buttons only when pointed at", () => {
        const { container } = render(
            <DesktopVoiceChannelOccupied
                isSelected={true}
                notification={{ ...DesktopVoiceChannelOccupied.args.notification!, callType: undefined }}
                canInvite={true}
            />,
        );
        expect(container.querySelector("time")).not.toBeNull();
        expect(container.querySelector("[class*='channelActions']")?.getAttribute("class")).toMatch(/withDecoration/);
    });

    it("marks an unread channel at its edge without a count", () => {
        render(<DesktopUnreadChannel />);
        expect(screen.getByTestId("channel-unread")).toBeInTheDocument();
        expect(screen.queryByTestId("channel-mentions")).toBeNull();
        expect(screen.queryByTestId("notification-decoration")).toBeNull();
    });

    it("counts mentions in a channel", () => {
        render(<DesktopChannelWithMentions />);
        expect(screen.getByTestId("channel-mentions")).toHaveTextContent("3");
    });

    it("caps a channel's mention count", () => {
        render(<DesktopChannelWithMentions mentionCount={250} />);
        expect(screen.getByTestId("channel-mentions")).toHaveTextContent("99+");
    });

    it("counts a mention it has no count for as one", () => {
        render(<DesktopChannelWithMentions mentionCount={undefined} />);
        expect(screen.getByTestId("channel-mentions")).toHaveTextContent("1");
    });

    it("keeps a channel's badge when it has no buttons to show instead", () => {
        const { container } = render(
            <DesktopChannelWithMentions canInvite={false} canEditChannel={false} showMoreOptionsMenu={true} />,
        );
        expect(container.querySelector("[class*='hoverMenu']")).toBeNull();
        expect(screen.getByTestId("channel-mentions")).toBeInTheDocument();
    });

    it("names the row's buttons after the channel and runs them from the keyboard", async () => {
        const user = userEvent.setup();
        const onInvite = DesktopSelectedChannel.args.onInvite as ReturnType<typeof vi.fn>;
        onInvite.mockClear();
        const { container } = render(<DesktopSelectedChannel />);
        const invite = container.querySelector<HTMLButtonElement>('[aria-label="Invite people to boas-vindas"]')!;
        // Compound names an icon button by its tooltip, so the tooltip carries the channel's name too.
        expect(invite).not.toHaveAttribute("aria-labelledby");
        invite.focus();
        await user.keyboard("{Enter}");
        expect(onInvite).toHaveBeenCalled();
    });

    it("invites to and edits a channel from its row without opening it", async () => {
        const user = userEvent.setup();
        const { container } = render(<DesktopSelectedChannel />);
        // The row's own role makes its buttons presentational, so they are found by their label.
        await user.click(container.querySelector('[aria-label="Invite people to boas-vindas"]')!);
        expect(DesktopSelectedChannel.args.onInvite).toHaveBeenCalled();
        await user.click(container.querySelector('[aria-label="Edit boas-vindas"]')!);
        expect(DesktopSelectedChannel.args.onEditChannel).toHaveBeenCalled();
        expect(DesktopSelectedChannel.args.onOpenRoom).not.toHaveBeenCalled();
    });

    it("offers only the channel actions the person may take", () => {
        const { container } = render(<DesktopSelectedChannel canInvite={false} canEditChannel={false} />);
        expect(container.querySelector('[aria-label^="Invite people"]')).toBeNull();
        expect(container.querySelector('[aria-label="Edit boas-vindas"]')).toBeNull();
    });

    it("replaces the room options menus on a channel row", () => {
        const { container } = render(<DesktopSelectedChannel showMoreOptionsMenu={true} showNotificationMenu={true} />);
        expect(container.querySelector('[aria-label="More Options"]')).toBeNull();
        expect(container.querySelector('[aria-label="Notification options"]')).toBeNull();
        expect(container.querySelector('[aria-label="Invite people to boas-vindas"]')).not.toBeNull();
    });

    it.each(["before", "after"] as const)("shows where a dragged channel would land: %s", (side) => {
        render(<DesktopSelectedChannel dropIndicator={side} />);
        expect(screen.getByRole("option").className).toMatch(side === "before" ? /dropBefore/ : /dropAfter/);
    });

    it("marks an occupied voice channel with a custom icon through its symbol", () => {
        render(
            <DesktopVoiceChannelOccupied
                channelIconUrl={DesktopChannelWithIcon.args.channelIconUrl}
                callStartedAt={Date.now()}
            />,
        );
        expect(screen.getByTestId("channel-kind-voice").getAttribute("class")).toMatch(/occupied/);
    });

    it("shows no duration while a voice channel is empty", () => {
        render(<Default channelKind="voice" callStartedAt={Date.now()} />);
        expect(document.querySelector("time")).toBeNull();
    });

    it("marks only the participants who are speaking", () => {
        render(<DesktopVoiceParticipantsMultipleSpeaking />);
        const alice = screen.getByRole("button", { name: "Alice (speaking)" });
        const bob = screen.getByRole("button", { name: "Bob" });
        const charlie = screen.getByRole("button", { name: "Charlie (speaking)" });

        expect(alice).toHaveAttribute("data-speaking", "true");
        expect(charlie).toHaveAttribute("data-speaking", "true");
        expect(bob).not.toHaveAttribute("data-speaking");
        // The visible name stays the plain display name
        expect(screen.queryByText("Alice (speaking)")).toBeNull();
        // Speaking changes must not be announced as they happen
        expect(document.querySelector("[aria-live]")).toBeNull();
    });

    it("names muted and deafened participants without announcing the change", () => {
        render(<DesktopVoiceParticipantsMutedAndDeafened />);
        expect(screen.getByRole("button", { name: "Alice (speaking)" })).toBeVisible();
        expect(screen.getByRole("button", { name: "Bob (muted)" })).toBeVisible();
        expect(screen.getByRole("button", { name: "Charlie (muted and deafened)" })).toBeVisible();
        expect(screen.getByText("Charlie")).toBeVisible();
        expect(document.querySelector("[aria-live]")).toBeNull();
    });

    it.each([
        { isMuted: false, isDeafened: false, label: "Alice" },
        { isMuted: true, isDeafened: false, label: "Alice (muted)" },
        { isMuted: false, isDeafened: true, label: "Alice (deafened)" },
        { isMuted: true, isDeafened: true, label: "Alice (muted and deafened)" },
    ])("shows the active voice icons for $label", ({ isMuted, isDeafened, label }) => {
        render(
            <Default
                channelKind="voice"
                callParticipants={[{ userId: "@alice:example.org", name: "Alice", isMuted, isDeafened }]}
            />,
        );
        const participant = within(screen.getByRole("button", { name: label }));
        expect(!!participant.queryByTestId("participant-muted")).toBe(isMuted);
        expect(!!participant.queryByTestId("participant-deafened")).toBe(isDeafened);
    });

    it("marks people sharing their screen as LIVE, and says so in their name", () => {
        render(<DesktopVoiceParticipantScreenSharing />);
        const alice = within(screen.getByRole("button", { name: "Alice (speaking), sharing their screen" }));
        const bob = within(screen.getByRole("button", { name: "Bob (muted), sharing their screen" }));
        const charlie = within(screen.getByRole("button", { name: "Charlie" }));
        expect(alice.getByTestId("participant-live")).toHaveTextContent("LIVE");
        // The badge is folded into the name rather than read out twice.
        expect(alice.getByTestId("participant-live")).toHaveAttribute("aria-hidden", "true");
        expect(bob.getByTestId("participant-live")).toBeVisible();
        expect(bob.getByTestId("participant-muted")).toBeVisible();
        expect(charlie.queryByTestId("participant-live")).toBeNull();
    });

    it.each([
        { isServerMuted: true, isServerDeafened: false, label: "Alice (muted by a moderator)" },
        { isServerMuted: true, isServerDeafened: true, label: "Alice (deafened by a moderator)" },
    ])("shows a moderator's mute in red for $label", ({ isServerMuted, isServerDeafened, label }) => {
        render(
            <Default
                channelKind="voice"
                callParticipants={[
                    {
                        userId: "@alice:example.org",
                        name: "Alice",
                        isMuted: true,
                        isDeafened: true,
                        isServerMuted,
                        isServerDeafened,
                    },
                ]}
            />,
        );
        const participant = within(screen.getByRole("button", { name: label }));
        // The moderator's icon replaces the person's own, never shown twice.
        expect(participant.getByTestId("participant-server-muted")).toBeVisible();
        expect(participant.queryByTestId("participant-muted")).toBeNull();
        expect(!!participant.queryByTestId("participant-server-deafened")).toBe(isServerDeafened);
        expect(!!participant.queryByTestId("participant-deafened")).toBe(!isServerDeafened);
        // Red, unlike the person's own grey icons.
        expect(participant.getByTestId("participant-server-muted").getAttribute("class")).toMatch(/byModerator/);
    });

    it("marks a voice channel whose people are not confirmed yet, and stops once they are", () => {
        const participants = [{ userId: "@alice:example.org", name: "Alice", isMuted: true }];
        const { rerender } = render(
            <Default channelKind="voice" callParticipants={participants} callPresencePending={true} />,
        );
        const row = screen.getByRole("option");
        expect(row).toHaveAttribute("data-presence-pending", "true");
        expect(row).toHaveAccessibleDescription("Checking who is here");
        const group = screen.getByRole("group", { name: /People in/ });
        expect(group).toHaveAttribute("aria-busy", "true");
        expect(group.className).toMatch(/participantsPending/);
        expect(screen.getByTestId("channel-kind-voice").parentElement?.className).toMatch(/presencePending/);
        // The last people known stay listed, with their icons, while they are checked.
        expect(screen.getByRole("button", { name: "Alice (muted)" })).toBeVisible();

        rerender(<Default channelKind="voice" callParticipants={participants} callPresencePending={false} />);
        expect(screen.getByRole("option")).not.toHaveAttribute("data-presence-pending");
        expect(screen.getByRole("option")).not.toHaveAttribute("aria-description");
        expect(screen.getByRole("group", { name: /People in/ })).not.toHaveAttribute("aria-busy");
        expect(screen.getByTestId("channel-kind-voice").parentElement?.className).not.toMatch(/presencePending/);
    });

    it("says in Brazilian Portuguese that a voice channel's people are being checked", () => {
        registerTranslations("pt-BR", pt);
        setLocale("pt-BR");
        try {
            render(<Default channelKind="voice" callParticipants={[]} callPresencePending={true} />);
            expect(screen.getByRole("option")).toHaveAccessibleDescription("Verificando quem está aqui");
        } finally {
            setLocale("en");
        }
    });

    it("says both that a voice channel is private and that its people are being checked", () => {
        render(<DesktopPrivateVoiceChannel callPresencePending={true} />);
        expect(screen.getByRole("option")).toHaveAccessibleDescription(/private channel.*checking who is here/i);
    });

    it("marks the user as still connecting, and nobody else", () => {
        render(
            <Default
                channelKind="voice"
                callParticipants={[
                    { userId: "@me:example.org", name: "Me", isConnecting: true },
                    { userId: "@alice:example.org", name: "Alice" },
                ]}
            />,
        );
        expect(screen.getByRole("button", { name: "Me" })).toHaveAttribute("data-connecting", "true");
        expect(screen.getByRole("button", { name: "Alice" })).not.toHaveAttribute("data-connecting");
    });

    it("shows no speaking indicator when everyone is silent", () => {
        render(<DesktopVoiceParticipantsSilent />);
        for (const name of ["Alice", "Bob"]) {
            const participant = screen.getByRole("button", { name });
            expect(participant).not.toHaveAttribute("data-speaking");
        }
        expect(document.querySelector("[data-speaking]")).toBeNull();
    });

    it("marks soundboard playback separately while the participant is also speaking", () => {
        const participant = {
            userId: "@alice:example.org",
            name: "Alice",
            isSpeaking: true,
            isSoundboardPlaying: true,
        };
        const { rerender } = render(<DesktopVoiceParticipantSpeaking callParticipants={[participant]} />);
        expect(screen.getByRole("button", { name: "Alice (speaking)" })).toHaveAttribute("data-soundboard", "true");
        rerender(
            <DesktopVoiceParticipantSpeaking callParticipants={[{ ...participant, isSoundboardPlaying: false }]} />,
        );
        expect(screen.getByRole("button", { name: "Alice (speaking)" })).not.toHaveAttribute("data-soundboard");
    });

    it("clears the speaking indicator when a participant stops talking", () => {
        const participants = [{ userId: "@alice:example.org", name: "Alice", isSpeaking: true }];
        const { rerender } = render(<DesktopVoiceParticipantSpeaking callParticipants={participants} />);
        expect(screen.getByRole("button", { name: "Alice (speaking)" })).toHaveAttribute("data-speaking", "true");

        rerender(<DesktopVoiceParticipantSpeaking callParticipants={[{ ...participants[0], isSpeaking: false }]} />);
        expect(screen.getByRole("button", { name: "Alice" })).not.toHaveAttribute("data-speaking");
    });

    it.each(["text", "voice"] as const)("renders a %s channel without a message preview or profile avatar", (kind) => {
        render(<Default channelKind={kind} renderAvatar={() => <span>Profile avatar</span>} />);
        expect(screen.getByRole("option", { name: "Open room General" })).toBeVisible();
        expect(screen.queryByText("Profile avatar")).not.toBeInTheDocument();
        expect(screen.queryByText("Alice: Hey everyone!")).not.toBeInTheDocument();
    });

    it("renders Default story", () => {
        const { container } = render(<Default />);
        expect(container).toMatchSnapshot();
    });

    it("renders Selected story", () => {
        const { container } = render(<Selected />);
        expect(container).toMatchSnapshot();
    });

    it("renders Bold story", () => {
        const { container } = render(<Bold />);
        expect(container).toMatchSnapshot();
    });

    it("renders WithNotification story", () => {
        const { container } = render(<WithNotification />);
        expect(container).toMatchSnapshot();
    });

    it("renders WithMention story", () => {
        const { container } = render(<WithMention />);
        expect(container).toMatchSnapshot();
    });

    it("renders WithVoiceCall story", () => {
        const { container } = render(<WithVoiceCall />);
        expect(container).toMatchSnapshot();
    });

    it("renders WithVideoCall story", () => {
        const { container } = render(<WithVideoCall />);
        expect(container).toMatchSnapshot();
    });

    it("renders Invitation story", () => {
        const { container } = render(<Invitation />);
        expect(container).toMatchSnapshot();
    });

    it("renders UnsentMessage story", () => {
        const { container } = render(<UnsentMessage />);
        expect(container).toMatchSnapshot();
    });

    it("renders NoMessagePreview story", () => {
        const { container } = render(<NoMessagePreview />);
        expect(container).toMatchSnapshot();
    });

    it("renders WithHoverMenu story", () => {
        const { container } = render(<WithHoverMenu />);
        expect(container).toMatchSnapshot();
    });

    it("should call onOpenRoom when clicked", async () => {
        const user = userEvent.setup();
        render(<Default />);

        await user.click(screen.getByRole("option"));
        expect(Default.args.onOpenRoom).toHaveBeenCalled();
    });

    describe("opening on press", () => {
        it("opens once, as the primary mouse button goes down", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<Default opensOnPress={true} onOpenRoom={onOpenRoom} />);
            const row = screen.getByRole("option");

            await user.pointer({ keys: "[MouseLeft>]", target: row });
            expect(onOpenRoom).toHaveBeenCalledTimes(1);
            // The click that ends the same press does not open it again.
            await user.pointer({ keys: "[/MouseLeft]", target: row });
            expect(onOpenRoom).toHaveBeenCalledTimes(1);
        });

        it("waits for the click when opening on press is off", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<Default opensOnPress={false} onOpenRoom={onOpenRoom} />);
            const row = screen.getByRole("option");

            await user.pointer({ keys: "[MouseLeft>]", target: row });
            expect(onOpenRoom).not.toHaveBeenCalled();
            await user.pointer({ keys: "[/MouseLeft]", target: row });
            expect(onOpenRoom).toHaveBeenCalledTimes(1);
        });

        it("leaves touch to the click", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<Default opensOnPress={true} onOpenRoom={onOpenRoom} />);
            const row = screen.getByRole("option");

            await user.pointer({ keys: "[TouchA>]", target: row });
            expect(onOpenRoom).not.toHaveBeenCalled();
            await user.pointer({ keys: "[/TouchA]", target: row });
            expect(onOpenRoom).toHaveBeenCalledTimes(1);
        });

        it("does not open on the right button", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<Default opensOnPress={true} onOpenRoom={onOpenRoom} />);

            await user.pointer({ keys: "[MouseRight>]", target: screen.getByRole("option") });
            expect(onOpenRoom).not.toHaveBeenCalled();
        });

        it("leaves a modified click to the click", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<Default opensOnPress={true} onOpenRoom={onOpenRoom} />);
            const row = screen.getByRole("option");

            await user.keyboard("{Control>}");
            await user.pointer({ keys: "[MouseLeft>]", target: row });
            expect(onOpenRoom).not.toHaveBeenCalled();
            await user.pointer({ keys: "[/MouseLeft]", target: row });
            await user.keyboard("{/Control}");
            expect(onOpenRoom).toHaveBeenCalledTimes(1);
        });

        it("still opens from the keyboard after a press that was dragged off the row", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<Default opensOnPress={true} onOpenRoom={onOpenRoom} />);
            const row = screen.getByRole("option");

            // The press opens the room; released elsewhere, it leaves no click behind.
            await user.pointer({ keys: "[MouseLeft>]", target: row });
            await user.pointer({ keys: "[/MouseLeft]", target: document.body });
            expect(onOpenRoom).toHaveBeenCalledTimes(1);

            row.focus();
            await user.keyboard("{Enter}");
            expect(onOpenRoom).toHaveBeenCalledTimes(2);
        });

        it("leaves folders to the click", async () => {
            const onOpenRoom = vi.fn();
            const user = userEvent.setup();
            render(<DesktopServerFolder opensOnPress={true} onOpenRoom={onOpenRoom} />);
            const row = screen.getByRole("option", { name: "Advocacy" });

            await user.pointer({ keys: "[MouseLeft>]", target: row });
            expect(onOpenRoom).not.toHaveBeenCalled();
            await user.pointer({ keys: "[/MouseLeft]", target: row });
            expect(onOpenRoom).toHaveBeenCalledTimes(1);
        });
    });

    it("tells the view model when someone points at or focuses the room", async () => {
        const user = userEvent.setup();
        render(<Default />);

        await user.hover(screen.getByRole("option"));
        expect(Default.args.onIntentToOpen).toHaveBeenCalled();
    });

    it("should have aria-selected true when selected", () => {
        render(<Selected />);
        expect(screen.getByRole("option")).toHaveAttribute("aria-selected", "true");
    });

    it("should have aria-selected false when not selected", () => {
        render(<Default />);
        expect(screen.getByRole("option")).toHaveAttribute("aria-selected", "false");
    });

    it("should have tabIndex -1 when not focused", () => {
        render(<Default />);
        expect(screen.getByRole("option")).toHaveAttribute("tabIndex", "-1");
    });

    it("should call onFocus when focused", () => {
        render(<Default />);
        screen.getByRole("option").focus();
        expect(Default.args.onFocus).toHaveBeenCalled();
    });

    it("should display notification decoration when present", () => {
        render(<WithNotification />);
        expect(screen.getByTestId("notification-decoration")).toBeInTheDocument();
    });

    it.each([
        [false, "Open room General with at least 4 unread messages."],
        [true, "Open room General with at least 4 unread mentions."],
    ])("should say a count is only a lower bound (mention: %s)", (isMention, label) => {
        render(
            <WithNotification
                notification={{ ...WithNotification.args.notification!, isMention, count: 4, countIsLowerBound: true }}
            />,
        );
        expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
        expect(screen.getByText("4+")).toBeInTheDocument();
    });

    it("should hide notification decoration when not present", () => {
        render(<Default />);
        expect(screen.queryByTestId("notification-decoration")).toBeNull();
    });

    it("should show hover menu when showMoreOptionsMenu is true", () => {
        const { container } = render(<WithHoverMenu />);
        expect(container.querySelector('[aria-label="More Options"]')).not.toBeNull();
    });

    it("should hide hover menu when showMoreOptionsMenu is false", () => {
        const { container } = render(<WithoutHoverMenu />);
        expect(container.querySelector('[aria-label="More Options"]')).toBeNull();
    });

    it("reveals the hover menu on keyboard focus and clears it when focus leaves", async () => {
        // isFocused focuses the row via the keyboard on mount, so the hover menu is revealed.
        const { container } = render(<WithHoverMenu isFocused={true} />);
        const option = screen.getByRole("option");
        const moreButton = container.querySelector('[aria-label="More Options"]');

        expect(option.className).toMatch(/keyboardActive/);
        expect(moreButton).toBeVisible();

        // Focus leaving the row hides the menu again.
        option.blur();
        await waitFor(() => expect(option.className).not.toMatch(/keyboardActive/));
        expect(moreButton).not.toBeVisible();
    });
});

describe("<RoomListItemView /> for a nested server", () => {
    it("draws a closed folder named by its server, which opens in place", async () => {
        const onOpenRoom = vi.fn();
        render(<DesktopServerFolder onOpenRoom={onOpenRoom} />);
        const row = screen.getByRole("option", { name: "Advocacy" });
        expect(row).toHaveAttribute("aria-expanded", "false");
        expect(row).toHaveAccessibleDescription("Folder");
        expect(screen.getByTestId("server-folder-closed")).toBeInTheDocument();
        await userEvent.click(row);
        expect(onOpenRoom).toHaveBeenCalled();
    });

    it("draws an open folder", () => {
        render(<DesktopOpenServerFolder />);
        expect(screen.getByRole("option", { name: "Advocacy" })).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByTestId("server-folder-open")).toBeInTheDocument();
    });

    it("opens the server itself from its button, without opening or closing the folder", async () => {
        const onOpenRoom = vi.fn();
        const onOpenFolder = vi.fn();
        const { container } = render(<DesktopServerFolder onOpenRoom={onOpenRoom} onOpenFolder={onOpenFolder} />);
        // The button shows while the folder is pointed at.
        await userEvent.hover(screen.getByRole("option", { name: "Advocacy" }));
        await userEvent.click(container.querySelector('[aria-label="Open Advocacy"]')!);
        expect(onOpenFolder).toHaveBeenCalled();
        expect(onOpenRoom).not.toHaveBeenCalled();
    });

    it("has no expand state for a folder that only opens as its own server", () => {
        render(<DesktopServerFolder folder={{ expanded: false, canExpand: false }} />);
        expect(screen.getByRole("option", { name: "Advocacy" })).not.toHaveAttribute("aria-expanded");
    });

    it("shows the news and mentions inside a folder", () => {
        render(<DesktopServerFolderWithMention />);
        expect(screen.getByRole("option", { name: "Advocacy, 2 mentions" })).toBeInTheDocument();
        expect(screen.getByTestId("channel-mentions")).toHaveTextContent("2");
        expect(screen.getByTestId("channel-unread")).toBeInTheDocument();
    });

    it("indents a channel inside an open folder", () => {
        render(<DesktopChannelInFolder />);
        expect(screen.getByRole("option").className).toMatch(/nested/);
        render(<Default channelKind="text" />);
        expect(screen.getAllByRole("option")[1].className).not.toMatch(/nested/);
    });
});
