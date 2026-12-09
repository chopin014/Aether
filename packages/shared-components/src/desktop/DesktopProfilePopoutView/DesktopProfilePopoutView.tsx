import React, { type JSX, type FormEvent, type ReactNode, useId, useState } from "react";
import { Button, IconButton, Menu, MenuItem, Text } from "@vector-im/compound-web";
import EditIcon from "@vector-im/compound-design-tokens/assets/web/icons/edit";
import ChatIcon from "@vector-im/compound-design-tokens/assets/web/icons/chat";
import OverflowHorizontalIcon from "@vector-im/compound-design-tokens/assets/web/icons/overflow-horizontal";
import CheckCircleIcon from "@vector-im/compound-design-tokens/assets/web/icons/check-circle";
import TimeIcon from "@vector-im/compound-design-tokens/assets/web/icons/time";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import {
    DesktopProfileActivityCard,
    DesktopProfileBanner,
    DesktopProfileBio,
    DesktopProfileMutualLine,
    DesktopProfileNames,
    DesktopProfileRoles,
    DesktopProfileSurface,
    type DesktopProfileIdentitySnapshot,
} from "../DesktopProfileIdentity";
import styles from "./DesktopProfilePopoutView.module.css";

/** What the profile card can offer for this person, in this room, right now. */
export interface DesktopProfileAvailability {
    isMe: boolean;
    /** A direct conversation can be opened with this user. */
    canMessage: boolean;
    /** Verification can be started with this user. */
    canVerify: boolean;
    isVerified: boolean;
    /** The user can be mentioned in the composer of the room being viewed. */
    canMention: boolean;
    isIgnored: boolean;
    /** The current user may moderate this member, which hands over to the room info panel. */
    canModerate: boolean;
    /** The current user may change this person's nickname in the server of the room being viewed. */
    canChangeNickname?: boolean;
    /** The current user may time this person out in the server of the room being viewed, or lift their timeout. */
    canTimeout?: boolean;
    /** When the person's timeout in that server ends, ready to show, while they are timed out. */
    timedOutUntil?: string;
}

/** Everything the popout card renders. */
export interface DesktopProfilePopoutViewSnapshot extends DesktopProfileIdentitySnapshot, DesktopProfileAvailability {
    /** A direct message is being opened. */
    busy: boolean;
    /** The direct message could not be opened. */
    error: boolean;
}

/** Actions the popout card can invoke; each maps to an existing Element action. */
export interface DesktopProfilePopoutViewActions {
    /** Open (or begin) the direct conversation, carrying the draft into its composer. */
    message(this: void, draft: string): void;
    verify(this: void): void;
    mention(this: void): void;
    copyLink(this: void): void;
    toggleIgnore(this: void): void;
    moderate(this: void): void;
    /** Open the dialog that changes the person's nickname in the server. Offered when `canChangeNickname`. */
    changeNickname?(this: void): void;
    openFullProfile(this: void): void;
    /** Open the dialog that times the person out. Offered when `canTimeout` and they aren't timed out. */
    timeout?(this: void): void;
    /** Lift the person's timeout. Offered when `canTimeout` and they are timed out. */
    removeTimeout?(this: void): void;
    /** Give the person one of the server's roles. Offered when `assignableRoles` lists any. */
    addRole?(this: void, roleId: string): void;
    /** Take a role from the person. Offered on roles marked removable. */
    removeRole?(this: void, roleId: string): void;
    /** Open the server's role settings. Offered in the role picker when `canManageRoles`. */
    manageRoles?(this: void): void;
    /** Open a room, such as the voice channel the person is in. */
    openRoom(this: void, id: string): void;
    /** Open the profile editor. Only offered on the person's own profile. */
    editProfile(this: void): void;
    close(this: void): void;
}

/** Contract for the profile popout. */
export type DesktopProfilePopoutViewModel = ViewModel<
    DesktopProfilePopoutViewSnapshot,
    DesktopProfilePopoutViewActions
>;

/** Properties for the profile popout card. */
interface DesktopProfilePopoutViewProps {
    vm: DesktopProfilePopoutViewModel;
    /** What the person is doing, such as games and music, shown under the voice card. */
    activitySlot?: ReactNode;
    /** More entries for the ⋯ menu, such as hiding the viewer's activity from this person. */
    extraMenuItems?: DesktopProfileMenuItem[];
}

/** An entry the host adds to the profile's ⋯ menu. */
export interface DesktopProfileMenuItem {
    id: string;
    label: string;
    onSelect: () => void;
}

/** A small Discord-style profile card: banner, identity, bio, roles and a message field. */
export function DesktopProfilePopoutView({
    vm,
    activitySlot,
    extraMenuItems,
}: DesktopProfilePopoutViewProps): JSX.Element {
    const { translate: _t } = useI18n();
    const snapshot = useViewModel(vm);
    const [draft, setDraft] = useState("");
    const [menuOpen, setMenuOpen] = useState(false);
    const nameId = useId();
    const { displayName, canMessage, busy, error } = snapshot;

    const submit = (event: FormEvent): void => {
        event.preventDefault();
        if (!busy) vm.message(draft);
    };

    return (
        <section aria-labelledby={nameId}>
            <DesktopProfileSurface identity={snapshot} className={styles.card}>
                <DesktopProfileBanner
                    identity={snapshot}
                    size="popout"
                    renderAvatar={(avatar) => (
                        <button
                            type="button"
                            className={styles.plainButton}
                            aria-label={_t("desktop|profile|view_full", { name: displayName })}
                            onClick={vm.openFullProfile}
                        >
                            {avatar}
                        </button>
                    )}
                >
                    {snapshot.canVerify && (
                        <IconButton
                            className={styles.action}
                            size="28px"
                            tooltip={_t("desktop|profile|verify")}
                            onClick={vm.verify}
                        >
                            <CheckCircleIcon />
                        </IconButton>
                    )}
                    {canMessage && (
                        <IconButton
                            className={styles.action}
                            size="28px"
                            tooltip={_t("desktop|profile|message_button")}
                            onClick={() => vm.message("")}
                        >
                            <ChatIcon />
                        </IconButton>
                    )}
                    <Menu
                        className={styles.menu}
                        open={menuOpen}
                        onOpenChange={setMenuOpen}
                        title={_t("desktop|profile|more")}
                        showTitle={false}
                        align="end"
                        trigger={
                            <IconButton className={styles.action} size="28px" tooltip={_t("desktop|profile|more")}>
                                <OverflowHorizontalIcon />
                            </IconButton>
                        }
                    >
                        <MenuItem label={_t("desktop|profile|view_full_menu")} onSelect={vm.openFullProfile} />
                        {snapshot.canMention && (
                            <MenuItem label={_t("desktop|profile|mention")} onSelect={vm.mention} />
                        )}
                        <MenuItem label={_t("desktop|profile|copy_link")} onSelect={vm.copyLink} />
                        {extraMenuItems?.map((item) => (
                            <MenuItem key={item.id} label={item.label} onSelect={item.onSelect} />
                        ))}
                        {!snapshot.isMe && (
                            <MenuItem
                                kind={snapshot.isIgnored ? undefined : "critical"}
                                label={
                                    snapshot.isIgnored ? _t("desktop|profile|unignore") : _t("desktop|profile|ignore")
                                }
                                onSelect={vm.toggleIgnore}
                            />
                        )}
                        {snapshot.canChangeNickname && vm.changeNickname && (
                            <MenuItem label={_t("desktop|profile|change_nickname")} onSelect={vm.changeNickname} />
                        )}
                        {snapshot.canTimeout && snapshot.timedOutUntil && vm.removeTimeout && (
                            <MenuItem label={_t("desktop|profile|remove_timeout")} onSelect={vm.removeTimeout} />
                        )}
                        {snapshot.canTimeout && !snapshot.timedOutUntil && vm.timeout && (
                            <MenuItem
                                kind="critical"
                                label={_t("desktop|profile|timeout", { name: displayName })}
                                onSelect={vm.timeout}
                            />
                        )}
                        {snapshot.canModerate && (
                            <MenuItem label={_t("desktop|profile|moderate")} onSelect={vm.moderate} />
                        )}
                    </Menu>
                </DesktopProfileBanner>
                <div className={styles.body}>
                    <DesktopProfileNames
                        identity={snapshot}
                        nameId={nameId}
                        renderName={(name) => (
                            <button type="button" className={styles.nameButton} onClick={vm.openFullProfile}>
                                {name}
                            </button>
                        )}
                    />
                    {snapshot.timedOutUntil && (
                        <Text as="p" size="sm" weight="semibold" className={styles.timedOut}>
                            <TimeIcon aria-hidden="true" />
                            {_t("desktop|profile|timed_out_until", { time: snapshot.timedOutUntil })}
                        </Text>
                    )}
                    {snapshot.mutual && <DesktopProfileMutualLine mutual={snapshot.mutual} />}
                    {snapshot.bio && <DesktopProfileBio bio={snapshot.bio} onViewFull={vm.openFullProfile} />}
                    {snapshot.activity && (
                        <DesktopProfileActivityCard
                            activity={snapshot.activity}
                            onJoin={snapshot.isMe ? undefined : () => vm.openRoom(snapshot.activity!.roomId)}
                        />
                    )}
                    {activitySlot}
                    <DesktopProfileRoles
                        roles={snapshot.roles}
                        assignable={snapshot.assignableRoles}
                        canManageRoles={snapshot.canManageRoles}
                        onAdd={vm.addRole}
                        onRemove={vm.removeRole}
                        onManageRoles={snapshot.canManageRoles ? vm.manageRoles : undefined}
                    />
                    {snapshot.isMe && (
                        <Button
                            size="md"
                            kind="secondary"
                            Icon={EditIcon}
                            className={styles.editButton}
                            onClick={vm.editProfile}
                        >
                            {_t("desktop|profile|edit_profile")}
                        </Button>
                    )}
                    {canMessage && (
                        <form className={styles.composer} onSubmit={submit}>
                            <label className={styles.visuallyHidden} htmlFor={`${nameId}-draft`}>
                                {_t("desktop|profile|message_label", { name: displayName })}
                            </label>
                            <input
                                id={`${nameId}-draft`}
                                className={styles.input}
                                value={draft}
                                placeholder={_t("desktop|profile|message_placeholder", { name: displayName })}
                                autoComplete="off"
                                disabled={busy}
                                onChange={(event) => setDraft(event.target.value)}
                            />
                        </form>
                    )}
                    {error && (
                        <Text as="p" size="sm" role="alert" className={styles.error}>
                            {_t("desktop|profile|message_error")}
                        </Text>
                    )}
                </div>
            </DesktopProfileSurface>
        </section>
    );
}
