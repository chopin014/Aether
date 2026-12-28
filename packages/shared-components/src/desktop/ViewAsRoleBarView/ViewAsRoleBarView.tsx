import React, { type JSX, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Text } from "@vector-im/compound-web";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { _t } from "../../core/i18n/i18n";
import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { type RoleColoursValue, RoleDot } from "../RoleAppearance";
import styles from "./ViewAsRoleBarView.module.css";

/** A role the user may add to or take out of the roles they view the server as. */
export interface ViewAsRoleBarRole {
    id: string;
    name: string;
    colours?: RoleColoursValue;
    /** Whether the user is viewing the server as holding it. */
    selected: boolean;
}

/** What the bar shows while the user views a server as some roles. */
export interface ViewAsRoleBarViewSnapshot {
    /** How many roles besides @everyone the server is viewed as. */
    viewingCount: number;
    /**
     * The roles the user may pick from the highest: the ones below their highest role and their highest, or every
     * role for owners. @everyone isn't listed: everyone holds it.
     */
    roles: ViewAsRoleBarRole[];
    /** Whether the user may still change the roles: they need Manage Server and Manage Roles. */
    canChangeRoles: boolean;
}

/** What the bar's controls do. */
export interface ViewAsRoleBarViewActions {
    /** Add a role to the ones the server is viewed as, or take it out. */
    toggleRole: (roleId: string) => void;
    /** Stop viewing the server as the roles and go back to the Roles settings. */
    backToRoles: () => void;
    /** Stop viewing the server as the roles. */
    disable: () => void;
}

/** The view model behind the bar. */
export type ViewAsRoleBarViewModel = ViewModel<ViewAsRoleBarViewSnapshot, ViewAsRoleBarViewActions>;

/**
 * The notice across the top of the app while the user views a server as some roles, after Discord's "View Server As
 * Role": a way back to the Roles settings, how many roles, a picker to change them, and a way out.
 */
export function ViewAsRoleBarView({ vm }: { vm: ViewAsRoleBarViewModel }): JSX.Element {
    const { viewingCount } = useViewModel(vm);
    const [pickerOpen, setPickerOpen] = useState(false);
    const selectButton = useRef<HTMLButtonElement>(null);
    const pickerId = useId();

    return (
        <div className={styles.notice} role="region" aria-label={_t("desktop|view_as_role|label")}>
            <button type="button" className={classNames(styles.button, styles.leading)} onClick={vm.backToRoles}>
                <ArrowLeftIcon width={16} height={16} aria-hidden="true" className={styles.backArrow} />
                {_t("desktop|view_as_role|back")}
            </button>
            <div className={styles.contents}>
                <span className={styles.text}>
                    {viewingCount === 0
                        ? _t("desktop|view_as_role|viewing_everyone")
                        : _t("desktop|view_as_role|viewing", { count: viewingCount })}
                </span>
                <button
                    ref={selectButton}
                    type="button"
                    className={styles.button}
                    aria-haspopup="dialog"
                    aria-expanded={pickerOpen}
                    aria-controls={pickerOpen ? pickerId : undefined}
                    onClick={() => setPickerOpen((open) => !open)}
                >
                    {_t("desktop|view_as_role|select")}
                    <ChevronDownIcon width={16} height={16} aria-hidden="true" className={styles.caret} />
                </button>
            </div>
            <button type="button" className={classNames(styles.button, styles.trailing)} onClick={vm.disable}>
                {_t("desktop|view_as_role|disable")}
            </button>
            {pickerOpen && (
                <RolePicker id={pickerId} vm={vm} anchor={selectButton} onClose={() => setPickerOpen(false)} />
            )}
        </div>
    );
}

interface RolePickerProps {
    id: string;
    vm: ViewAsRoleBarViewModel;
    /** The "Select Roles" button the picker opens below. */
    anchor: RefObject<HTMLButtonElement | null>;
    onClose: () => void;
}

/**
 * Discord's "Select Roles" popout: a search box over the roles the user may pick, each ticked when the server is
 * viewed as holding it. @everyone is always ticked and can't be changed.
 */
function RolePicker({ id, vm, anchor, onClose }: RolePickerProps): JSX.Element {
    const { roles, canChangeRoles } = useViewModel(vm);
    const [query, setQuery] = useState("");
    const panel = useRef<HTMLDivElement>(null);
    const searchBox = useRef<HTMLInputElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();
    const placed = !!position;

    // The popout opens on purpose to pick roles, so typing goes straight to the search. It can only take focus once
    // it is placed: until then it is hidden.
    useEffect(() => {
        if (placed) searchBox.current?.focus();
    }, [placed]);

    // Below the button, kept inside the window.
    useLayoutEffect(() => {
        const place = (): void => {
            const button = anchor.current?.getBoundingClientRect();
            const width = panel.current?.offsetWidth ?? 0;
            if (!button) return;
            const gutter = 8;
            const left = button.left + button.width / 2 - width / 2;
            setPosition({
                left: Math.max(gutter, Math.min(left, window.innerWidth - width - gutter)),
                top: button.bottom + gutter,
            });
        };
        place();
        window.addEventListener("resize", place);
        return () => window.removeEventListener("resize", place);
    }, [anchor]);

    // Escape and a click outside close it, as Discord's popouts.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            onClose();
            anchor.current?.focus();
        };
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target as Node;
            if (panel.current?.contains(target) || anchor.current?.contains(target)) return;
            onClose();
        };
        document.addEventListener("keydown", onKeyDown, true);
        document.addEventListener("pointerdown", onPointerDown, true);
        return () => {
            document.removeEventListener("keydown", onKeyDown, true);
            document.removeEventListener("pointerdown", onPointerDown, true);
        };
    }, [anchor, onClose]);

    const search = query.trim().toLowerCase();
    const shown = search ? roles.filter((role) => role.name.toLowerCase().includes(search)) : roles;
    const everyone = _t("desktop|view_as_role|everyone");
    const showEveryone = !search || everyone.toLowerCase().includes(search);

    return createPortal(
        <div
            id={id}
            ref={panel}
            role="dialog"
            aria-label={_t("desktop|view_as_role|select")}
            className={styles.picker}
            style={position ? { left: position.left, top: position.top } : { visibility: "hidden" }}
        >
            {canChangeRoles ? (
                <>
                    <input
                        ref={searchBox}
                        className={styles.search}
                        type="search"
                        value={query}
                        placeholder={_t("desktop|view_as_role|search")}
                        aria-label={_t("desktop|view_as_role|search")}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                    <ul className={styles.options} role="listbox" aria-multiselectable="true">
                        {shown.map((role) => (
                            <RoleOption
                                key={role.id}
                                name={role.name}
                                colours={role.colours}
                                selected={role.selected}
                                onToggle={() => vm.toggleRole(role.id)}
                            />
                        ))}
                        {showEveryone && <RoleOption name={everyone} selected disabled />}
                    </ul>
                </>
            ) : (
                <Text as="p" size="md" weight="medium" className={styles.noAccess}>
                    {_t("desktop|view_as_role|no_permission")}
                </Text>
            )}
        </div>,
        document.body,
    );
}

interface RoleOptionProps {
    name: string;
    colours?: RoleColoursValue;
    selected: boolean;
    disabled?: boolean;
    onToggle?: () => void;
}

/** One role in the picker: its colour dot, its name and a tick when it's picked. */
function RoleOption({ name, colours, selected, disabled, onToggle }: RoleOptionProps): JSX.Element {
    return (
        <li
            role="option"
            aria-selected={selected}
            aria-disabled={disabled || undefined}
            tabIndex={disabled ? -1 : 0}
            className={classNames(styles.option, { [styles.optionDisabled]: disabled })}
            onClick={disabled ? undefined : onToggle}
            onKeyDown={(event) => {
                if (disabled || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                onToggle?.();
            }}
        >
            <RoleDot colours={colours} />
            <Text as="span" size="md" weight="medium" className={styles.optionName}>
                {name}
            </Text>
            <span className={classNames(styles.check, { [styles.checked]: selected })} aria-hidden="true">
                {selected && <CheckIcon width={14} height={14} />}
            </span>
        </li>
    );
}
