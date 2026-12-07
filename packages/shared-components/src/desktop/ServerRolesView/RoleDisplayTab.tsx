/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useId, useRef, useState } from "react";
import { Button, Text, TextInput, ToggleInput } from "@vector-im/compound-web";
import {
    ArrowRightIcon,
    CheckIcon,
    CloseIcon,
    EditIcon,
    ImageIcon,
    ReactionIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { _t } from "../../core/i18n/i18n";
import { EmojiPicker } from "../../core/EmojiPicker";
import { RoleIcon, RoleName, roleColourVariables, type RoleColoursValue } from "../RoleAppearance";
import { type RoleEditorSnapshot, type RoleStyle, type ServerRolesViewModel } from "./ServerRolesView";
import styles from "./ServerRolesView.module.css";

/** The twenty ready-made solid colours: bright ones, then their darker shades. */
export const ROLE_SWATCHES = [
    "#1abc9c",
    "#2ecc71",
    "#3498db",
    "#9b59b6",
    "#e91e63",
    "#f1c40f",
    "#e67e22",
    "#e74c3c",
    "#95a5a6",
    "#607d8b",
    "#11806a",
    "#1f8b4c",
    "#206694",
    "#71368a",
    "#ad1457",
    "#c27c0e",
    "#a84300",
    "#992d22",
    "#979c9f",
    "#546e7a",
];

/** Ready-made gradients. */
export const ROLE_GRADIENTS: RoleColoursValue[] = [
    { primary: "#aa3b3b", secondary: "#ff4848" },
    { primary: "#d4843d", secondary: "#ffde90" },
    { primary: "#369876", secondary: "#71ff9e" },
    { primary: "#4cadd0", secondary: "#b2f9ff" },
    { primary: "#9e6bff", secondary: "#9fc1ff" },
    { primary: "#826bc2", secondary: "#b7a7f1" },
    { primary: "#ff5dd6", secondary: "#ff9cbf" },
    { primary: "#907575", secondary: "#ffcec6" },
    { primary: "#9b8666", secondary: "#ffe1b4" },
    { primary: "#749472", secondary: "#b3e1b9" },
    { primary: "#8799ae", secondary: "#f1f7ff" },
    { primary: "#965f7f", secondary: "#ffaadc" },
];

/** The colour a role without one shows as. */
const DEFAULT_COLOUR = "#99aab5";

/** The role's name, style, colour, icon and the two display switches. */
export function RoleDisplayTab({ vm, editor }: { vm: ServerRolesViewModel; editor: RoleEditorSnapshot }): JSX.Element {
    const disabled = !!editor.lockedReason;
    const nameId = useId();
    const hoistId = useId();
    const mentionId = useId();
    const viewAsId = useId();
    return (
        <div className={styles.displayTab}>
            <label className={styles.field} htmlFor={nameId}>
                <Text as="span" size="sm" weight="semibold">
                    {_t("desktop|roles|name")}
                    <span className={styles.required} aria-hidden="true">
                        {" "}
                        *
                    </span>
                </Text>
                <TextInput
                    id={nameId}
                    value={editor.name}
                    onChange={(event) => vm.setName(event.target.value)}
                    disabled={disabled}
                    maxLength={100}
                    required
                    autoComplete="off"
                />
            </label>

            <hr className={styles.divider} />

            <fieldset className={styles.fieldset} disabled={disabled}>
                <legend>
                    <Text as="span" size="md" weight="semibold">
                        {_t("desktop|roles|style")}
                    </Text>
                </legend>
                <div className={styles.styleCards}>
                    {(["solid", "gradient", "holographic"] as RoleStyle[]).map((style) => (
                        <StyleCard key={style} style={style} editor={editor} onSelect={() => vm.setStyle(style)} />
                    ))}
                </div>
            </fieldset>

            <ColourSection vm={vm} editor={editor} disabled={disabled} />

            <IconSection vm={vm} editor={editor} disabled={disabled} />

            <Preview editor={editor} />

            <hr className={styles.divider} />
            <div className={styles.toggleRow}>
                <label htmlFor={hoistId} className={styles.toggleLabel}>
                    <Text as="span" size="md" weight="semibold">
                        {_t("desktop|roles|hoist")}
                    </Text>
                </label>
                <ToggleInput
                    id={hoistId}
                    checked={editor.hoist}
                    disabled={disabled}
                    onChange={(event) => vm.setHoist(event.target.checked)}
                />
            </div>
            <hr className={styles.divider} />
            <div className={styles.toggleRow}>
                <label htmlFor={mentionId} className={styles.toggleLabel}>
                    <Text as="span" size="md" weight="semibold">
                        {_t("desktop|roles|mentionable")}
                    </Text>
                    <Text as="span" size="sm" className={styles.muted} id={`${mentionId}-note`}>
                        {_t("desktop|roles|mentionable_note")}
                    </Text>
                </label>
                <ToggleInput
                    id={mentionId}
                    checked={editor.mentionable}
                    disabled={disabled}
                    aria-describedby={`${mentionId}-note`}
                    onChange={(event) => vm.setMentionable(event.target.checked)}
                />
            </div>
            {editor.viewable && (
                <>
                    <hr className={styles.divider} />
                    <section className={styles.viewAsSection} aria-labelledby={`${viewAsId}-title`}>
                        <Text as="h3" size="md" weight="semibold" id={`${viewAsId}-title`}>
                            {_t("desktop|roles|view_as_role")}
                        </Text>
                        <Text as="p" size="sm" className={styles.muted}>
                            {_t("desktop|roles|view_as_role_description")}
                        </Text>
                        <Button
                            kind="secondary"
                            size="md"
                            className={styles.viewAsButton}
                            onClick={() => vm.viewAsRole(editor.roleId)}
                        >
                            {_t("desktop|roles|view_as_role")}
                            <ArrowRightIcon width={20} height={20} aria-hidden="true" />
                        </Button>
                    </section>
                </>
            )}
        </div>
    );
}

const STYLE_SAMPLE: Record<RoleStyle, RoleColoursValue> = {
    solid: { primary: "#e74c3c" },
    gradient: { primary: "#9e6bff", secondary: "#9fc1ff" },
    holographic: { primary: "#a9c9ff", secondary: "#ffbbec", tertiary: "#ffc3a0" },
};

function StyleCard({
    style,
    editor,
    onSelect,
}: {
    style: RoleStyle;
    editor: RoleEditorSnapshot;
    onSelect: () => void;
}): JSX.Element {
    const selected = editor.style === style;
    const colours = selected && editor.colours ? editor.colours : STYLE_SAMPLE[style];
    const labels: Record<RoleStyle, string> = {
        solid: _t("desktop|roles|style_solid"),
        gradient: _t("desktop|roles|style_gradient"),
        holographic: _t("desktop|roles|style_holographic"),
    };
    return (
        <button
            type="button"
            className={classNames(styles.styleCard, selected && styles.styleCardSelected)}
            aria-pressed={selected}
            onClick={onSelect}
        >
            <span className={styles.styleSample}>
                <RoleName colours={colours} animate>
                    {editor.name || labels[style]}
                </RoleName>
            </span>
            <Text as="span" size="sm" weight="semibold" className={styles.styleLabel}>
                {labels[style]}
            </Text>
        </button>
    );
}

function ColourSection({
    vm,
    editor,
    disabled,
}: {
    vm: ServerRolesViewModel;
    editor: RoleEditorSnapshot;
    disabled: boolean;
}): JSX.Element | null {
    if (editor.style === "holographic") {
        return (
            <Text as="p" size="sm" className={styles.muted}>
                {_t("desktop|roles|holographic_note")}
            </Text>
        );
    }
    const primary = editor.colours?.primary;
    if (editor.style === "gradient") {
        return (
            <fieldset className={styles.fieldset} disabled={disabled}>
                <legend>
                    <Text as="span" size="md" weight="semibold">
                        {_t("desktop|roles|colour")}
                    </Text>
                </legend>
                <Text as="p" size="sm" className={styles.muted}>
                    {_t("desktop|roles|colour_hint")}
                </Text>
                <div className={styles.gradientRow}>
                    <ColourInput
                        label={_t("desktop|roles|gradient_start")}
                        value={primary ?? DEFAULT_COLOUR}
                        onChange={(c) => vm.setColour(0, c)}
                        disabled={disabled}
                    />
                    <ColourInput
                        label={_t("desktop|roles|gradient_end")}
                        value={editor.colours?.secondary ?? DEFAULT_COLOUR}
                        onChange={(c) => vm.setColour(1, c)}
                        disabled={disabled}
                    />
                </div>
                <div className={styles.gradientPresets} role="group" aria-label={_t("desktop|roles|gradient_presets")}>
                    {ROLE_GRADIENTS.map((preset) => {
                        const selected = preset.primary === primary && preset.secondary === editor.colours?.secondary;
                        return (
                            <button
                                key={preset.primary}
                                type="button"
                                className={classNames(
                                    styles.gradientPreset,
                                    styles.twoColourFill,
                                    selected && styles.swatchSelected,
                                )}
                                style={roleColourVariables(preset)}
                                aria-label={`${preset.primary} → ${preset.secondary}`}
                                aria-pressed={selected}
                                onClick={() => vm.setGradient(preset)}
                            />
                        );
                    })}
                </div>
            </fieldset>
        );
    }
    const isCustom = !!primary && !ROLE_SWATCHES.includes(primary);
    return (
        <fieldset className={styles.fieldset} disabled={disabled}>
            <legend>
                <Text as="span" size="md" weight="semibold">
                    {_t("desktop|roles|colour")}
                </Text>
            </legend>
            <Text as="p" size="sm" className={styles.muted}>
                {_t("desktop|roles|colour_hint")}
            </Text>
            <div className={styles.swatches}>
                <button
                    type="button"
                    className={classNames(styles.bigSwatch, !primary && styles.swatchSelected)}
                    style={{ background: DEFAULT_COLOUR }}
                    aria-label={_t("desktop|roles|colour_default")}
                    aria-pressed={!primary}
                    title={_t("desktop|roles|colour_default")}
                    onClick={() => vm.setColour(0, undefined)}
                >
                    {!primary && <CheckIcon className={styles.swatchCheck} />}
                </button>
                <label
                    className={classNames(styles.bigSwatch, styles.customSwatch, isCustom && styles.swatchSelected)}
                    style={{ background: isCustom ? primary : "var(--cpd-color-bg-subtle-secondary)" }}
                    title={_t("desktop|roles|colour_custom")}
                >
                    <EditIcon className={styles.swatchCheck} aria-hidden="true" />
                    <input
                        type="color"
                        className={styles.hiddenColourInput}
                        aria-label={_t("desktop|roles|colour_custom")}
                        value={primary ?? DEFAULT_COLOUR}
                        onChange={(event) => vm.setColour(0, event.target.value)}
                    />
                </label>
                <div className={styles.swatchGrid}>
                    {ROLE_SWATCHES.map((swatch) => (
                        <button
                            key={swatch}
                            type="button"
                            className={classNames(styles.swatch, primary === swatch && styles.swatchSelected)}
                            style={{ background: swatch }}
                            aria-label={swatch}
                            aria-pressed={primary === swatch}
                            onClick={() => vm.setColour(0, swatch)}
                        >
                            {primary === swatch && <CheckIcon className={styles.swatchCheck} />}
                        </button>
                    ))}
                </div>
            </div>
        </fieldset>
    );
}

function ColourInput({
    label,
    value,
    onChange,
    disabled,
}: {
    label: string;
    value: string;
    onChange: (colour: string) => void;
    disabled: boolean;
}): JSX.Element {
    return (
        <label className={styles.colourInput}>
            <span className={styles.colourInputSwatch} style={{ background: value }}>
                <input
                    type="color"
                    className={styles.hiddenColourInput}
                    value={value}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.value)}
                />
            </span>
            <Text as="span" size="sm">
                {label}
            </Text>
            <Text as="span" size="sm" className={styles.muted}>
                {value}
            </Text>
        </label>
    );
}

function IconSection({
    vm,
    editor,
    disabled,
}: {
    vm: ServerRolesViewModel;
    editor: RoleEditorSnapshot;
    disabled: boolean;
}): JSX.Element {
    const [picking, setPicking] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const picker = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!picking) return;
        const onOutside = (event: MouseEvent): void => {
            if (event.target instanceof Node && !picker.current?.contains(event.target)) setPicking(false);
        };
        document.addEventListener("mousedown", onOutside);
        return () => document.removeEventListener("mousedown", onOutside);
    }, [picking]);
    return (
        <fieldset className={styles.fieldset} disabled={disabled}>
            <legend>
                <Text as="span" size="md" weight="semibold">
                    {_t("desktop|roles|icon")}
                </Text>
            </legend>
            <Text as="p" size="sm" className={styles.muted}>
                {_t("desktop|roles|icon_hint")}
            </Text>
            <div className={styles.iconRow}>
                <span className={styles.iconPreview}>
                    {editor.icon ? (
                        <RoleIcon icon={editor.icon} roleName={editor.name} size={40} />
                    ) : (
                        <ImageIcon aria-hidden="true" />
                    )}
                </span>
                {editor.canUploadIcon && (
                    <>
                        <Button
                            kind="secondary"
                            size="md"
                            Icon={ImageIcon}
                            disabled={disabled}
                            onClick={() => fileInput.current?.click()}
                        >
                            {_t("desktop|roles|icon_upload")}
                        </Button>
                        <input
                            ref={fileInput}
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            className={styles.hiddenFile}
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) vm.uploadIcon(file);
                                event.target.value = "";
                            }}
                        />
                    </>
                )}
                <div className={styles.emojiAnchor} ref={picker}>
                    <Button
                        kind="secondary"
                        size="md"
                        Icon={ReactionIcon}
                        disabled={disabled}
                        onClick={() => setPicking(!picking)}
                        aria-expanded={picking}
                    >
                        {_t("desktop|roles|icon_emoji")}
                    </Button>
                    {picking && (
                        <div className={styles.emojiPopover}>
                            <EmojiPicker
                                onChoose={(unicode) => {
                                    vm.setEmojiIcon(unicode);
                                    return true;
                                }}
                                onFinished={() => setPicking(false)}
                            />
                        </div>
                    )}
                </div>
                {editor.icon && (
                    <Button
                        kind="tertiary"
                        size="md"
                        Icon={CloseIcon}
                        disabled={disabled}
                        onClick={() => vm.setEmojiIcon(undefined)}
                    >
                        {_t("desktop|roles|icon_remove")}
                    </Button>
                )}
            </div>
        </fieldset>
    );
}

/** How the role's members look in chat, on each background a person may use. */
function Preview({ editor }: { editor: RoleEditorSnapshot }): JSX.Element {
    const themes = ["dark", "light"] as const;
    return (
        <div className={styles.preview} aria-label={_t("desktop|roles|preview")} role="group">
            {themes.map((theme) => (
                <div key={theme} className={styles.previewRow} data-theme={theme}>
                    <span className={styles.previewAvatar} aria-hidden="true" />
                    <span className={styles.previewBody}>
                        <span className={styles.previewName}>
                            <RoleName colours={editor.colours} animate>
                                {_t("desktop|roles|preview_name")}
                            </RoleName>
                            {editor.icon && <RoleIcon icon={editor.icon} roleName={editor.name} size={18} />}
                        </span>
                        <Text as="span" size="sm" className={styles.previewText}>
                            {_t("desktop|roles|preview_message")}
                        </Text>
                    </span>
                </div>
            ))}
        </div>
    );
}
