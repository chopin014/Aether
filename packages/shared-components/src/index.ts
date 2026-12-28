/*
 * Copyright 2026 Element Creations Ltd.
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// Components
export * from "./audio/Clock";
export * from "./audio/PlayPauseButton";
export * from "./audio/SeekBar";
export * from "./core/AvatarWithDetails";
export * from "./core/MemberAvatar/MemberAvatarView.tsx";
export * from "./core/EmojiPicker";
export * from "./core/FacePile/FacePileView.tsx";
export * from "./core/roving";
export * from "./room/composer/Banner";
export * from "./room/composer/UploadButton";
export * from "./room/composer/AttachmentTrayView";
export * from "./room/composer/StickerPickerView";
export * from "./room/composer/ComposerLinkPreviewsView";
export * from "./room/composer/MessageComposerUrlPreview/index.ts";
export * from "./crypto/SasEmoji";
export * from "./crypto/LegacyCryptoUnsupportedView";
export * from "./menus/UserMenu";
export * from "./notifications/NotificationBadgeView";
export * from "./room/timeline/ReadMarker";
export * from "./room/timeline/EventPresentation";
export * from "./room/timeline/UploadListView";
export * from "./room/timeline/event-tile/body/DirectShareBodyView";
export * from "./room/timeline/event-tile/body/EventContentBodyView";
export * from "./room/timeline/event-tile/body/FileTileView";
export * from "./room/timeline/event-tile/body/FilesTogetherView";
export * from "./room/timeline/event-tile/body/HiddenBodyView";
export * from "./room/timeline/event-tile/body/HiddenMediaPlaceholder";
export * from "./room/timeline/event-tile/body/RedactedBodyView";
export * from "./room/timeline/event-tile/body/MFileBodyView";
export * from "./room/timeline/event-tile/body/MImageBodyView";
export * from "./room/timeline/event-tile/body/MImageReplyBodyView";
export * from "./room/timeline/event-tile/body/MjolnirBodyView";
export * from "./room/timeline/event-tile/body/MVideoBodyView";
export * from "./room/timeline/event-tile/body/TextualBodyView";
export * from "./room/timeline/event-tile/body/UnknownBodyView";
export * from "./room/timeline/event-tile/body/ViewSourceEventView";
export * from "./room/timeline/event-tile/EventTileView/TileErrorView";
export * from "./core/pill-input/Pill";
export * from "./core/pill-input/PillInput";
export * from "./room/RoomStatusBar";
export * from "./room/WidgetPip";
export * from "./room/ElementCallAppTile";
export * from "./room/ElementCallMockView";
export * from "./room/HistoryVisibilityBadge";
export * from "./room/DirectShareDialogView";
export * from "./room/right-panel/DocumentViewerView";
export * from "./room/right-panel/PdfViewerView";
export * from "./room/right-panel/MarkdownViewerView";
export * from "./room/right-panel/WidgetContextMenuView";
export * from "./room/timeline/DateSeparatorView";
export * from "./room/timeline/TimelineSeparator";
export * from "./room/timeline/TimelineView";
export * from "./room/timeline/event-tile/actions/ActionBarView";
export * from "./room/timeline/event-tile/EventTileView/DisambiguatedProfile";
export * from "./room/timeline/event-tile/EventTileView/E2eMessageSharedIcon";
export * from "./room/timeline/event-tile/EventTileView/E2ePadlock";
export * from "./room/timeline/event-tile/EventTileView/EncryptionEventView";
export * from "./room/timeline/event-tile/EventTileView/EventPreviewView";
export * from "./room/timeline/event-tile/EventTileView";
export * from "./room/timeline/event-tile/call";
export * from "./room/timeline/event-tile/EventTileView/EventTileBubble";
export * from "./room/timeline/event-tile/EventTileView/MJitsiWidgetEventView";
export * from "./room/timeline/event-tile/EventTileView/MKeyVerificationRequestView";
export * from "./room/timeline/event-tile/EventTileView/PinnedMessageBadge";
export * from "./room/timeline/event-tile/EventTileView/ReplyTileView";
export * from "./room/timeline/event-tile/EventTileView/RoomAvatarEventView";
export * from "./room/timeline/event-tile/EventTileView/TextualEventView";
export * from "./room/timeline/event-tile/body/AudioPlayerView";
export * from "./room/timeline/event-tile/body/DecryptionFailureBodyView";
export * from "./room/timeline/event-tile/body/LinkPreviewsView";
export * from "./room/timeline/event-tile/body/MediaBody";
export * from "./room/timeline/event-tile/EventTileView/ThreadSummary";
export * from "./room/timeline/event-tile/reactions/ReactionsRow";
export * from "./room/timeline/event-tile/reactions/ReactionsRowButton";
export * from "./room/timeline/event-tile/reactions/ReactionsRowButtonTooltip";
export * from "./room/timeline/event-tile/timestamp/MessageTimestampView";
export * from "./room/timeline/event-tile/MediaPreviewGroupView";
export * from "./core/rich-list/RichItem";
export * from "./core/rich-list/RichList";
export * from "./room-list/RoomListHeaderView";
export * from "./room-list/RoomListSearchView";
export * from "./room-list/SectionCreationView";
export * from "./room-list/RoomListView";
export * from "./room-list/VirtualizedRoomListView/RoomListItemWrapper/RoomListItemView";
export * from "./room-list/RoomListPrimaryFilters";
export * from "./room-list/VirtualizedRoomListView";
export * from "./room-list/VirtualizedRoomListView/RoomListSectionHeaderView";
export * from "./room-list/VirtualizedRoomListView/RoomListItemWrapper";
export * from "./core/utils/Box";
export * from "./core/utils/Flex";
export * from "./core/utils/LinkedText";
export * from "./core/utils/Scrollbar";
export * from "./core/VirtualizedList";
export * from "./resize";
export * from "./core/RoomPickerView";
export * from "./core/toast";

// Utils
export * from "./core/i18n/i18n";
export * from "./core/i18n/i18nContext";
export * from "./core/utils/humanize";
export * from "./core/utils/DateUtils";
export * from "./core/utils/numbers";
export * from "./core/utils/FormattingUtils";
export * from "./core/utils/ToastContext";
export * from "./core/i18n/I18nApi";
export * from "./core/utils/linkify";
export * from "./core/userStatus.ts";
export * from "./room/avatar/RoomAvatar";
export * from "./status/SetStatusView";
export * from "./status/StatusTextView";
export * from "./status/UserStatusIconView";
export * from "./devtools/CustomThemesView";
// MVVM
export * from "./core/viewmodel";

export * from "./desktop/DesktopAccountDockView";

export * from "./desktop/ArrivalView";
export * from "./desktop/DesktopContactsView";
export * from "./desktop/DiscoverView";
export * from "./desktop/DiscoverPreviewView";

export * from "./desktop/DesktopVoiceControlsView";
export * from "./desktop/DesktopVoiceVideoSettingsView";
export * from "./desktop/MicrophoneInputWarningView";
export * from "./desktop/DesktopCallStageView";
export * from "./desktop/StreamPipView";
export * from "./desktop/DesktopScreenSharePickerView";
export * from "./desktop/DesktopRoomSettingsView";
export * from "./desktop/ColorThemeView";
export * from "./desktop/MessageDisplayView";
export * from "./desktop/DesktopUpdatesView";
export * from "./desktop/AccountOverviewView";
export * from "./desktop/SettingsSidebarHeaderView";
// Icons that act out what their button does, named under LiveIcons so they never clash with Compound's icons.
export * as LiveIcons from "./desktop/LiveIcons";

export * from "./presence/PresenceGlyph";
export * from "./presence/PresenceMenuView";
export * from "./room/PinnedMessagesView";
export * from "./desktop/DesktopThreadBrowserView";
export * from "./desktop/DesktopThreadCreateView";
export * from "./desktop/ProfileAppearance";
export * from "./desktop/DesktopProfileIdentity";
export * from "./desktop/RoleAppearance";
export * from "./desktop/ServerRolesView";
export * from "./desktop/DesktopProfilePopoutView";
export * from "./desktop/DesktopFullProfileView";
export * from "./desktop/DesktopProfileEditorView";
export * from "./desktop/ChannelKindPicker";
export * from "./desktop/TextChannelIcon";
export * from "./desktop/ServerVoiceActivity";
export * from "./desktop/ChannelMenuView";
export * from "./desktop/VoiceUserMenuView";
export * from "./desktop/TopicDialogView";
export * from "./desktop/CategoryDialogView";
export * from "./desktop/ServerNicknameDialogView";
export * from "./desktop/MemberTimeoutDialogView";
export * from "./desktop/ChannelPermissionsView";
export * from "./desktop/ViewAsRoleBarView";
export * from "./desktop/MuteMenu";
export * from "./desktop/UnreadConversationsView";
export * from "./desktop/ServerMenuView";
export * from "./desktop/ServerDiscoverySettingsView";
export * from "./desktop/DesktopSearchBoxView";
export * from "./desktop/DesktopSearchResultsView";
export * from "./desktop/DesktopKeybindsView";

export * from "./desktop/DeleteChannelView";
export * from "./desktop/DeleteServerView";
export * from "./desktop/ImageCropView";
export * from "./desktop/PromoteToPeerView";
export * from "./desktop/RecoveryKitView";
export * from "./desktop/CreateServerView";
export * from "./desktop/ChooseServerChannelsView";
export * from "./desktop/IncomingCallView";
export * from "./desktop/DmOngoingCallView";

export * from "./desktop/SoundboardView";
export * from "./desktop/WatchTogetherView";
export * from "./desktop/RemotePlayView";

export * from "./activities/ActivityCard";
export * from "./activities/ActivityStatusLine";
export * from "./activities/UserActivityView";
export * from "./activities/MemberListActivityView";
export * from "./activities/ActiveNowView";
export * from "./activities/ActivityPrivacyView";
export * from "./activities/RegisteredGamesView";
export * from "./activities/ActivityPanelView";
export * from "./activities/ProfileGamesView";
