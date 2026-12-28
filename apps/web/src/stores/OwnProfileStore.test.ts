/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach, type MockedObject, type Mock } from "vitest";
import {
    ClientEvent,
    type MatrixClient,
    MatrixError,
    type MatrixEvent,
    type RoomState,
    RoomStateEvent,
} from "matrix-js-sdk/src/matrix";
import { mkMembership, stubClient } from "test-utils";

import { OwnProfileStore } from "./OwnProfileStore";
import { UPDATE_EVENT } from "./AsyncStore";
import SettingsStore from "../settings/SettingsStore";

describe("OwnProfileStore", () => {
    let client: MockedObject<MatrixClient>;
    let ownProfileStore: OwnProfileStore;
    let onUpdate: Mock<() => void>;

    beforeEach(() => {
        client = vi.mocked(stubClient());
        onUpdate = vi.fn<() => void>();
        ownProfileStore = new OwnProfileStore();
        ownProfileStore.addListener(UPDATE_EVENT, onUpdate);
    });

    afterEach(() => {
        ownProfileStore.removeListener(UPDATE_EVENT, onUpdate);
    });

    it("if the client has not yet been started, the displayname and avatar should be null", () => {
        expect(onUpdate).not.toHaveBeenCalled();
        expect(ownProfileStore.displayName).toBeNull();
        expect(ownProfileStore.avatarMxc).toBeNull();
    });

    it("if the client has been started and there is a profile, it should return the profile display name and avatar", async () => {
        client.getProfileInfo.mockResolvedValue({
            displayname: "Display Name",
            avatar_url: "mxc://example.com/abc123",
        });
        await ownProfileStore.start();

        expect(onUpdate).toHaveBeenCalled();
        expect(ownProfileStore.displayName).toBe("Display Name");
        expect(ownProfileStore.avatarMxc).toBe("mxc://example.com/abc123");
    });

    it("if there is a M_NOT_FOUND error, it should report ready, displayname = MXID and avatar = null", async () => {
        client.getProfileInfo.mockRejectedValue(
            new MatrixError({
                error: "Not found",
                errcode: "M_NOT_FOUND",
            }),
        );
        await ownProfileStore.start();

        expect(onUpdate).toHaveBeenCalled();
        expect(ownProfileStore.displayName).toBe(client.getSafeUserId());
        expect(ownProfileStore.avatarMxc).toBeNull();
    });

    it("if there is any other error, it should not report ready, displayname = MXID and avatar = null", async () => {
        client.getProfileInfo.mockRejectedValue(
            new MatrixError({
                error: "Forbidden",
                errcode: "M_FORBIDDEN",
            }),
        );
        try {
            await ownProfileStore.start();
        } catch {}

        expect(onUpdate).not.toHaveBeenCalled();
        expect(ownProfileStore.displayName).toBe(client.getSafeUserId());
        expect(ownProfileStore.avatarMxc).toBeNull();
    });

    describe("own member events", () => {
        // Longer than the 200 ms the profile fetch is throttled by, so a fetch it held back has been made.
        const afterThrottle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250));
        const ownMember = (name: string, url?: string): MatrixEvent =>
            mkMembership({
                event: true,
                room: "!room:example.com",
                user: client.getSafeUserId(),
                mship: "join",
                name,
                url,
            });
        const emitState = (event: MatrixEvent, prevEvent: MatrixEvent | null): void => {
            client.emit(RoomStateEvent.Events, event, {} as RoomState, prevEvent);
        };

        beforeEach(async () => {
            client.getProfileInfo.mockResolvedValue({ displayname: "Name" });
            await ownProfileStore.start();
            await afterThrottle();
            client.getProfileInfo.mockClear();
        });

        it("does not fetch the profile again as each room's state is loaded", async () => {
            for (let i = 0; i < 30; i++) {
                emitState(ownMember("Name"), null);
                if (i % 10 === 9) await afterThrottle();
            }
            await afterThrottle();

            expect(client.getProfileInfo).not.toHaveBeenCalled();
        });

        it("does not fetch the profile again when a room states the same name and avatar again", async () => {
            emitState(ownMember("Name", "mxc://example.com/a"), ownMember("Name", "mxc://example.com/a"));
            await afterThrottle();

            expect(client.getProfileInfo).not.toHaveBeenCalled();
        });

        it("fetches the profile when a first member event in a room differs from the profile held", async () => {
            // Such as the first room joined, from another device that changed the profile meanwhile.
            client.getProfileInfo.mockResolvedValue({ displayname: "Elsewhere" });
            emitState(ownMember("Elsewhere"), null);
            await afterThrottle();

            expect(client.getProfileInfo).toHaveBeenCalledTimes(1);
            expect(ownProfileStore.displayName).toBe("Elsewhere");
        });

        it("fetches the profile when a room's member event changes the name or the avatar", async () => {
            client.getProfileInfo.mockResolvedValue({ displayname: "New name" });
            emitState(ownMember("New name"), ownMember("Name"));
            await afterThrottle();

            expect(client.getProfileInfo).toHaveBeenCalledTimes(1);
            expect(ownProfileStore.displayName).toBe("New name");

            emitState(ownMember("New name", "mxc://example.com/b"), ownMember("New name"));
            await afterThrottle();

            expect(client.getProfileInfo).toHaveBeenCalledTimes(2);
        });
    });

    describe("userStatus", () => {
        beforeEach(() => {
            client.getProfileInfo.mockResolvedValue({});
        });

        it("should be undefined if the feature is disabled", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(false);
            await ownProfileStore.start();

            expect(ownProfileStore.userStatus).toBeUndefined();
        });

        it("should be undefined if no status is set", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            client.getExtendedProfileProperty.mockResolvedValue(undefined);
            await ownProfileStore.start();

            expect(ownProfileStore.userStatus).toBeUndefined();
        });

        it("should fetch and expose the user status on start", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            client.getExtendedProfileProperty.mockResolvedValue({ emoji: "🏝️", text: "On a tropical holiday" });
            await ownProfileStore.start();

            expect(client.getExtendedProfileProperty).toHaveBeenCalledWith(
                client.getSafeUserId(),
                "org.matrix.msc4426.status",
            );
            expect(ownProfileStore.userStatus).toEqual({ emoji: "🏝️", text: "On a tropical holiday" });
        });

        it("should reflect our own on-a-call status if no other status is set", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            client.getExtendedProfileProperty.mockImplementation(async (_userId, key) =>
                key === "org.matrix.msc4426.call" ? { call_joined_ts: 12345 } : undefined,
            );
            await ownProfileStore.start();

            expect(client.getExtendedProfileProperty).toHaveBeenCalledWith(
                client.getSafeUserId(),
                "org.matrix.msc4426.call",
            );
            expect(ownProfileStore.userStatus).toEqual({ emoji: "📞", text: "On a call" });
        });

        it("should update the user status when a UserProfileUpdate event is received for the current user", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            client.getExtendedProfileProperty.mockResolvedValue({ emoji: "🏝️", text: "On a tropical holiday" });
            await ownProfileStore.start();

            client.getExtendedProfileProperty.mockResolvedValue({ emoji: "🏡", text: "Back home" });
            client.emit(ClientEvent.UserProfileUpdate, client.getSafeUserId(), null);
            await new Promise(process.nextTick);

            expect(ownProfileStore.userStatus).toEqual({ emoji: "🏡", text: "Back home" });
        });

        it("should not update the user status when a UserProfileUpdate event is received for another user", async () => {
            vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
            client.getExtendedProfileProperty.mockResolvedValue({ emoji: "🏝️", text: "On a tropical holiday" });
            await ownProfileStore.start();

            client.getExtendedProfileProperty.mockResolvedValue({ emoji: "🐭", text: "Is a mouse" });
            client.emit(ClientEvent.UserProfileUpdate, "@other:example.com", null);
            await new Promise(process.nextTick);

            expect(ownProfileStore.userStatus).toEqual({ emoji: "🏝️", text: "On a tropical holiday" });
        });
    });
});
