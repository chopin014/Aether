import React, { type JSX, useState } from "react";
import { Button, CheckboxMenuItem, IconButton, Menu, Text } from "@vector-im/compound-web";
import { ChevronDownIcon, CloseIcon, VisibilityOnIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../core/i18n/i18n";
import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { type RoleColoursValue, RoleDot, RoleName } from "../RoleAppearance";
import styles from "./ViewAsRoleBarView.module.css";

/** A role of the server, which the user may add to or take out of the roles they view it as. */
export interface ViewAsRoleBarRole {
    id: string;
    name: string;
    colours?: RoleColoursValue;
    /** Whether the user is viewing the server as holding it. */
    selected: boolean;
}

/** What the bar shows while the user views a server as some roles. */
export interface ViewAsRoleBarViewSnapshot {
    serverName: string;
    /** The server's roles from the highest, apart from @everyone, which everyone holds. */
    roles: ViewAsRoleBarRole[];
}

/** What the bar's controls do. */
export interface ViewAsRoleBarViewActions {
    /** Add a role to the ones the server is viewed as, or take it out. */
    toggleRole: (roleId: string) => void;
    /** Stop viewing the server as the roles and go back to the Roles settings. */
    backToRoles: () => void;
    /** Stop viewing the server as the roles. */
    exit: () => void;
}

/** The view model behind the bar. */
export type ViewAsRoleBarViewModel = ViewModel<ViewAsRoleBarViewSnapshot, ViewAsRoleBarViewActions>;

/**
 * The bar shown while the user views a server as some roles, as Discord's "View server as role" does: which roles,
 * a menu to change them, a way back to the Roles settings, and a way out.
 */
export function ViewAsRoleBarView({ vm }: { vm: ViewAsRoleBarViewModel }): JSX.Element {
    const { serverName, roles } = useViewModel(vm);
    const [menuOpen, setMenuOpen] = useState(false);
    const selected = roles.filter((role) => role.selected);

    return (
        <div className={styles.bar} role="region" aria-label={_t("desktop|view_as_role|label")}>
            <VisibilityOnIcon className={styles.icon} aria-hidden="true" />
            <Text as="span" size="sm" weight="medium" className={styles.text}>
                {_t("desktop|view_as_role|viewing", { server: serverName })}
            </Text>
            <ul className={styles.roles} aria-label={_t("desktop|view_as_role|roles")}>
                {selected.length === 0 ? (
                    <li className={styles.role}>
                        <Text as="span" size="sm" weight="semibold">
                            {_t("desktop|view_as_role|everyone")}
                        </Text>
                    </li>
                ) : (
                    selected.map((role) => (
                        <li key={role.id} className={styles.role}>
                            <RoleDot colours={role.colours} />
                            <Text as="span" size="sm" weight="semibold">
                                <RoleName colours={role.colours}>{role.name}</RoleName>
                            </Text>
                        </li>
                    ))
                )}
            </ul>
            {roles.length > 0 && (
                <Menu
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    title={_t("desktop|view_as_role|roles")}
                    side="bottom"
                    align="start"
                    trigger={
                        <button type="button" className={styles.change}>
                            <Text as="span" size="sm" weight="semibold">
                                {_t("desktop|view_as_role|change")}
                            </Text>
                            <ChevronDownIcon aria-hidden="true" />
                        </button>
                    }
                >
                    {roles.map((role) => (
                        <CheckboxMenuItem
                            key={role.id}
                            label={role.name}
                            checked={role.selected}
                            onSelect={(event) => {
                                // Keep the menu open, so several roles can be picked in a row.
                                event.preventDefault();
                                vm.toggleRole(role.id);
                            }}
                        />
                    ))}
                </Menu>
            )}
            <span className={styles.spacer} />
            <Button kind="secondary" size="md" className={styles.back} onClick={vm.backToRoles}>
                {_t("desktop|view_as_role|back")}
            </Button>
            <IconButton size="28px" tooltip={_t("desktop|view_as_role|exit")} onClick={vm.exit}>
                <CloseIcon />
            </IconButton>
        </div>
    );
}
