import {
    BaseViewModel,
    type DesktopFullProfileViewActions,
    type DesktopFullProfileViewSnapshot,
    type DesktopProfileMutualItem,
    type DesktopProfilePopoutViewActions,
    type DesktopProfilePopoutViewSnapshot,
    type DesktopProfileRole,
    type UserStatus,
} from "@element-hq/web-shared-components";
import {
    ClientEvent,
    EventTimeline,
    EventType,
    MatrixEvent,
    RoomMember,
    RoomMemberEvent,
    User,
    UserEvent,
    type MatrixClient,
    type Room,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { CryptoEvent } from "matrix-js-sdk/src/crypto-api";
import { copyPlainTextToClipboard } from "@element-hq/element-web-shared-utils";
import { logger } from "matrix-js-sdk/src/logger";

import { getMergedPresence } from "../../presence/useMergedPresence";
import { AetherPresenceService } from "../../presence/AetherPresenceService";
import { AetherPresenceStoreEvent } from "../../presence/AetherPresenceStore";
import Presence from "../../Presence";
import { mediaFromMxc } from "../../customisations/Media";
import { getPowerLevelRole } from "../../Roles";
import { fetchUserStatus } from "../../utils/userStatus";
import { formatDate, formatFullDateNoTime } from "../../DateUtils";
import DMRoomMap from "../../utils/DMRoomMap";
import SettingsStore from "../../settings/SettingsStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { verifyUser } from "../../verification";
import { DirectoryMember, startDmOnFirstMessage } from "../../utils/direct-messages";
import { findDMRoom } from "../../utils/dm/findDMRoom";
import { makeUserPermalink } from "../../utils/permalinks/Permalinks";
import { TimelineRenderingType } from "../../contexts/RoomContext";
import { RightPanelPhases } from "../../stores/right-panel/RightPanelStorePhases";
import type RightPanelStore from "../../stores/right-panel/RightPanelStore";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type ComposerInsertPayload } from "../../dispatcher/payloads/ComposerInsertPayload";
import { type OpenSpaceSettingsPayload } from "../../dispatcher/payloads/OpenSpaceSettingsPayload";
import { SpaceSettingsTab } from "../../components/views/dialogs/SpaceSettingsDialog";
import {
    confirmAndIgnoreUser,
    unignoreUser,
} from "../../components/viewmodels/right_panel/user_info/UserInfoIgnoreButtonViewModel";
import { EDITOR_STATE_STORAGE_PREFIX } from "../../components/views/rooms/SendMessageComposer";
import { UserTab } from "../../components/views/dialogs/UserTab";
import { type OpenToTabPayload } from "../../dispatcher/payloads/OpenToTabPayload";
import { RichProfileStore } from "../../profile/RichProfileStore";
import {
    appearanceFromRichProfile,
    boardFromRichProfile,
    linksFromRichProfile,
    localTimeFromRichProfile,
} from "../../profile/richProfileView";
import { wornSpaceTag } from "../../profile/spaceTag";
import { getUserNote, setUserNote } from "../../profile/userNotes";
import { VoiceActivityIndex, voiceActivity } from "../../profile/voiceActivity";
import { mayChangeNickname, serverOfRoom } from "../../utils/serverNickname";
import { showServerNicknameDialog } from "../../components/views/desktop/DesktopServerNicknameDialog";
import { RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { type ServerRoles } from "../../roles/ServerRoles";
import { type Role } from "../../roles/roleEvents";
import { roleIconValue } from "../../roles/useRoleAppearance";
import { giveRole, setMemberTimeout } from "../../roles/applyRoles";
import { showMemberTimeoutDialog } from "../../components/views/desktop/DesktopMemberTimeoutDialog";

/** One snapshot serves both the popout card and the full profile. */
export type DesktopProfileViewSnapshot = DesktopFullProfileViewSnapshot & DesktopProfilePopoutViewSnapshot;

/** Matrix dependencies and host callbacks for a profile surface. */
export interface DesktopProfileViewModelProps {
    client: MatrixClient;
    member: RoomMember | User;
    /** The room the person was clicked in, for roles and permissions. */
    room?: Room;
    /** The Space whose roles the member list shows, when the room belongs to the active Space. */
    roleSpace?: Room | null;
    rightPanelStore: RightPanelStore;
    /** Whether the room being viewed has a composer that can receive a mention. */
    isRoomViewed: boolean;
    /** Load the extra facts only the full profile shows. */
    full: boolean;
    /**
     * Images already loaded where the person was clicked. One showing their current avatar is shown while the larger
     * one loads; the others, such as a nameplate or an older avatar, are ignored.
     */
    avatarPreviewUrls?: string[];
    onClose(this: void): void;
    onOpenFull(this: void): void;
}

/** Projects Element's real profile, presence, role and verification data; every action delegates to existing flows. */
export class DesktopProfileViewModel
    extends BaseViewModel<DesktopProfileViewSnapshot, DesktopProfileViewModelProps>
    implements DesktopProfilePopoutViewActions, DesktopFullProfileViewActions
{
    private status?: UserStatus;
    private verification?: { verified: boolean; deviceCount: number; hasCrossSigningKeys: boolean };

    public constructor(props: DesktopProfileViewModelProps) {
        super(props, DesktopProfileViewModel.project(props, {}));
        const { client } = props;
        for (const event of [
            UserEvent.Presence,
            UserEvent.LastPresenceTs,
            UserEvent.DisplayName,
            UserEvent.AvatarUrl,
            ClientEvent.AccountData,
            ClientEvent.UserProfileUpdate,
            RoomMemberEvent.PowerLevel,
            RoomMemberEvent.Name,
            RoomMemberEvent.Membership,
            CryptoEvent.UserTrustStatusChanged,
            CryptoEvent.DevicesUpdated,
        ]) {
            // Every one of these only means "re-read": the handlers take different arguments.
            this.disposables.trackListener(client, event, this.refresh);
        }
        this.disposables.trackListener(client, ClientEvent.Event, this.onEvent);
        this.disposables.trackListener(RoleStore.instance, RoleStoreEvent.Changed, this.refresh);
        const store = RichProfileStore.forClient(client);
        this.disposables.track(store.subscribe(props.member.userId, this.refresh));
        this.disposables.track(VoiceActivityIndex.instance.subscribe(this.refresh));
        const presenceStore = AetherPresenceService.instance.store;
        if (presenceStore) {
            this.disposables.trackListener(presenceStore, AetherPresenceStoreEvent.Update, (userId: unknown) => {
                if (userId === props.member.userId) this.refresh();
            });
        }
        // Your own status changes when you pick another, without anything arriving from the server.
        if (props.member.userId === client.getUserId()) {
            this.disposables.track(Presence.forClient(client).watchDesired(this.refresh));
        }
        void store.request(props.member.userId, { onOpen: true });
        void this.loadVerification();
        void this.loadStatus();
        if (props.full) void this.loadMutualRooms();
    }

    private static identity(props: DesktopProfileViewModelProps): {
        userId: string;
        name: string;
        mxc?: string;
        user: User | null;
        member?: RoomMember;
    } {
        const { client, member, room } = props;
        const userId = member.userId;
        const roomMember = room?.getMember(userId) ?? (member instanceof RoomMember ? member : undefined);
        const user = client.getUser(userId) ?? (member instanceof User ? member : null);
        return {
            userId,
            name: roomMember?.name || user?.displayName || userId,
            mxc: roomMember?.getMxcAvatarUrl() || user?.avatarUrl || undefined,
            user,
            member: roomMember,
        };
    }

    /** The server of the room the person was clicked in, and its roles, outside direct conversations. */
    private static server(props: DesktopProfileViewModelProps): { space: Room; roles: ServerRoles } | undefined {
        const { client, room, roleSpace } = props;
        if (!room || new DMRoomMap(client).getUserIdForRoomId(room.roomId)) return undefined;
        const space = roleSpace ?? serverOfRoom(client, room);
        return space ? { space, roles: RoleStore.instance.rolesOf(space) } : undefined;
    }

    /** The server whose roles the profile shows and edits, when it has any. */
    private static serverRoles(props: DesktopProfileViewModelProps): { space: Room; roles: ServerRoles } | undefined {
        const server = DesktopProfileViewModel.server(props);
        return server?.roles.hasRoles ? server : undefined;
    }

    /** Whether the viewer may give roles in the server: its owners, and anyone whose roles grant Manage Roles. */
    private static canManageRoles(props: DesktopProfileViewModelProps): boolean {
        const server = DesktopProfileViewModel.server(props);
        if (!server) return false;
        const me = props.client.getSafeUserId();
        return server.roles.isOwner(me) || server.roles.serverPermissions(me).has("manage_roles");
    }

    private static roleChip(client: MatrixClient, role: Role, removable: boolean): DesktopProfileRole {
        return {
            key: role.id,
            label: role.name,
            colours: role.colours,
            icon: role.icon ? roleIconValue(client, role.icon) : undefined,
            removable,
        };
    }

    /** The roles of the server the viewer may give the person. */
    private static assignableRoles(props: DesktopProfileViewModelProps, userId: string): DesktopProfileRole[] {
        const server = DesktopProfileViewModel.serverRoles(props);
        if (!server) return [];
        const { roles } = server;
        const me = props.client.getSafeUserId();
        const held = new Set(roles.rolesOf(userId).map((role) => role.id));
        return roles.roles
            .filter((role) => !held.has(role.id) && roles.canManageRole(me, role))
            .map((role) => DesktopProfileViewModel.roleChip(props.client, role, false));
    }

    private static roles(
        props: DesktopProfileViewModelProps,
        userId: string,
        member?: RoomMember,
    ): DesktopProfileRole[] {
        const { client, room, roleSpace } = props;
        // A direct conversation has no roles worth showing: its creator simply holds the top level.
        if (!room || new DMRoomMap(client).getUserIdForRoomId(room.roomId)) return [];
        // A server with roles shows them, as Discord does, in place of Matrix's power levels.
        const server = DesktopProfileViewModel.serverRoles(props);
        if (server) {
            const me = client.getSafeUserId();
            return server.roles
                .rolesOf(userId)
                .map((role) => DesktopProfileViewModel.roleChip(client, role, server.roles.canManageRole(me, role)));
        }
        const roles: DesktopProfileRole[] = [];
        if (roleSpace) {
            const spaceMember = roleSpace.getMember(userId);
            const level = spaceMember?.membership === KnownMembership.Join ? spaceMember.powerLevel : 0;
            const role = getPowerLevelRole(level);
            if (role) roles.push({ key: `space-${role.level}`, label: role.label });
        }
        const channelRole = member && getPowerLevelRole(member.powerLevel);
        if (channelRole && !roles.some((role) => role.label === channelRole.label)) {
            roles.push({ key: `room-${channelRole.level}`, label: channelRole.label });
        }
        return roles;
    }

    /** Everything that can be read synchronously; asynchronous facts arrive through `extra`. */
    private static project(
        props: DesktopProfileViewModelProps,
        extra: Partial<DesktopProfileViewSnapshot> & {
            verification?: { verified: boolean; deviceCount: number; hasCrossSigningKeys: boolean };
        },
    ): DesktopProfileViewSnapshot {
        const { client, room } = props;
        const { userId, name, mxc, member } = DesktopProfileViewModel.identity(props);
        const isMe = userId === client.getUserId();
        // The same status the member list shows: the homeserver's, merged with what Aether clients report and with
        // your own choice, so it is right on servers that do not share presence. Seen activity alone, as in the
        // member list, is not a status.
        const merged = getMergedPresence(client, userId);
        const presence = merged && merged.source !== "activity" ? merged.state : undefined;
        const shownPresence =
            presence === "online" || presence === "unavailable" || presence === "busy" ? presence : "offline";
        const me = room?.getMember(client.getSafeUserId());
        const canModerate =
            !isMe &&
            !!room &&
            !!me &&
            member?.membership === KnownMembership.Join &&
            me.powerLevel > member.powerLevel &&
            ["kick", "ban", "redact"].some((action) =>
                room.currentState.hasSufficientPowerLevelFor(action as "kick" | "ban" | "redact", me.powerLevel),
            );
        const verification = extra.verification;
        const memberSince =
            props.full && room && member?.membership === KnownMembership.Join ? joinedAt(room, userId) : undefined;
        // An ignored person's styling goes with their messages, and the viewer may have turned all of it off.
        const shared = isMe ? [] : mutualSpaces(client, userId);
        const rich =
            client.isUserIgnored(userId) || !SettingsStore.getValue("showProfileAppearance")
                ? undefined
                : RichProfileStore.forClient(client).get(userId);
        return {
            userId,
            displayName: name,
            avatarUrl: mxc ? (mediaFromMxc(mxc).getThumbnailOfSourceHttp(160, 160, "crop") ?? undefined) : undefined,
            avatarPreviewUrl: mxc ? props.avatarPreviewUrls?.find((url) => showsMedia(url, mxc)) : undefined,
            presence: shownPresence,
            roles: DesktopProfileViewModel.roles(props, userId, member),
            assignableRoles: DesktopProfileViewModel.assignableRoles(props, userId),
            canManageRoles: DesktopProfileViewModel.canManageRoles(props),
            status: extra.status ?? rich?.status,
            appearance: rich && appearanceFromRichProfile(rich, mxc),
            pronouns: rich?.pronouns,
            bio: rich?.bio,
            links: rich && linksFromRichProfile(rich),
            tag: rich && wornSpaceTag(client, rich, userId),
            localTime: rich && localTimeFromRichProfile(rich),
            board: rich && boardFromRichProfile(rich),
            note: props.full && !isMe && !client.isGuest() ? getUserNote(client, userId) : undefined,
            isMe,
            canMessage: !isMe && !client.isGuest(),
            canVerify:
                !isMe &&
                !client.isGuest() &&
                !!verification &&
                !verification.verified &&
                verification.deviceCount > 0 &&
                verification.hasCrossSigningKeys,
            isVerified: !!verification?.verified,
            canMention:
                props.isRoomViewed &&
                !!room &&
                !room.isSpaceRoom() &&
                !!room.getMember(userId) &&
                member?.membership === KnownMembership.Join,
            isIgnored: client.isUserIgnored(userId),
            canModerate,
            canChangeNickname: DesktopProfileViewModel.canChangeNickname(client, room, userId),
            ...DesktopProfileViewModel.timeoutState(props, userId),
            busy: extra.busy ?? false,
            error: extra.error ?? false,
            memberSince,
            verification:
                verification && (verification.verified || verification.deviceCount > 0)
                    ? { verified: verification.verified, deviceCount: verification.deviceCount }
                    : undefined,
            mutualRooms: extra.mutualRooms ?? { state: props.full ? "loading" : "unsupported", items: [] },
            mutualSpaces: props.full ? shared : [],
            mutual: isMe ? undefined : { count: shared.length, faces: shared.slice(0, 3) },
            // As in the member list, someone who appears offline shows no voice channel.
            activity:
                shownPresence === "offline"
                    ? undefined
                    : voiceActivity(client, VoiceActivityIndex.instance.roomOf(userId)),
        };
    }

    private readonly refresh = (): void => {
        const { busy, error, mutualRooms } = this.snapshot.current;
        this.snapshot.merge(
            DesktopProfileViewModel.project(this.props, {
                status: this.status,
                verification: this.verification,
                busy,
                error,
                mutualRooms,
            }),
        );
    };

    private readonly onEvent = (event: unknown): void => {
        if (
            event instanceof MatrixEvent &&
            event.getType() === "m.presence" &&
            event.getSender() === this.props.member.userId
        )
            this.refresh();
    };

    public setNote = (note: string): void => {
        const { client, member } = this.props;
        setUserNote(client, member.userId, note).catch((error) => logger.warn("Could not save the note", error));
    };

    public editProfile = (): void => {
        this.props.onClose();
        defaultDispatcher.dispatch<OpenToTabPayload>({
            action: Action.ViewUserSettings,
            initialTabId: UserTab.Profile,
        });
    };

    private loadStatus = async (): Promise<void> => {
        if (!SettingsStore.getValue("feature_user_status")) return;
        try {
            this.status = await fetchUserStatus(this.props.client, this.props.member.userId);
        } catch (error) {
            logger.warn("Could not load profile status", error);
            return;
        }
        if (!this.isDisposed) this.refresh();
    };

    private loadVerification = async (): Promise<void> => {
        const { client, member } = this.props;
        const crypto = client.getCrypto();
        if (!crypto) return;
        try {
            const [trust, devices, hasCrossSigningKeys] = await Promise.all([
                crypto.getUserVerificationStatus(member.userId),
                crypto.getUserDeviceInfo([member.userId], true),
                crypto.userHasCrossSigningKeys(member.userId, true),
            ]);
            this.verification = {
                verified: trust.isVerified(),
                deviceCount: devices.get(member.userId)?.size ?? 0,
                hasCrossSigningKeys,
            };
        } catch (error) {
            logger.warn("Could not load profile verification", error);
            return;
        }
        if (!this.isDisposed) this.refresh();
    };

    private loadMutualRooms = async (): Promise<void> => {
        const { client, member } = this.props;
        if (member.userId === client.getUserId()) return;
        this.snapshot.merge({ mutualRooms: { state: "loading", items: [] } });
        try {
            if (!(await client.doesServerSupportMutualRooms())) {
                if (!this.isDisposed) this.snapshot.merge({ mutualRooms: { state: "unsupported", items: [] } });
                return;
            }
            const ids = await client.getMutualRooms(member.userId);
            const dmMap = new DMRoomMap(client);
            const items = ids
                .map((id) => client.getRoom(id))
                .filter(
                    (room): room is Room =>
                        !!room &&
                        !room.isSpaceRoom() &&
                        room.getMyMembership() === KnownMembership.Join &&
                        !dmMap.getUserIdForRoomId(room.roomId),
                )
                .map((room) => roomItem(room))
                .sort((a, b) => a.name.localeCompare(b.name));
            if (!this.isDisposed) this.snapshot.merge({ mutualRooms: { state: "ready", items } });
        } catch (error) {
            logger.warn("Could not load mutual rooms", error);
            if (!this.isDisposed) this.snapshot.merge({ mutualRooms: { state: "error", items: [] } });
        }
    };

    public retryMutualRooms = (): void => {
        void this.loadMutualRooms();
    };

    /**
     * Opens the existing direct conversation or begins a new one using Element's own DM flow. A typed message is
     * carried into that room's composer as a draft rather than sent here, so sending, encryption and the
     * create-on-first-message behaviour all stay with the real composer.
     */
    public message = async (draft: string): Promise<void> => {
        const { client, member } = this.props;
        const { busy, canMessage } = this.snapshot.current;
        if (busy || !canMessage) return;
        this.snapshot.merge({ busy: true, error: false });
        try {
            const roomMember = member instanceof RoomMember ? member : undefined;
            const target = new DirectoryMember({
                user_id: member.userId,
                display_name: roomMember?.rawDisplayName ?? (member as User).rawDisplayName,
                avatar_url: roomMember?.getMxcAvatarUrl() ?? (member as User).avatarUrl,
            });
            const text = draft.trim();
            const existing = findDMRoom(client, [target]);
            if (text && existing) this.deliverDraft(existing.roomId, text);
            const roomId = await startDmOnFirstMessage(client, [target]);
            if (!roomId) throw new Error("No direct conversation could be opened");
            // A new DM only exists once the first message is sent, so its room ID is known only now.
            if (text && !existing) this.deliverDraft(roomId, text);
            this.props.onClose();
        } catch (error) {
            logger.warn("Could not open the direct conversation", error);
            if (!this.isDisposed) this.snapshot.merge({ busy: false, error: true });
        }
    };

    private deliverDraft(roomId: string, text: string): void {
        if (this.props.room?.roomId === roomId && this.props.isRoomViewed) {
            // The composer is already mounted and will not re-read its stored draft.
            defaultDispatcher.dispatch<ComposerInsertPayload>({
                action: Action.ComposerInsert,
                text,
                timelineRenderingType: TimelineRenderingType.Room,
            });
            return;
        }
        const key = EDITOR_STATE_STORAGE_PREFIX + roomId;
        let saved: { parts: { type: string; text: string }[]; replyEventId?: string } = { parts: [] };
        try {
            const stored = localStorage.getItem(key);
            if (stored) saved = JSON.parse(stored);
        } catch {
            // An unreadable draft is replaced rather than blocking the message.
        }
        const last = saved.parts[saved.parts.length - 1];
        saved.parts.push({ type: "plain", text: last && !/\s$/.test(last.text ?? "") ? ` ${text}` : text });
        localStorage.setItem(key, JSON.stringify(saved));
    }

    public verify = (): void => {
        const { client, member, rightPanelStore } = this.props;
        const user = client.getUser(member.userId) ?? User.createUser(member.userId, client);
        this.props.onClose();
        verifyUser(rightPanelStore, client, user);
    };

    public mention = (): void => {
        defaultDispatcher.dispatch<ComposerInsertPayload>({
            action: Action.ComposerInsert,
            userId: this.props.member.userId,
            timelineRenderingType: TimelineRenderingType.Room,
        });
        this.props.onClose();
    };

    public copyLink = (): void => {
        void copyPlainTextToClipboard(makeUserPermalink(this.props.member.userId));
    };

    public toggleIgnore = (): void => {
        const { client, member } = this.props;
        if (client.isUserIgnored(member.userId)) void unignoreUser(client, member.userId);
        else void confirmAndIgnoreUser(client, member);
    };

    /** Whether the user may change the person's nickname in the server of the room being viewed. */
    private static canChangeNickname(client: MatrixClient, room: Room | undefined, userId: string): boolean {
        const server = room && serverOfRoom(client, room);
        return !!server && mayChangeNickname(server, client.getSafeUserId(), userId);
    }

    public changeNickname = (): void => {
        const { client, room, member } = this.props;
        const server = room && serverOfRoom(client, room);
        if (!server) return;
        this.props.onClose();
        showServerNicknameDialog(client, server, member.userId);
    };

    /** Moderation (kick, ban, power level) lives in the room info panel; this hands the member over to it. */
    public moderate = (): void => {
        const { rightPanelStore, room, member } = this.props;
        const roomMember = room?.getMember(member.userId);
        if (!roomMember) return;
        rightPanelStore.setCards([
            { phase: RightPanelPhases.RoomSummary },
            { phase: RightPanelPhases.MemberList },
            { phase: RightPanelPhases.MemberInfo, state: { member: roomMember } },
        ]);
        this.props.onClose();
    };

    /** Give the person a role, or take it away, and carry the change into the server's rooms. */
    private setRole(roleId: string, held: boolean): void {
        const server = DesktopProfileViewModel.serverRoles(this.props);
        const role = server?.roles.role(roleId);
        const { client, member } = this.props;
        if (!server || !role || !server.roles.canManageRole(client.getSafeUserId(), role)) return;
        giveRole(client, server.space, server.roles, roleId, member.userId, held).then(
            (result) => {
                if (result.failed.length) logger.warn("Some channels did not take the role change", result.failed);
            },
            (error) => logger.warn("Could not change the person's roles", error),
        );
    }

    /** Whether the viewer may time the person out in the server, and until when they are timed out. */
    private static timeoutState(
        props: DesktopProfileViewModelProps,
        userId: string,
    ): { canTimeout: boolean; timedOutUntil?: string } {
        const server = DesktopProfileViewModel.serverRoles(props);
        if (!server) return { canTimeout: false };
        const until = server.roles.timedOutUntil(userId, Date.now());
        return {
            canTimeout: server.roles.canTimeout(props.client.getSafeUserId(), userId),
            timedOutUntil: until === undefined ? undefined : formatDate(new Date(until)),
        };
    }

    public timeout = (): void => {
        const server = DesktopProfileViewModel.serverRoles(this.props);
        if (server) showMemberTimeoutDialog(this.props.client, server.space, this.props.member.userId);
    };

    public removeTimeout = (): void => {
        const server = DesktopProfileViewModel.serverRoles(this.props);
        const { client, member } = this.props;
        if (!server || !server.roles.canTimeout(client.getSafeUserId(), member.userId)) return;
        setMemberTimeout(client, server.space, server.roles, member.userId, undefined).then(
            (result) => {
                if (result.failed.length) logger.warn("Some channels did not take the lifted timeout", result.failed);
            },
            (error) => logger.warn("Could not lift the timeout", error),
        );
    };

    public addRole = (roleId: string): void => this.setRole(roleId, true);

    /** Open the server's Roles settings, where roles are created and edited. */
    public manageRoles = (): void => {
        const server = DesktopProfileViewModel.server(this.props);
        if (!server) return;
        this.props.onClose();
        defaultDispatcher.dispatch<OpenSpaceSettingsPayload>({
            action: Action.OpenSpaceSettings,
            space: server.space,
            initialTabId: SpaceSettingsTab.ServerRoles,
        });
    };
    public removeRole = (roleId: string): void => this.setRole(roleId, false);

    public openFullProfile = (): void => this.props.onOpenFull();
    public close = (): void => this.props.onClose();

    public openRoom = (id: string): void => {
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: id,
            metricsTrigger: undefined,
        });
        this.props.onClose();
    };
}

/** Whether a media web address downloads or thumbnails the given `mxc://` content, on any media API version. */
function showsMedia(url: string, mxc: string): boolean {
    const content = /^mxc:\/\/([^/]+)\/([^/?#]+)$/.exec(mxc);
    if (!content) return false;
    let segments: string[];
    try {
        segments = new URL(url).pathname.split("/").map(decodeURIComponent);
    } catch {
        return false;
    }
    return segments.some(
        (segment, index) =>
            (segment === "thumbnail" || segment === "download") &&
            segments[index + 1] === content[1] &&
            segments[index + 2] === content[2],
    );
}

function roomItem(room: Room): DesktopProfileMutualItem {
    const mxc = room.getMxcAvatarUrl();
    return {
        id: room.roomId,
        name: room.name,
        avatarUrl: mxc ? (mediaFromMxc(mxc).getThumbnailOfSourceHttp(64, 64, "crop") ?? undefined) : undefined,
    };
}

/** Joined Spaces that also list this person as joined, using only members already known locally. */
function mutualSpaces(client: MatrixClient, userId: string): DesktopProfileMutualItem[] {
    return client
        .getRooms()
        .filter(
            (room) =>
                room.isSpaceRoom() &&
                room.getMyMembership() === KnownMembership.Join &&
                room.getMember(userId)?.membership === KnownMembership.Join,
        )
        .map((room) => roomItem(room))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * When the person's current stay in the room began, from the join event in the history loaded so far. A profile
 * change keeps the membership as "join", so only events that follow a non-join state count.
 */
function joinedAt(room: Room, userId: string): { text: string; datetime: string } | undefined {
    let timeline = room.getLiveTimeline();
    while (timeline) {
        const events = timeline.getEvents();
        for (let i = events.length - 1; i >= 0; i--) {
            const event = events[i];
            if (
                event.getType() === EventType.RoomMember &&
                event.getStateKey() === userId &&
                event.getContent().membership === KnownMembership.Join &&
                event.getPrevContent().membership !== KnownMembership.Join
            ) {
                const date = new Date(event.getTs());
                return { text: formatFullDateNoTime(date), datetime: date.toISOString() };
            }
        }
        const previous = timeline.getNeighbouringTimeline(EventTimeline.BACKWARDS);
        if (!previous) break;
        timeline = previous;
    }
    return undefined;
}
