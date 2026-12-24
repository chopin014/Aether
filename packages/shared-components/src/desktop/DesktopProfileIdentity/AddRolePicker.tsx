import React, {
    type JSX,
    type KeyboardEvent,
    type RefObject,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { Text } from "@vector-im/compound-web";

import { useI18n } from "../../core/i18n/i18nContext";
import { RoleDot, RoleIcon, type RoleColoursValue, type RoleIconValue } from "../RoleAppearance";
import styles from "./AddRolePicker.module.css";

/** A role offered in the picker. */
export interface AddRolePickerRole {
    key: string;
    label: string;
    colours?: RoleColoursValue;
    icon?: RoleIconValue;
}

/** Properties for {@link AddRolePicker}. */
interface AddRolePickerProps {
    id: string;
    /** The roles the viewer may give, from the highest. */
    roles: AddRolePickerRole[];
    /** The "+" button the picker opens beside. Focus goes back to it when the picker closes. */
    anchor: RefObject<HTMLElement | null>;
    onPick: (key: string) => void;
    /** Open the server's role settings. Offered at the foot of the picker when given. */
    onManageRoles?: () => void;
    onClose: () => void;
}

/** Space kept between the picker, its button and the window's edges. */
const GAP = 8;

/**
 * Discord's role picker on a profile: a search box over the roles the viewer may give, each with its colour. Picking
 * one gives it and closes the picker; Enter in the search gives the first match.
 *
 * It opens in a layer of its own above the profile card, which hosts treat as part of the card (`data-profile-layer`).
 */
export function AddRolePicker({ id, roles, anchor, onPick, onManageRoles, onClose }: AddRolePickerProps): JSX.Element {
    const { translate: _t } = useI18n();
    const [query, setQuery] = useState("");
    const panel = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLUListElement>(null);
    const search = useRef<HTMLInputElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();
    const placed = !!position;

    // The picker opens on purpose to pick a role, so typing goes straight to the search. It can only take focus once
    // it is placed: until then it is hidden.
    useEffect(() => {
        if (placed) search.current?.focus();
    }, [placed]);

    // Below the button, or above it when the window has no room below; always inside the window.
    useLayoutEffect(() => {
        const place = (): void => {
            const button = anchor.current?.getBoundingClientRect();
            const element = panel.current;
            if (!button || !element) return;
            const { offsetWidth: width, offsetHeight: height } = element;
            const below = button.bottom + GAP;
            const top = below + height <= window.innerHeight - GAP ? below : Math.max(GAP, button.top - GAP - height);
            const left = Math.max(GAP, Math.min(button.left, window.innerWidth - width - GAP));
            setPosition({ left, top });
        };
        place();
        window.addEventListener("resize", place);
        window.addEventListener("scroll", place, true);
        return () => {
            window.removeEventListener("resize", place);
            window.removeEventListener("scroll", place, true);
        };
    }, [anchor, roles.length]);

    // Escape and a click outside close it, as Discord's popouts do.
    useEffect(() => {
        const onKeyDown = (event: globalThis.KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            event.preventDefault();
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

    const term = query.trim().toLowerCase();
    const shown = term ? roles.filter((role) => role.label.toLowerCase().includes(term)) : roles;

    const pick = (key: string): void => {
        onPick(key);
        onClose();
        anchor.current?.focus();
    };

    const options = (): HTMLElement[] => [...(list.current?.querySelectorAll<HTMLElement>("[role='option']") ?? [])];

    const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.key === "Enter" && shown[0]) {
            event.preventDefault();
            pick(shown[0].key);
        } else if (event.key === "ArrowDown") {
            event.preventDefault();
            options()[0]?.focus();
        }
    };

    const onOptionKeyDown = (event: KeyboardEvent<HTMLLIElement>, key: string): void => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            pick(key);
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const all = options();
        const index = all.indexOf(event.currentTarget);
        const next = all[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (next) next.focus();
        else if (event.key === "ArrowUp") search.current?.focus();
    };

    return createPortal(
        <div
            id={id}
            ref={panel}
            role="dialog"
            aria-label={_t("desktop|profile|add_role")}
            className={styles.picker}
            data-profile-layer=""
            style={position ? { left: position.left, top: position.top } : { visibility: "hidden" }}
        >
            <input
                ref={search}
                className={styles.search}
                type="search"
                value={query}
                placeholder={_t("desktop|profile|role_search")}
                aria-label={_t("desktop|profile|role_search")}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onSearchKeyDown}
            />
            {shown.length > 0 ? (
                <ul ref={list} className={styles.options} role="listbox" aria-label={_t("desktop|profile|roles")}>
                    {shown.map((role) => (
                        <li
                            key={role.key}
                            role="option"
                            aria-selected={false}
                            tabIndex={-1}
                            className={styles.option}
                            onClick={() => pick(role.key)}
                            onKeyDown={(event) => onOptionKeyDown(event, role.key)}
                        >
                            {role.icon ? (
                                <RoleIcon icon={role.icon} roleName={role.label} size={16} />
                            ) : (
                                <RoleDot colours={role.colours} className={styles.dot} />
                            )}
                            <Text as="span" size="md" weight="medium" className={styles.optionName}>
                                {role.label}
                            </Text>
                        </li>
                    ))}
                </ul>
            ) : (
                <Text as="p" size="sm" className={styles.empty}>
                    {roles.length ? _t("desktop|profile|role_search_empty") : _t("desktop|profile|no_roles_to_add")}
                </Text>
            )}
            {onManageRoles && (
                <button
                    type="button"
                    className={styles.manage}
                    onClick={() => {
                        onClose();
                        onManageRoles();
                    }}
                >
                    {_t("desktop|profile|manage_roles")}
                </button>
            )}
        </div>,
        document.body,
    );
}
