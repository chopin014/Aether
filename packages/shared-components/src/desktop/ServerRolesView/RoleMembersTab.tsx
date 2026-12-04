/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { Avatar, Button, Form, IconButton, Search, Text } from "@vector-im/compound-web";
import { CloseIcon, UserAddIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../core/i18n/i18n";
import { type RoleEditorSnapshot, type RoleMemberItem, type ServerRolesViewModel } from "./ServerRolesView";
import styles from "./ServerRolesView.module.css";

/** Who holds the role, and the search to give it to more people. */
export function RoleMembersTab({ vm, editor }: { vm: ServerRolesViewModel; editor: RoleEditorSnapshot }): JSX.Element {
    const query = editor.memberQuery.trim().toLowerCase();
    const holders = editor.members.filter(
        (m) => !query || m.name.toLowerCase().includes(query) || m.userId.toLowerCase().includes(query),
    );
    const showCandidates = editor.canManageMembers && !!query && editor.candidates.length > 0;
    return (
        <div className={styles.membersTab}>
            <Form.Root onSubmit={(event) => event.preventDefault()}>
                <Search
                    name="roleMemberSearch"
                    placeholder={
                        editor.canManageMembers
                            ? _t("desktop|roles|search_or_add_members")
                            : _t("desktop|roles|search_members")
                    }
                    aria-label={_t("desktop|roles|search_members")}
                    value={editor.memberQuery}
                    onChange={(event) => vm.setMemberQuery(event.target.value)}
                />
            </Form.Root>

            {showCandidates && (
                <section aria-label={_t("desktop|roles|add_members")}>
                    <Text as="h3" size="sm" weight="semibold" className={styles.sectionHeading}>
                        {_t("desktop|roles|add_members")}
                    </Text>
                    <ul className={styles.memberList}>
                        {editor.candidates.map((member) => (
                            <li key={member.userId} className={styles.memberRow}>
                                <MemberIdentity member={member} />
                                <Button
                                    kind="secondary"
                                    size="md"
                                    Icon={UserAddIcon}
                                    onClick={() => vm.addMember(member.userId)}
                                >
                                    {_t("desktop|roles|add")}
                                </Button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            <section aria-label={_t("desktop|roles|tab_members", { count: editor.members.length })}>
                {holders.length === 0 ? (
                    // While people to add are listed, an empty filtered list needs no "No results" under them.
                    !showCandidates && (
                        <Text as="p" size="sm" className={styles.empty}>
                            {editor.members.length === 0
                                ? _t("desktop|roles|no_members")
                                : _t("desktop|roles|no_results")}
                        </Text>
                    )
                ) : (
                    <ul className={styles.memberList}>
                        {holders.map((member) => (
                            <li key={member.userId} className={styles.memberRow}>
                                <MemberIdentity member={member} />
                                {member.removable && (
                                    <IconButton
                                        size="28px"
                                        tooltip={_t("desktop|roles|remove_member", { name: member.name })}
                                        onClick={() => vm.removeMember(member.userId)}
                                    >
                                        <CloseIcon />
                                    </IconButton>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}

function MemberIdentity({ member }: { member: RoleMemberItem }): JSX.Element {
    return (
        <span className={styles.memberIdentity}>
            <Avatar id={member.userId} name={member.name} src={member.avatarUrl} size="32px" />
            <span className={styles.memberNames}>
                <Text as="span" size="sm" weight="semibold">
                    {member.name}
                </Text>
                <Text as="span" size="xs" className={styles.muted}>
                    {member.userId}
                </Text>
            </span>
        </span>
    );
}
