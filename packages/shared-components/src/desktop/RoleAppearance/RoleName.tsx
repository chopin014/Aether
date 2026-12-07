/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type CSSProperties, type JSX, type ReactNode } from "react";
import classNames from "classnames";

import styles from "./RoleAppearance.module.css";

/** A role's colours as `#rrggbb`: one for a solid role, two for a gradient, three for the holographic blend. */
export interface RoleColoursValue {
    primary: string;
    secondary?: string;
    tertiary?: string;
}

/** How role colours are shown on names, a per-person accessibility choice as in Discord. */
export type RoleColourDisplay = "name" | "dot" | "none";

interface RoleNameProps {
    /** The colours of the person's highest coloured role. Without them the name keeps its own colour. */
    colours?: RoleColoursValue;
    /**
     * Whether the gradient moves, as it does while its row is hovered. A still gradient shows otherwise, and always
     * when the person prefers less motion.
     */
    animate?: boolean;
    /** The role's name, read as the tooltip of the dot when colours are shown as a dot. */
    roleName?: string;
    display?: RoleColourDisplay;
    className?: string;
    children: ReactNode;
}

/** The CSS variables a role's colours are drawn from. */
export function roleColourVariables(colours: RoleColoursValue): CSSProperties {
    return {
        "--role-colour-1": colours.primary,
        "--role-colour-2": colours.secondary ?? colours.primary,
        "--role-colour-3": colours.tertiary ?? colours.secondary ?? colours.primary,
    } as CSSProperties;
}

/** Whether role colours blend more than one colour. */
export function isRoleGradient(colours?: RoleColoursValue): boolean {
    return !!colours?.secondary;
}

/**
 * A name in its role's colours. A gradient is painted through the letters and loops back to its first colour so it
 * repeats seamlessly; while `animate` is on it scrolls, with a soft glow behind it. In "dot" display the name keeps
 * its colour and a dot of the role's colours sits before it.
 */
export function RoleName({
    colours,
    animate,
    roleName,
    display = "name",
    className,
    children,
}: RoleNameProps): JSX.Element {
    if (!colours || display === "none") return <span className={className}>{children}</span>;
    if (display === "dot") {
        return (
            <span className={classNames(styles.dotName, className)}>
                <RoleDot colours={colours} label={roleName} />
                {children}
            </span>
        );
    }
    if (!isRoleGradient(colours)) {
        return (
            <span className={classNames(styles.solidName, className)} style={{ color: colours.primary }}>
                {children}
            </span>
        );
    }
    const blend = colours.tertiary ? styles.threeColours : styles.twoColours;
    return (
        <span className={classNames(styles.gradientName, className)} style={roleColourVariables(colours)}>
            <span className={classNames(styles.gradientText, blend)} data-animate={animate ? "true" : undefined}>
                {children}
            </span>
            <span
                aria-hidden="true"
                className={classNames(styles.gradientText, styles.glow, blend)}
                data-animate={animate ? "true" : undefined}
            >
                {children}
            </span>
        </span>
    );
}

interface RoleDotProps {
    /** No colours draws the default grey dot of a role without a colour. */
    colours?: RoleColoursValue;
    /** Read out and shown as a tooltip. */
    label?: string;
    className?: string;
}

/** A round swatch of a role's colours, as in role lists and chips. */
export function RoleDot({ colours, label, className }: RoleDotProps): JSX.Element {
    const gradient = isRoleGradient(colours);
    return (
        <span
            className={classNames(styles.dot, className, {
                [styles.twoColours]: gradient && !colours?.tertiary,
                [styles.threeColours]: !!colours?.tertiary,
            })}
            style={colours ? (gradient ? roleColourVariables(colours) : { background: colours.primary }) : undefined}
            role={label ? "img" : undefined}
            aria-label={label}
            aria-hidden={label ? undefined : true}
            title={label}
        />
    );
}

/** A role's icon: an emoji, or an image already resolved to a URL. */
export type RoleIconValue = { emoji: string } | { url: string };

interface RoleIconProps {
    icon: RoleIconValue;
    /** The role's name, read out in place of the icon. */
    roleName: string;
    /** Edge length in pixels: 20 beside names in chat, 16 in lists, 12 in chips, as in Discord. */
    size?: number;
    className?: string;
}

/** A role's icon, drawn beside the names of its members. */
export function RoleIcon({ icon, roleName, size = 20, className }: RoleIconProps): JSX.Element {
    const style = { "--role-icon-size": `${size}px` } as CSSProperties;
    if ("emoji" in icon) {
        return (
            <span
                className={classNames(styles.icon, styles.emojiIcon, className)}
                style={style}
                role="img"
                aria-label={roleName}
                title={roleName}
            >
                {icon.emoji}
            </span>
        );
    }
    return (
        <img
            className={classNames(styles.icon, className)}
            style={style}
            src={icon.url}
            alt={roleName}
            title={roleName}
        />
    );
}
