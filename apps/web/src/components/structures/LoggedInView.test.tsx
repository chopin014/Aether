/*
Copyright 2026 Element Creations Ltd.
Copyright 2024 New Vector Ltd.
Copyright 2015-2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { act, render, fireEvent, screen, waitFor, type RenderResult } from "test-utils-rtl";
import {
    ConditionKind,
    EventType,
    type IPushRule,
    MatrixEvent,
    ClientEvent,
    PushRuleKind,
    ProfileKeyTimezone,
    Room,
    RoomStateEvent,
    ProfileKeyMSC4175Timezone,
    SyncState,
    MatrixError,
} from "matrix-js-sdk/src/matrix";
import { MediaHandler } from "matrix-js-sdk/src/webrtc/mediaHandler";
import { logger } from "matrix-js-sdk/src/logger";
import userEvent from "@testing-library/user-event";
import { PushProcessor } from "matrix-js-sdk/src/pushprocessor";
import {
    flushPromises,
    getMockClientWithEventEmitter,
    mockClientMethodsRooms,
    mockClientMethodsServer,
    mockClientMethodsUser,
    TestSDKContext,
} from "test-utils";

import LoggedInView from "./LoggedInView";
import PageType from "../../PageTypes";
import { prepareElementCall } from "../views/voip/prepareElementCall";
import { currentRoomEntryVisit, notifyRoomEntryReady } from "../../performance/RoomEntryReady";
import { composerKeyBuffer } from "../../performance/ComposerKeyBuffer";

import { SDKContext } from "../../contexts/SDKContext";
import { StandardActions } from "../../notifications/StandardActions";
import ResizeNotifier from "../../utils/ResizeNotifier";
import defaultDispatcher from "../../dispatcher/dispatcher";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import { Action } from "../../dispatcher/actions";
import Modal from "../../Modal";
import { SETTINGS } from "../../settings/Settings";
import ToastStore from "../../stores/ToastStore";
import { ModuleApi } from "../../modules/Api";
import RoomListStoreV3 from "../../stores/room-list-v3/RoomListStoreV3";
import { DefaultTagID } from "../../stores/room-list-v3/skip-list/tag";

vi.mock("../views/voip/prepareElementCall", () => ({ prepareElementCall: vi.fn(() => vi.fn()) }));
// Shows where the room timeline host would sit, around what it is given.
vi.mock("./RoomTimelineHost", () => ({
    RoomTimelineHost: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="room-timeline-host">{children}</div>
    ),
}));

describe("<LoggedInView />", () => {
    const userId = "@alice:domain.org";
    const mockClient = getMockClientWithEventEmitter({
        ...mockClientMethodsUser(userId),
        ...mockClientMethodsServer(),
        ...mockClientMethodsRooms([]),
        getAccountData: vi.fn(),
        getSessionId: vi.fn().mockReturnValue("test-session"),
        getIgnoredUsers: vi.fn().mockReturnValue([]),
        getSyncState: vi.fn().mockReturnValue(null),
        getSyncStateData: vi.fn().mockReturnValue(null),
        getMediaHandler: vi.fn(),
        setPushRuleEnabled: vi.fn(),
        setPushRuleActions: vi.fn(),
        getCrypto: vi.fn().mockReturnValue(undefined),
        setExtendedProfileProperty: vi.fn().mockResolvedValue(undefined),
        deleteExtendedProfileProperty: vi.fn().mockResolvedValue(undefined),
        doesServerSupportExtendedProfiles: vi.fn().mockResolvedValue(true),
        matrixRTC: {
            on: vi.fn(),
        },
        getAuthMetadata: vi.fn().mockRejectedValue(new Error("Legacy auth")),
        hasLazyLoadMembersEnabled: vi.fn(),
        isInitialSyncComplete: vi.fn(),
    });
    const mediaHandler = new MediaHandler(mockClient);
    const mockSdkContext = new TestSDKContext();

    const defaultProps = {
        matrixClient: mockClient,
        onRegistered: vi.fn(),
        resizeNotifier: new ResizeNotifier(),
        hideToSRUsers: false,
        config: {
            brand: "Test",
        },
        currentRoomId: "",
        currentUserId: "@bob:server",
    };

    const getComponent = (props = {}): RenderResult =>
        render(<LoggedInView {...defaultProps} {...props} />, {
            wrapper: ({ children }) => <SDKContext.Provider value={mockSdkContext}>{children}</SDKContext.Provider>,
        });

    beforeEach(() => {
        vi.clearAllMocks();
        mockClient.getMediaHandler.mockReturnValue(mediaHandler);
        mockClient.setPushRuleActions.mockReset().mockResolvedValue({});
        // @ts-expect-error
        mockClient.pushProcessor = new PushProcessor(mockClient);
        mockSdkContext._client = mockClient;
    });

    describe("desktop presentation", () => {
        const originalController = SETTINGS["feature_desktop_shell"].controller;

        beforeEach(() => {
            SETTINGS["feature_desktop_shell"].controller = undefined;
        });
        afterEach(async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, false);
            SETTINGS["feature_desktop_shell"].controller = originalController;
        });

        it("prepares real desktop calls and cancels preparation on unmount", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            const spy = vi.spyOn(SettingsStore, "getValue").mockImplementation((...args) => {
                if (args[0] === "feature_element_call_react") return true as never;
                if (args[0] === "Developer.elementCallMockComponent") return false as never;
                return getValue(...args) as never;
            });
            try {
                const cancel = vi.fn();
                vi.mocked(prepareElementCall).mockReturnValueOnce(cancel);
                const { unmount } = getComponent();
                expect(prepareElementCall).toHaveBeenCalledOnce();
                expect(prepareElementCall).toHaveBeenCalledWith(mockClient, expect.any(Function));
                unmount();
                expect(cancel).toHaveBeenCalledOnce();
            } finally {
                spy.mockRestore();
            }
        });

        it("holds automatic call preparation until destination paint and follows navigation before paint", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            const spy = vi.spyOn(SettingsStore, "getValue").mockImplementation((...args) => {
                if (args[0] === "feature_element_call_react") return true as never;
                if (args[0] === "Developer.elementCallMockComponent") return false as never;
                return getValue(...args) as never;
            });
            const startIdle = vi.fn();
            const cancelPreparation = vi.fn();
            vi.mocked(prepareElementCall).mockImplementationOnce((_client, schedule) => {
                const cancelWait = schedule?.(startIdle);
                return () => {
                    cancelWait?.();
                    cancelPreparation();
                };
            });
            mockClient.isInitialSyncComplete.mockReturnValue(true);
            try {
                const { rerender, unmount } = getComponent({ currentRoomId: "!first:server" });
                expect(startIdle).not.toHaveBeenCalled();
                rerender(<LoggedInView {...defaultProps} currentRoomId="!second:server" />);
                act(() =>
                    notifyRoomEntryReady(
                        mockClient,
                        "!first:server",
                        currentRoomEntryVisit(mockClient, "!first:server"),
                    ),
                );
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(startIdle).not.toHaveBeenCalled();
                act(() =>
                    notifyRoomEntryReady(
                        mockClient,
                        "!second:server",
                        currentRoomEntryVisit(mockClient, "!second:server"),
                    ),
                );
                await waitFor(() => expect(startIdle).toHaveBeenCalledOnce());
                unmount();
                expect(cancelPreparation).toHaveBeenCalledOnce();
            } finally {
                spy.mockRestore();
            }
        });

        it("holds automatic call preparation until the account's first sync after destination paint", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            const spy = vi.spyOn(SettingsStore, "getValue").mockImplementation((...args) => {
                if (args[0] === "feature_element_call_react") return true as never;
                if (args[0] === "Developer.elementCallMockComponent") return false as never;
                return getValue(...args) as never;
            });
            const startIdle = vi.fn();
            vi.mocked(prepareElementCall).mockImplementationOnce((_client, schedule) => schedule!(startIdle));
            mockClient.isInitialSyncComplete.mockReturnValue(false);
            try {
                getComponent({ currentRoomId: "!preview:server" });
                act(() =>
                    notifyRoomEntryReady(
                        mockClient,
                        "!preview:server",
                        currentRoomEntryVisit(mockClient, "!preview:server"),
                    ),
                );
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(startIdle).not.toHaveBeenCalled();
                act(() => {
                    mockClient.emit(ClientEvent.Sync, SyncState.Prepared, null);
                });
                expect(startIdle).toHaveBeenCalledOnce();
                act(() => {
                    mockClient.emit(ClientEvent.Sync, SyncState.Syncing, SyncState.Prepared);
                });
                expect(startIdle).toHaveBeenCalledOnce();
            } finally {
                spy.mockRestore();
            }
        });

        it("cancels the account-sync wait when started without a destination", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            const spy = vi.spyOn(SettingsStore, "getValue").mockImplementation((...args) => {
                if (args[0] === "feature_element_call_react") return true as never;
                if (args[0] === "Developer.elementCallMockComponent") return false as never;
                return getValue(...args) as never;
            });
            const startIdle = vi.fn();
            vi.mocked(prepareElementCall).mockImplementationOnce((_client, schedule) => schedule!(startIdle));
            mockClient.isInitialSyncComplete.mockReturnValue(false);
            try {
                const { rerender, unmount } = getComponent({ currentRoomId: "" });
                const waiting = mockClient.listenerCount(ClientEvent.Sync);
                rerender(<LoggedInView {...defaultProps} currentRoomId="!entered:server" />);
                // Navigating cancels the destination-less account-sync wait instead of leaving it behind.
                expect(mockClient.listenerCount(ClientEvent.Sync)).toBe(waiting - 1);
                act(() => {
                    mockClient.emit(ClientEvent.Sync, SyncState.Prepared, null);
                });
                expect(startIdle).not.toHaveBeenCalled();
                unmount();
            } finally {
                spy.mockRestore();
            }
        });

        it("cancels deferred call preparation on logout before the destination paints", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            const spy = vi.spyOn(SettingsStore, "getValue").mockImplementation((...args) => {
                if (args[0] === "feature_element_call_react") return true as never;
                if (args[0] === "Developer.elementCallMockComponent") return false as never;
                return getValue(...args) as never;
            });
            const startIdle = vi.fn();
            vi.mocked(prepareElementCall).mockImplementationOnce((_client, schedule) => schedule!(startIdle));
            try {
                const { unmount } = getComponent({ currentRoomId: "!unmounted:server" });
                unmount();
                act(() =>
                    notifyRoomEntryReady(
                        mockClient,
                        "!unmounted:server",
                        currentRoomEntryVisit(mockClient, "!unmounted:server"),
                    ),
                );
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(startIdle).not.toHaveBeenCalled();
            } finally {
                spy.mockRestore();
            }
        });

        it("scopes the desktop theme to a logged-in view and removes it on unmount", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            const { container, unmount } = getComponent();
            expect(document.body).toHaveClass("mx_DesktopShell");
            expect(container.querySelector(".mx_MatrixChat_wrapper")).toHaveClass("mx_MatrixChat_desktopShell");
            // The window controls replace a title bar, so the shell draws none of its own
            expect(container.querySelector(".mx_DesktopShell_titlebar")).toBeNull();
            unmount();
            expect(document.body).not.toHaveClass("mx_DesktopShell");
        });

        it("shows Discover with its sidebar in place of the room list, loading the directories once", async () => {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
            mockClient.publicRooms = vi.fn().mockResolvedValue({ chunk: [] });
            const { rerender, unmount } = getComponent({ page_type: PageType.Discover });
            expect(await screen.findByRole("heading", { name: "Find your community" })).toBeInTheDocument();
            expect(screen.getByRole("navigation", { name: "Discover" })).toBeInTheDocument();
            // One request to the homeserver's directory and one to the crawler.
            await waitFor(() => expect(mockClient.publicRooms).toHaveBeenCalledTimes(2));
            expect(mockClient.publicRooms).toHaveBeenCalledWith(
                expect.objectContaining({ server: "matrixrooms.info" }),
            );

            rerender(<LoggedInView {...defaultProps} page_type={PageType.HomePage} />);
            expect(screen.queryByRole("navigation", { name: "Discover" })).not.toBeInTheDocument();
            rerender(<LoggedInView {...defaultProps} page_type={PageType.Discover} />);
            expect(mockClient.publicRooms).toHaveBeenCalledTimes(2);
            unmount();
        });

        it("preserves the original layout when the feature is disabled", () => {
            const { container } = getComponent();
            expect(document.body).not.toHaveClass("mx_DesktopShell");
            expect(prepareElementCall).not.toHaveBeenCalled();
            expect(container.querySelector(".mx_MatrixChat_wrapper")).not.toHaveClass("mx_MatrixChat_desktopShell");
        });
    });

    describe("synced push rules", () => {
        const pushRulesEvent = new MatrixEvent({ type: EventType.PushRules });

        const oneToOneRule = {
            conditions: [
                { kind: ConditionKind.RoomMemberCount, is: "2" },
                { kind: ConditionKind.EventMatch, key: "type", pattern: "m.room.message" },
            ],
            actions: StandardActions.ACTION_NOTIFY,
            rule_id: ".m.rule.room_one_to_one",
            default: true,
            enabled: true,
        } as IPushRule;

        const oneToOneRuleDisabled = {
            ...oneToOneRule,
            enabled: false,
        };

        const groupRule = {
            conditions: [{ kind: ConditionKind.EventMatch, key: "type", pattern: "m.room.message" }],
            actions: StandardActions.ACTION_NOTIFY,
            rule_id: ".m.rule.message",
            default: true,
            enabled: true,
        } as IPushRule;

        const pollStartOneToOne = {
            conditions: [
                {
                    kind: ConditionKind.RoomMemberCount,
                    is: "2",
                },
                {
                    kind: ConditionKind.EventMatch,
                    key: "type",
                    pattern: "org.matrix.msc3381.poll.start",
                },
            ],
            actions: StandardActions.ACTION_NOTIFY,
            rule_id: ".org.matrix.msc3930.rule.poll_start_one_to_one",
            default: true,
            enabled: true,
        } as IPushRule;

        const pollEndOneToOne = {
            conditions: [
                {
                    kind: ConditionKind.RoomMemberCount,
                    is: "2",
                },
                {
                    kind: ConditionKind.EventMatch,
                    key: "type",
                    pattern: "org.matrix.msc3381.poll.end",
                },
            ],
            actions: StandardActions.ACTION_HIGHLIGHT_DEFAULT_SOUND,
            rule_id: ".org.matrix.msc3930.rule.poll_end_one_to_one",
            default: true,
            enabled: true,
        } as IPushRule;

        const pollStartGroup = {
            conditions: [
                {
                    kind: ConditionKind.EventMatch,
                    key: "type",
                    pattern: "org.matrix.msc3381.poll.start",
                },
            ],
            actions: StandardActions.ACTION_HIGHLIGHT_DEFAULT_SOUND,
            rule_id: ".org.matrix.msc3930.rule.poll_start",
            default: true,
            enabled: true,
        } as IPushRule;

        beforeEach(() => {
            mockClient.getAccountData.mockImplementation((eventType: string) =>
                eventType === EventType.PushRules ? pushRulesEvent : undefined,
            );
            setPushRules([]);
            // stub out error logger to avoid littering console
            vi.spyOn(logger, "error")
                .mockClear()
                .mockImplementation(() => {});

            mockClient.setPushRuleActions.mockClear();
            mockClient.setPushRuleEnabled.mockClear();
        });

        const setPushRules = (rules: IPushRule[] = []): void => {
            const pushRules = {
                global: {
                    underride: [...rules],
                },
            };

            mockClient.pushRules = pushRules;
        };

        describe("on mount", () => {
            it("handles when user has no push rules event in account data", () => {
                mockClient.getAccountData.mockReturnValue(undefined);
                getComponent();

                expect(mockClient.getAccountData).toHaveBeenCalledWith(EventType.PushRules);
                expect(logger.error).not.toHaveBeenCalled();
            });

            it("handles when user doesnt have a push rule defined in vector definitions", () => {
                // synced push rules uses VectorPushRulesDefinitions
                // rules defined there may not exist in m.push_rules
                // mock push rules with group rule, but missing oneToOne rule
                setPushRules([pollStartOneToOne, groupRule, pollStartGroup]);

                getComponent();

                // just called once for one-to-one
                expect(mockClient.setPushRuleActions).toHaveBeenCalledTimes(1);
                // set to match primary rule (groupRule)
                expect(mockClient.setPushRuleActions).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollStartGroup.rule_id,
                    StandardActions.ACTION_NOTIFY,
                );
            });

            it("updates all mismatched rules from synced rules", () => {
                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRule, // on
                    pollStartOneToOne, // on
                    pollEndOneToOne, // loud
                    // poll group rules are synced with groupRule
                    groupRule, // on
                    pollStartGroup, // loud
                ]);

                getComponent();

                // only called for rules not in sync with their primary rule
                expect(mockClient.setPushRuleActions).toHaveBeenCalledTimes(2);
                // set to match primary rule
                expect(mockClient.setPushRuleActions).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollStartGroup.rule_id,
                    StandardActions.ACTION_NOTIFY,
                );
                expect(mockClient.setPushRuleActions).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollEndOneToOne.rule_id,
                    StandardActions.ACTION_NOTIFY,
                );
            });

            it("updates all mismatched rules from synced rules when primary rule is disabled", async () => {
                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRuleDisabled, // off
                    pollStartOneToOne, // on
                    pollEndOneToOne, // loud
                    // poll group rules are synced with groupRule
                    groupRule, // on
                    pollStartGroup, // loud
                ]);

                getComponent();

                await flushPromises();

                // set to match primary rule
                expect(mockClient.setPushRuleEnabled).toHaveBeenCalledWith(
                    "global",
                    PushRuleKind.Underride,
                    pollStartOneToOne.rule_id,
                    false,
                );
                expect(mockClient.setPushRuleEnabled).toHaveBeenCalledWith(
                    "global",
                    PushRuleKind.Underride,
                    pollEndOneToOne.rule_id,
                    false,
                );
            });

            it("catches and logs errors while updating a rule", async () => {
                mockClient.setPushRuleActions.mockRejectedValueOnce("oups").mockResolvedValueOnce({});

                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRule, // on
                    pollStartOneToOne, // on
                    pollEndOneToOne, // loud
                    // poll group rules are synced with groupRule
                    groupRule, // on
                    pollStartGroup, // loud
                ]);

                getComponent();
                await flushPromises();

                expect(mockClient.setPushRuleActions).toHaveBeenCalledTimes(2);
                // both calls made
                expect(mockClient.setPushRuleActions).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollStartGroup.rule_id,
                    StandardActions.ACTION_NOTIFY,
                );
                // second primary rule still updated after first rule failed
                expect(mockClient.setPushRuleActions).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollEndOneToOne.rule_id,
                    StandardActions.ACTION_NOTIFY,
                );
                expect(logger.error).toHaveBeenCalledWith(
                    "Failed to fully synchronise push rules for .m.rule.room_one_to_one",
                    "oups",
                );
            });
        });

        describe("on changes to account_data", () => {
            it("ignores other account data events", () => {
                // setup a push rule state with mismatched rules
                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRule, // on
                    pollEndOneToOne, // loud
                ]);

                getComponent();

                mockClient.setPushRuleActions.mockClear();

                const someOtherAccountData = new MatrixEvent({ type: "my-test-account-data " });
                mockClient.emit(ClientEvent.AccountData, someOtherAccountData);

                // didnt check rule sync
                expect(mockClient.setPushRuleActions).not.toHaveBeenCalled();
            });

            it("updates all mismatched rules from synced rules on a change to push rules account data", () => {
                // setup a push rule state with mismatched rules
                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRule, // on
                    pollEndOneToOne, // loud
                ]);

                getComponent();

                mockClient.setPushRuleActions.mockClear();

                mockClient.emit(ClientEvent.AccountData, pushRulesEvent);

                // set to match primary rule
                expect(mockClient.setPushRuleActions).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollEndOneToOne.rule_id,
                    StandardActions.ACTION_NOTIFY,
                );
            });

            it("updates all mismatched rules from synced rules on a change to push rules account data when primary rule is disabled", async () => {
                // setup a push rule state with mismatched rules
                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRuleDisabled, // off
                    pollEndOneToOne, // loud
                ]);

                getComponent();

                await flushPromises();

                mockClient.setPushRuleEnabled.mockClear();

                mockClient.emit(ClientEvent.AccountData, pushRulesEvent);

                // set to match primary rule
                expect(mockClient.setPushRuleEnabled).toHaveBeenCalledWith(
                    "global",
                    "underride",
                    pollEndOneToOne.rule_id,
                    false,
                );
            });

            it("stops listening to account data events on unmount", () => {
                // setup a push rule state with mismatched rules
                setPushRules([
                    // poll 1-1 rules are synced with oneToOneRule
                    oneToOneRule, // on
                    pollEndOneToOne, // loud
                ]);

                const { unmount } = getComponent();

                mockClient.setPushRuleActions.mockClear();

                unmount();

                mockClient.emit(ClientEvent.AccountData, pushRulesEvent);

                // not called
                expect(mockClient.setPushRuleActions).not.toHaveBeenCalled();
            });
        });
    });

    describe("with the room timeline host lab", () => {
        let restore: (() => void) | undefined;
        const withLab = (on: boolean): void => {
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            const spy = vi
                .spyOn(SettingsStore, "getValue")
                .mockImplementation((name, ...args) =>
                    name === "feature_retained_room_timeline" ? on : getValue(name, ...args),
                );
            restore = () => spy.mockRestore();
        };
        afterEach(() => {
            restore?.();
            restore = undefined;
        });

        it("puts the page inside the room timeline host, with the room list beside the room view", () => {
            withLab(true);
            const { getByTestId } = getComponent();

            const host = getByTestId("room-timeline-host");
            expect(host.querySelector(".mx_RoomView_wrapper")).not.toBeNull();
            expect(host.querySelector(".mx_LeftPanel_panel")).not.toBeNull();
        });

        it("leaves the page as it was with the lab off", () => {
            withLab(false);
            const { queryByTestId, container } = getComponent();

            expect(queryByTestId("room-timeline-host")).toBeNull();
            expect(container.querySelector(".mx_RoomView_wrapper")).not.toBeNull();
        });
    });

    it("should fire FocusMessageSearch on Ctrl+F when enabled", async () => {
        vi.spyOn(defaultDispatcher, "fire").mockImplementation(() => {});
        await SettingsStore.setValue("ctrlFForSearch", null, SettingLevel.DEVICE, true);

        getComponent();
        await userEvent.keyboard("{Control>}f{/Control}");
        expect(defaultDispatcher.fire).toHaveBeenCalledWith(Action.FocusMessageSearch);
    });

    it("should go home on home shortcut", async () => {
        vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});

        getComponent();
        await userEvent.keyboard("{Control>}{Alt>}h</Alt>{/Control}");
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith({ action: Action.ViewHomePage });
    });

    it("should ignore home shortcut if dialogs are open", async () => {
        vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        vi.spyOn(Modal, "hasDialogs").mockReturnValue(true);

        getComponent();

        await userEvent.keyboard("{Control>}{Alt>}h</Alt>{/Control}");
        expect(defaultDispatcher.dispatch).not.toHaveBeenCalledWith({ action: Action.ViewHomePage });
    });

    it("should open spotlight when Ctrl+k is fired", async () => {
        vi.spyOn(defaultDispatcher, "fire").mockImplementation(() => {});

        getComponent();
        await userEvent.keyboard("{Control>}k{/Control}");
        expect(defaultDispatcher.fire).toHaveBeenCalledWith(Action.OpenSpotlight);
    });

    describe("timezone updates", () => {
        const userTimezone = "Europe/London";
        const originalController = SETTINGS["userTimezonePublish"].controller;

        beforeEach(async () => {
            SETTINGS["userTimezonePublish"].controller = undefined;
            await SettingsStore.setValue("userTimezonePublish", null, SettingLevel.DEVICE, false);
            await SettingsStore.setValue("userTimezone", null, SettingLevel.DEVICE, userTimezone);
        });

        afterEach(() => {
            SETTINGS["userTimezonePublish"].controller = originalController;
        });

        it("does not update the timezone when userTimezonePublish is off", async () => {
            getComponent();
            await SettingsStore.setValue("userTimezonePublish", null, SettingLevel.DEVICE, false);
            expect(mockClient.deleteExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyTimezone);
            expect(mockClient.deleteExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyMSC4175Timezone);
            expect(mockClient.setExtendedProfileProperty).not.toHaveBeenCalled();
        });
        it("should set the user timezone when userTimezonePublish is enabled", async () => {
            getComponent();
            await SettingsStore.setValue("userTimezonePublish", null, SettingLevel.DEVICE, true);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyTimezone, userTimezone);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyMSC4175Timezone, userTimezone);
        });

        it("should set the user timezone when the timezone is changed", async () => {
            const newTimezone = "Europe/Paris";
            getComponent();
            await SettingsStore.setValue("userTimezonePublish", null, SettingLevel.DEVICE, true);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyTimezone, userTimezone);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyMSC4175Timezone, userTimezone);
            await SettingsStore.setValue("userTimezone", null, SettingLevel.DEVICE, newTimezone);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyTimezone, newTimezone);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyMSC4175Timezone, newTimezone);
        });

        it("should clear the timezone when the publish feature is turned off", async () => {
            getComponent();
            await SettingsStore.setValue("userTimezonePublish", null, SettingLevel.DEVICE, true);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyTimezone, userTimezone);
            expect(mockClient.setExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyMSC4175Timezone, userTimezone);
            await SettingsStore.setValue("userTimezonePublish", null, SettingLevel.DEVICE, false);
            expect(mockClient.deleteExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyTimezone);
            expect(mockClient.deleteExtendedProfileProperty).toHaveBeenCalledWith(ProfileKeyMSC4175Timezone);
        });
    });

    describe("resource limit exceeded errors", () => {
        it("pops a toast when M_RESOURCE_LIMIT_EXCEEDED is seen down sync", async () => {
            const addOrReplaceToast = vi.spyOn(ToastStore.sharedInstance(), "addOrReplaceToast");
            const dismissToast = vi.spyOn(ToastStore.sharedInstance(), "dismissToast");
            getComponent();
            mockClient.emit(ClientEvent.Sync, SyncState.Error, null, {
                error: new MatrixError({
                    errcode: "M_RESOURCE_LIMIT_EXCEEDED",
                    limit_type: "hs_disabled",
                    admin_contact: "admin@example.org",
                }),
            });
            expect(addOrReplaceToast).toHaveBeenCalledWith(
                expect.objectContaining({
                    key: "serverlimit",
                    title: "Warning",
                }),
            );
            mockClient.emit(ClientEvent.Sync, SyncState.Prepared, null, undefined);
            expect(dismissToast).toHaveBeenCalledWith("serverlimit");
        });
    });

    describe("server notices", () => {
        it("looks for server notice rooms only for state in a room that is one", () => {
            const getServerNoticeRooms = vi.spyOn(RoomListStoreV3.instance, "getServerNoticeRooms").mockReturnValue([]);
            const plain = new Room("!plain:domain.org", mockClient, userId);
            const notices = new Room("!notices:domain.org", mockClient, userId);
            notices.tags = { [DefaultTagID.ServerNotice]: {} };
            mockClient.getRoom.mockImplementation(
                (roomId) => [plain, notices].find((r) => r.roomId === roomId) ?? null,
            );
            const topic = (room: Room): MatrixEvent =>
                new MatrixEvent({ type: EventType.RoomTopic, state_key: "", room_id: room.roomId, content: {} });
            getComponent();
            getServerNoticeRooms.mockClear();

            mockClient.emit(RoomStateEvent.Events, topic(plain), plain.currentState, null);
            expect(getServerNoticeRooms).not.toHaveBeenCalled();

            mockClient.emit(RoomStateEvent.Events, topic(notices), notices.currentState, null);
            expect(getServerNoticeRooms).toHaveBeenCalled();
        });
    });

    describe("module-rendered fullscreen view (e.g. multiroom)", () => {
        // A page_type for which a module registers a custom full-screen renderer.
        const modulePageType = "io.element.test_fullscreen";

        beforeEach(() => {
            ModuleApi.instance.navigation.registerLocationRenderer(modulePageType, () => (
                <div data-testid="module-content" />
            ));
        });

        afterEach(() => {
            ModuleApi.instance.navigation.locationRenderers.delete(modulePageType);
        });

        it("renders the resizable separator for a normal room view with the new room list", () => {
            const { container } = getComponent({ page_type: "room" });

            // With the new room list and no module renderer, the resizable left panel and its separator are used.
            expect(container.querySelector(".mx_Separator")).toBeInTheDocument();
        });

        it("does not render the resizer for a module-rendered fullscreen view, but keeps the space panel", () => {
            const { container, getByTestId } = getComponent({ page_type: modulePageType });

            // The module's full-screen content is shown...
            expect(getByTestId("module-content")).toBeInTheDocument();
            // ...without the resizable separator or the legacy resize handle...
            expect(container.querySelector(".mx_Separator")).not.toBeInTheDocument();
            expect(container.querySelector(".mx_ResizeHandle")).not.toBeInTheDocument();
            // ...while the space panel rail remains visible.
            expect(container.querySelector(".mx_SpacePanel")).toBeInTheDocument();
        });
    });

    it("opens the channel menu instead of the right panel for Ctrl+. in the desktop shell", async () => {
        const original = SETTINGS["feature_desktop_shell"].controller;
        SETTINGS["feature_desktop_shell"].controller = undefined;
        await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, true);
        try {
            getComponent({ page_type: "room_view" });
            vi.spyOn(mockSdkContext.rightPanelStore, "togglePanel");
            const fired = vi.spyOn(defaultDispatcher, "fire");
            fireEvent.keyDown(document.body, { key: ".", code: "Period", ctrlKey: true, keyCode: 190 });
            expect(fired).toHaveBeenCalledWith(Action.ToggleChannelMenu);
            expect(mockSdkContext.rightPanelStore.togglePanel).not.toHaveBeenCalled();
        } finally {
            await SettingsStore.setValue("feature_desktop_shell", null, SettingLevel.DEVICE, false);
            SETTINGS["feature_desktop_shell"].controller = original;
        }
    });

    it("should handle KeyBindingAction.ToggleRoomSidePanel", async () => {
        getComponent({ page_type: "room_view" });
        vi.spyOn(mockSdkContext.rightPanelStore, "togglePanel");
        fireEvent.keyDown(document.body, { key: ".", code: "Period", ctrlKey: true, keyCode: 190 });
        expect(mockSdkContext.rightPanelStore.togglePanel).toHaveBeenCalledWith(null);
    });

    describe("printable keys while a room's composer is still to be drawn", () => {
        beforeEach(() => composerKeyBuffer.reset());
        afterEach(() => composerKeyBuffer.reset());

        it("keeps them for that room instead of moving focus to a composer that is not there", () => {
            getComponent();
            const dispatched = vi.spyOn(defaultDispatcher, "dispatch");
            composerKeyBuffer.expect("!a:server");

            const typed = ["h", "i", "!"].map((key) => fireEvent.keyDown(document.body, { key }));

            // Each default action is prevented, so a key is not typed a second time where focus is.
            expect(typed).toEqual([false, false, false]);
            expect(dispatched).not.toHaveBeenCalledWith(
                expect.objectContaining({ action: Action.FocusSendMessageComposer }),
                true,
            );
            expect(composerKeyBuffer.take("!a:server")).toBe("hi!");
        });

        it("moves focus to the composer as before once none is awaited, and leaves other keys alone", () => {
            getComponent();
            const dispatched = vi.spyOn(defaultDispatcher, "dispatch");
            composerKeyBuffer.expect("!a:server");
            // A dead key cannot be kept as a character.
            fireEvent.keyDown(document.body, { key: "Dead" });
            composerKeyBuffer.stopExpecting("!a:server");
            expect(fireEvent.keyDown(document.body, { key: "x" })).toBe(true);

            expect(dispatched).toHaveBeenCalledTimes(2);
            expect(dispatched).toHaveBeenLastCalledWith(
                expect.objectContaining({ action: Action.FocusSendMessageComposer }),
                true,
            );
            expect(composerKeyBuffer.take("!a:server")).toBe("");
        });

        it("applies Backspace to what is kept for that room", () => {
            getComponent();
            const dispatched = vi.spyOn(defaultDispatcher, "dispatch");
            composerKeyBuffer.expect("!a:server");
            for (const key of "hey") fireEvent.keyDown(document.body, { key });

            const backspace = fireEvent.keyDown(document.body, { key: "Backspace" });

            expect(composerKeyBuffer.take("!a:server")).toBe("he");
            expect(backspace).toBe(false);
            expect(dispatched).not.toHaveBeenCalledWith(
                expect.objectContaining({ action: Action.FocusSendMessageComposer }),
                true,
            );
        });

        it("keeps a paste for that room as plain text instead of moving focus to the composer on screen", () => {
            const { container } = getComponent();
            const dispatched = vi.spyOn(defaultDispatcher, "dispatch");
            const clipboardData = { getData: (type: string) => (type === "text/plain" ? "pasted" : "") };
            composerKeyBuffer.expect("!a:server");

            // With nothing focused, and with something focused that takes no text.
            const pastes = [document.body, container.firstElementChild!].map((target) =>
                fireEvent.paste(target, { clipboardData }),
            );

            // Moving focus to the composer on screen would put the paste in the previous room's draft.
            expect(dispatched).not.toHaveBeenCalledWith(
                expect.objectContaining({ action: Action.FocusSendMessageComposer }),
                true,
            );
            expect(composerKeyBuffer.take("!a:server")).toBe("pastedpasted");
            expect(pastes).toEqual([false, false]);
        });
    });
});
