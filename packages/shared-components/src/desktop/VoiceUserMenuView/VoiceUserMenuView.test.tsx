import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../core/viewmodel";
import { VoiceUserMenuView, type VoiceUserMenuViewSnapshot } from "./VoiceUserMenuView";

const base: VoiceUserMenuViewSnapshot = {
    userId: "@bob:example.org",
    displayName: "Bob",
    isSelf: false,
    canMention: true,
    canMessage: true,
    canCall: true,
    volumePercent: 100,
    muted: false,
    soundboardMuted: false,
    videoDisabled: false,
    microphoneMuted: false,
    deafened: false,
    canVerify: true,
    isIgnored: false,
    inviteServers: [{ id: "!space:example.org", name: "Terra do boi gordo" }],
    roles: [
        { level: 100, label: "Admin", selected: false },
        { level: 50, label: "Moderator", selected: true },
        { level: 0, label: "Default", selected: false },
    ],
    moveDestinations: [],
    canDisconnect: false,
    canChangeNickname: false,
};

function makeVm(snapshot: Partial<VoiceUserMenuViewSnapshot> = {}) {
    return Object.assign(new MockViewModel<VoiceUserMenuViewSnapshot>({ ...base, ...snapshot }), {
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
    });
}

const names = (container: ParentNode = document): string[] =>
    [...container.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent ?? "");

describe("VoiceUserMenuView", () => {
    it("lists another person's entries in Discord's order", () => {
        render(<VoiceUserMenuView vm={makeVm()} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        expect(names()).toEqual([
            "Profile",
            "Mention",
            "Message",
            "Start call",
            "Mute",
            "Mute soundboard",
            "Disable video",
            "Verify",
            "Invite to server",
            "Copy user ID",
            "Ignore",
            "Roles",
        ]);
        expect(screen.getByRole("menu", { name: "Options for Bob" })).toBeInTheDocument();
        expect(screen.getByRole("slider", { name: "Volume for Bob" })).toHaveAttribute("max", "200");
    });

    it("offers the user's own microphone and deafen on their own menu", () => {
        const vm = makeVm({ isSelf: true, microphoneMuted: true, inviteServers: [], roles: [] });
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        expect(names()).toEqual(["Profile", "Mention", "Mute", "Deafen", "Edit profile", "Copy user ID"]);
        expect(screen.queryByRole("slider")).toBeNull();
        expect(screen.getByTestId("voice-user-menu-self-mute")).toHaveAttribute("aria-checked", "true");
        fireEvent.click(screen.getByTestId("voice-user-menu-self-deafen"));
        expect(vm.toggleDeafened).toHaveBeenCalledOnce();
    });

    it("closes before running an entry that leaves the menu, and keeps toggles open", () => {
        const vm = makeVm();
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={onClose} />);

        fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Mute" }));
        fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Mute soundboard" }));
        fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Disable video" }));
        expect(vm.toggleMuted).toHaveBeenCalledOnce();
        expect(vm.toggleSoundboardMuted).toHaveBeenCalledOnce();
        expect(vm.toggleVideoDisabled).toHaveBeenCalledOnce();
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole("menuitem", { name: "Message" }));
        expect(onClose).toHaveBeenCalledOnce();
        expect(vm.message).toHaveBeenCalledOnce();
    });

    it("shows the volume up to 200%", () => {
        const vm = makeVm({ volumePercent: 150 });
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        const slider = screen.getByRole("slider", { name: "Volume for Bob" });
        expect(slider).toHaveValue("150");
        expect(slider).toHaveAttribute("aria-valuetext", "150%");
        fireEvent.change(slider, { target: { value: "200" } });
        expect(vm.setVolume).toHaveBeenCalledWith(200);
    });

    it("shows a muted person at zero volume", () => {
        render(
            <VoiceUserMenuView
                vm={makeVm({ volumePercent: 150, muted: true })}
                position={{ x: 10, y: 10 }}
                onClose={vi.fn()}
            />,
        );
        expect(screen.getByRole("slider", { name: "Volume for Bob" })).toHaveValue("0");
        expect(screen.getByRole("menuitemcheckbox", { name: "Mute" })).toHaveAttribute("aria-checked", "true");
    });

    it("opens submenus for servers and roles", () => {
        const vm = makeVm();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        fireEvent.click(screen.getByTestId("voice-user-menu-invite"));
        fireEvent.click(screen.getByRole("menuitem", { name: "Terra do boi gordo" }));
        expect(vm.inviteToServer).toHaveBeenCalledWith("!space:example.org");

        fireEvent.click(screen.getByTestId("voice-user-menu-roles"));
        const roles = screen.getByRole("menu", { name: "Roles" });
        expect(names(roles)).toEqual(["Admin", "Moderator", "Default"]);
        expect(screen.getByRole("menuitemradio", { name: "Moderator" })).toHaveAttribute("aria-checked", "true");
        fireEvent.click(screen.getByRole("menuitemradio", { name: "Admin" }));
        expect(vm.setRole).toHaveBeenCalledWith(100);
    });

    it("offers to move the person to another voice channel when the user may", () => {
        const vm = makeVm({
            moveDestinations: [
                { id: "!geral2:example.org", name: "Geral#2" },
                { id: "!afk:example.org", name: "AFK" },
            ],
        });
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={onClose} />);
        expect(names().at(-1)).toBe("Move to");
        fireEvent.click(screen.getByTestId("voice-user-menu-move"));
        expect(names(screen.getByRole("menu", { name: "Move to" }))).toEqual(["Geral#2", "AFK"]);
        fireEvent.click(screen.getByRole("menuitem", { name: "AFK" }));
        expect(onClose).toHaveBeenCalledOnce();
        expect(vm.moveTo).toHaveBeenCalledWith("!afk:example.org");
    });

    it("offers disconnecting the person, last and in red, when the user may", () => {
        const vm = makeVm({ canDisconnect: true });
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={onClose} />);
        expect(names().at(-1)).toBe("Disconnect");
        const entry = screen.getByTestId("voice-user-menu-disconnect");
        expect(entry).toHaveAttribute("data-kind", "critical");
        fireEvent.click(entry);
        expect(onClose).toHaveBeenCalledOnce();
        expect(vm.disconnect).toHaveBeenCalledOnce();
    });

    it("offers moving on the user's own menu too", () => {
        const vm = makeVm({
            isSelf: true,
            inviteServers: [],
            roles: [],
            moveDestinations: [{ id: "!geral2:example.org", name: "Geral#2" }],
        });
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        expect(names()).toEqual(["Profile", "Mention", "Mute", "Deafen", "Edit profile", "Copy user ID", "Move to"]);
    });

    it("lists a moderator's server mute and deafen before moving and disconnecting", () => {
        const vm = makeVm({
            serverVoiceMute: { muted: false, deafened: false },
            moveDestinations: [{ id: "!geral2:example.org", name: "Geral#2" }],
            canDisconnect: true,
        });
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        expect(names().slice(-4)).toEqual(["Server mute", "Server deafen", "Move to", "Disconnect"]);
    });

    it("offers a moderator server mute and deafen, in red, without closing", () => {
        const vm = makeVm({ serverVoiceMute: { muted: true, deafened: false } });
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={onClose} />);
        expect(names().slice(-2)).toEqual(["Server mute", "Server deafen"]);
        const mute = screen.getByTestId("voice-user-menu-server-mute");
        expect(mute).toHaveAttribute("aria-checked", "true");
        expect(mute).toHaveAttribute("data-kind", "critical");
        expect(screen.getByTestId("voice-user-menu-server-deafen")).toHaveAttribute("aria-checked", "false");
        fireEvent.click(mute);
        fireEvent.click(screen.getByTestId("voice-user-menu-server-deafen"));
        expect(vm.toggleServerMuted).toHaveBeenCalledOnce();
        expect(vm.toggleServerDeafened).toHaveBeenCalledOnce();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("offers changing the person's nickname when the user may", () => {
        const vm = makeVm({ canChangeNickname: true });
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={onClose} />);
        expect(names()).toContain("Change nickname");
        fireEvent.click(screen.getByTestId("voice-user-menu-change-nickname"));
        expect(onClose).toHaveBeenCalledOnce();
        expect(vm.changeNickname).toHaveBeenCalledOnce();
    });

    it("moves between entries with the arrow keys and closes on Escape, returning focus", () => {
        const trigger = document.createElement("button");
        document.body.append(trigger);
        trigger.focus();
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={makeVm()} position={{ x: 10, y: 10 }} onClose={onClose} />);
        const menu = screen.getByRole("menu", { name: "Options for Bob" });
        fireEvent.keyDown(menu, { key: "ArrowDown" });
        expect(screen.getByRole("menuitem", { name: "Profile" })).toHaveFocus();
        fireEvent.keyDown(menu, { key: "ArrowDown" });
        expect(screen.getByRole("menuitem", { name: "Mention" })).toHaveFocus();
        fireEvent.keyDown(menu, { key: "End" });
        expect(screen.getByRole("menuitem", { name: "Roles" })).toHaveFocus();
        // Home and End move the volume slider itself rather than the focus.
        const slider = screen.getByRole("slider", { name: "Volume for Bob" });
        slider.focus();
        fireEvent.keyDown(slider, { key: "Home" });
        expect(slider).toHaveFocus();
        fireEvent.keyDown(menu, { key: "Escape" });
        expect(onClose).toHaveBeenCalledOnce();
        expect(trigger).toHaveFocus();
        trigger.remove();
    });

    it("closes on a click outside it, but not inside it", () => {
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={makeVm()} position={{ x: 10, y: 10 }} onClose={onClose} />);
        fireEvent.pointerDown(screen.getByRole("menuitem", { name: "Profile" }));
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.pointerDown(document.body);
        expect(onClose).toHaveBeenCalledOnce();
    });

    it("hides entries the person cannot use", () => {
        const vm = makeVm({ canCall: false, canVerify: false, inviteServers: [], roles: [], isIgnored: true });
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        expect(names()).not.toContain("Start call");
        expect(names()).not.toContain("Verify");
        expect(names()).not.toContain("Invite to server");
        expect(names()).not.toContain("Roles");
        expect(names()).not.toContain("Move to");
        expect(names()).not.toContain("Disconnect");
        expect(names()).not.toContain("Server mute");
        expect(names()).not.toContain("Change nickname");
        expect(names()).toContain("Stop ignoring");
    });

    it("offers watching the person's stream first while they are live, and closes for it", () => {
        const vm = Object.assign(makeVm({ live: true }), { watchStream: vi.fn() });
        const onClose = vi.fn();
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={onClose} />);
        expect(names()[0]).toBe("Watch Stream");
        fireEvent.click(screen.getByTestId("voice-user-menu-watch-stream"));
        expect(vm.watchStream).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalled();
    });

    it("offers no stream to watch while the person is not live", () => {
        const vm = Object.assign(makeVm({ live: false }), { watchStream: vi.fn() });
        render(<VoiceUserMenuView vm={vm} position={{ x: 10, y: 10 }} onClose={vi.fn()} />);
        expect(names()).not.toContain("Watch Stream");
    });
});
