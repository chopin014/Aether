/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import AutocompleteProvider from "./AutocompleteProvider";
import QueryMatcher from "./QueryMatcher";
import { PillCompletion } from "./Components";
import { type ICompletion, type ISelectionRange } from "./Autocompleter";
import { _t } from "../languageHandler";
import { MatrixClientPeg } from "../MatrixClientPeg";
import SettingsStore from "../settings/SettingsStore";
import { type TimelineRenderingType } from "../contexts/RoomContext";
import { type MentionableRole, mentionableRoles, roleMentionText } from "../roles/roleMentions";

const ROLE_REGEX = /\B@\S*/g;

/**
 * Suggests the roles of the room's server after "@", as Discord does: the ones the user may notify, which are the
 * mentionable roles, and every role for people who may mention everyone.
 */
export default class RoleProvider extends AutocompleteProvider {
    public constructor(
        public room: Room,
        renderingType?: TimelineRenderingType,
    ) {
        super({ commandRegex: ROLE_REGEX, renderingType });
    }

    public async getCompletions(
        query: string,
        selection: ISelectionRange,
        force = false,
        limit = -1,
    ): Promise<ICompletion[]> {
        // Roles belong to the desktop shell's servers. The rich text editor would insert a role as plain text, which
        // notifies nobody, so it isn't offered roles.
        if (!SettingsStore.getValue("feature_desktop_shell") || SettingsStore.getValue("feature_wysiwyg_composer")) {
            return [];
        }
        const { command, range } = this.getCurrentCommand(query, selection, force);
        const typed = command?.[0];
        if (!typed?.startsWith("@") || !range) return [];

        const client = MatrixClientPeg.safeGet();
        const roles = mentionableRoles(client, this.room, client.getSafeUserId());
        if (roles.length === 0) return [];
        const name = typed.slice(1);
        // A lone "@" lists every role, highest first, below the people.
        const matches = name
            ? new QueryMatcher<MentionableRole>(roles, {
                  keys: [],
                  funcs: [({ role }) => role.name],
                  shouldMatchWordsOnly: false,
              }).match(name, limit)
            : roles.slice(0, limit > 0 ? limit : undefined);

        return matches.map(({ role, notifies }) => {
            const text = roleMentionText(role.name);
            return {
                completion: text,
                completionId: role.id,
                type: "role",
                suffix: " ",
                range,
                component: (
                    <PillCompletion
                        className="mx_Autocomplete_rolePill"
                        style={
                            role.colours ? ({ "--mx-role-colour": role.colours.primary } as React.CSSProperties) : {}
                        }
                        title={text}
                        description={_t("composer|autocomplete|role_notifies", { count: notifies })}
                    >
                        <span className="mx_Autocomplete_roleIcon" aria-hidden="true" />
                    </PillCompletion>
                ),
            };
        });
    }

    public getName(): string {
        return _t("composer|autocomplete|role_description");
    }

    public renderCompletions(completions: React.ReactNode[]): React.ReactNode {
        return (
            <div
                className="mx_Autocomplete_Completion_container_pill mx_Autocomplete_Completion_container_truncate"
                role="listbox"
                aria-label={_t("composer|autocomplete|role_a11y")}
            >
                {completions}
            </div>
        );
    }
}
