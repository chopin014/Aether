/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type CSSProperties, type FormEvent, type JSX, useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { Heading } from "@vector-im/compound-web";
import {
    CheckIcon,
    CopyIcon,
    MicOnIcon,
    TakePhotoIcon,
    VolumeOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { type ColorThemeColors } from "../ColorThemeView/ColorThemeView";
import { ArrowIcon, OrbitSpinner, at, useShown } from "./ArrivalParts";
import styles from "./ArrivalView.module.css";
import panelStyles from "./ArrivalPanels.module.css";

/** The steps of making Aether yours, in order. */
export const ARRIVAL_SETUP_STEPS = ["profile", "look", "sound", "people"] as const;
export type ArrivalSetupStep = (typeof ARRIVAL_SETUP_STEPS)[number];

/** A look to choose from, with the colours its small preview is drawn in. */
export interface ArrivalSetupTheme {
    id: string;
    kind: "night" | "day" | "onyx";
    colors: ColorThemeColors;
}

/** A microphone or speaker. */
export interface ArrivalSetupDevice {
    id: string;
    label: string;
}

/** Someone found by their username. */
export interface ArrivalSetupPerson {
    userId: string;
    displayName: string;
    avatarUrl?: string;
}

export interface ArrivalSetupViewSnapshot {
    step: ArrivalSetupStep;
    /** The person's full address, such as @maya:matrix.org. */
    userId: string;
    displayName: string;
    /** A URL the picture can be shown from. */
    avatarUrl?: string;
    /** A new picture is being prepared or uploaded. */
    avatarBusy: boolean;
    /** The profile is being saved. */
    saving: boolean;
    profileError?: "save_failed" | "avatar_failed";
    themes: ArrivalSetupTheme[];
    /** The id of the chosen look. */
    theme: string;
    microphone: {
        /** Whether Aether may use the microphone: unknown until the person has been asked. */
        access: "unknown" | "granted" | "denied";
        /** How loud the microphone is, from 0 to 1. */
        level: number;
        /** Whether what the microphone hears would be sent in a call. */
        hearing: boolean;
        inputs: ArrivalSetupDevice[];
        inputId: string;
        outputs: ArrivalSetupDevice[];
        outputId: string;
    };
    /** The address just went to the clipboard. */
    copied: boolean;
    search: { state: "idle" | "searching" | "found" | "not_found"; person?: ArrivalSetupPerson };
    /** The invite link could not be read. */
    inviteInvalid: boolean;
}

export interface ArrivalSetupViewActions {
    setDisplayName: (name: string) => void;
    chooseAvatar: (file: File) => void;
    /** Save this step and go to the next; after the last, go into the app. */
    next: () => void;
    /** Go on without saving this step. */
    skip: () => void;
    selectTheme: (id: string) => void;
    allowMicrophone: () => void;
    setInput: (id: string) => void;
    setOutput: (id: string) => void;
    playTestSound: () => void;
    copyAddress: () => void;
    findPerson: (query: string) => void;
    /** Start a conversation with the person found, and go into the app. */
    messagePerson: () => void;
    /** Join a server from an invite, and go into the app. */
    joinServer: (invite: string) => void;
}

export type ArrivalSetupViewModel = ViewModel<ArrivalSetupViewSnapshot, ArrivalSetupViewActions>;

/** A round picture, or the first letter of the name on the arrival's light. */
function Avatar({ name, url, size }: { name: string; url?: string; size: number }): JSX.Element {
    const initial = Array.from(name.replace(/^@/, "").trim())[0]?.toLocaleUpperCase() ?? "";
    return (
        <span className={panelStyles.avatar} style={{ "--size": `${size}px` } as CSSProperties}>
            {url ? <img src={url} alt="" draggable={false} /> : <span aria-hidden="true">{initial}</span>}
        </span>
    );
}

/** Four short marks, one per step: done, current, still to come. */
function Steps({ step }: { step: ArrivalSetupStep }): JSX.Element {
    const { translate: _t } = useI18n();
    const current = ARRIVAL_SETUP_STEPS.indexOf(step);
    return (
        <div
            className={classNames(styles.reveal, panelStyles.steps)}
            style={at(0)}
            role="img"
            aria-label={_t("desktop|arrival|setup_progress", {
                current: current + 1,
                total: ARRIVAL_SETUP_STEPS.length,
            })}
        >
            <span className={panelStyles.stepsLabel}>{_t("desktop|arrival|setup_kicker")}</span>
            <span className={panelStyles.stepMarks}>
                {ARRIVAL_SETUP_STEPS.map((s, i) => (
                    <span
                        key={s}
                        className={classNames(panelStyles.stepMark, {
                            [panelStyles.stepMarkDone]: i < current,
                            [panelStyles.stepMarkCurrent]: i === current,
                        })}
                    />
                ))}
            </span>
        </div>
    );
}

/** Continue and skip, at the foot of each step. */
function StepActions({
    vm,
    busy,
    last,
    ms,
}: {
    vm: ArrivalSetupViewModel;
    busy?: boolean;
    last?: boolean;
    ms: number;
}): JSX.Element {
    const { translate: _t } = useI18n();
    return (
        <div className={classNames(styles.reveal, styles.panelActions, panelStyles.stepActions)} style={at(ms)}>
            <button type="button" className={styles.primary} onClick={vm.next} disabled={busy}>
                {busy && <OrbitSpinner />}
                <span>{last ? _t("desktop|arrival|setup_enter") : _t("desktop|arrival|setup_continue")}</span>
                {!busy && <ArrowIcon />}
            </button>
            {!last && (
                <button type="button" className={styles.quiet} onClick={vm.skip} disabled={busy}>
                    {_t("desktop|arrival|setup_skip")}
                </button>
            )}
        </div>
    );
}

function ProfileStep({ vm, snapshot }: { vm: ArrivalSetupViewModel; snapshot: ArrivalSetupViewSnapshot }): JSX.Element {
    const { translate: _t } = useI18n();
    const file = useRef<HTMLInputElement>(null);
    const name = snapshot.displayName || snapshot.userId;
    return (
        <>
            <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                {_t("desktop|arrival|setup_profile_title")}
            </Heading>
            <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                {_t("desktop|arrival|setup_profile_body")}
            </p>
            <div className={classNames(styles.reveal, panelStyles.profileCard)} style={at(230)}>
                <div className={panelStyles.profileBanner} aria-hidden="true" />
                <div className={panelStyles.profileAvatarRow}>
                    <button
                        type="button"
                        className={panelStyles.avatarButton}
                        onClick={() => file.current?.click()}
                        disabled={snapshot.avatarBusy}
                        aria-label={_t("desktop|arrival|setup_profile_photo")}
                    >
                        <Avatar name={name} url={snapshot.avatarUrl} size={84} />
                        <span className={panelStyles.avatarBadge} aria-hidden="true">
                            {snapshot.avatarBusy ? <OrbitSpinner /> : <TakePhotoIcon />}
                        </span>
                    </button>
                    <input
                        ref={file}
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={(e) => {
                            const chosen = e.target.files?.[0];
                            if (chosen) vm.chooseAvatar(chosen);
                            e.target.value = "";
                        }}
                    />
                </div>
                <label className={panelStyles.nameField}>
                    <span className={panelStyles.fieldLabel}>{_t("desktop|arrival|setup_profile_name")}</span>
                    <input
                        className={panelStyles.nameInput}
                        value={snapshot.displayName}
                        onChange={(e) => vm.setDisplayName(e.target.value)}
                        maxLength={64}
                        placeholder={snapshot.userId}
                        spellCheck={false}
                        disabled={snapshot.saving}
                    />
                </label>
                <p className={panelStyles.handle}>{snapshot.userId}</p>
            </div>
            {snapshot.profileError && (
                <p className={classNames(styles.reveal, styles.error)} role="alert">
                    {snapshot.profileError === "avatar_failed"
                        ? _t("desktop|arrival|setup_profile_photo_failed")
                        : _t("desktop|arrival|setup_profile_failed")}
                </p>
            )}
            <StepActions vm={vm} busy={snapshot.saving} ms={330} />
        </>
    );
}

/** A tiny drawing of the app in a theme's colours. */
function ThemePreview({ colors }: { colors: ColorThemeColors }): JSX.Element {
    return (
        <span className={panelStyles.preview} style={{ background: colors.chat }} aria-hidden="true">
            <span className={panelStyles.previewRail} style={{ background: colors.rail }}>
                <i style={{ background: colors.accent }} />
                <i style={{ background: colors.raised }} />
                <i style={{ background: colors.raised }} />
            </span>
            <span className={panelStyles.previewSidebar} style={{ background: colors.sidebar }}>
                <i style={{ background: colors.mutedText }} />
                <i style={{ background: colors.text }} />
                <i style={{ background: colors.mutedText }} />
            </span>
            <span className={panelStyles.previewChat}>
                <i style={{ background: colors.mutedText }} />
                <i style={{ background: colors.text }} />
                <i style={{ background: colors.mutedText }} />
                <b style={{ background: colors.raised }}>
                    <i style={{ background: colors.accent }} />
                </b>
            </span>
        </span>
    );
}

function LookStep({ vm, snapshot }: { vm: ArrivalSetupViewModel; snapshot: ArrivalSetupViewSnapshot }): JSX.Element {
    const { translate: _t } = useI18n();
    const names = {
        night: _t("desktop|arrival|setup_look_night"),
        day: _t("desktop|arrival|setup_look_day"),
        onyx: _t("desktop|arrival|setup_look_onyx"),
    };
    return (
        <>
            <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                {_t("desktop|arrival|setup_look_title")}
            </Heading>
            <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                {_t("desktop|arrival|setup_look_body")}
            </p>
            <div className={panelStyles.themes} role="radiogroup" aria-label={_t("desktop|arrival|setup_look_title")}>
                {snapshot.themes.map((theme, i) => {
                    const selected = theme.id === snapshot.theme;
                    return (
                        <button
                            key={theme.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            className={classNames(styles.reveal, panelStyles.theme, {
                                [panelStyles.themeSelected]: selected,
                            })}
                            style={at(220 + i * 70)}
                            onClick={() => vm.selectTheme(theme.id)}
                        >
                            <ThemePreview colors={theme.colors} />
                            <span className={panelStyles.themeName}>
                                {names[theme.kind]}
                                <span className={panelStyles.themeCheck} aria-hidden="true">
                                    <CheckIcon />
                                </span>
                            </span>
                        </button>
                    );
                })}
            </div>
            <StepActions vm={vm} ms={450} />
        </>
    );
}

/** The microphone, with a ring of light that grows with what it hears. */
function MicrophoneOrb({ level, hearing }: { level: number; hearing: boolean }): JSX.Element {
    return (
        <span
            className={classNames(panelStyles.orb, { [panelStyles.orbHearing]: hearing })}
            style={{ "--level": level.toFixed(3) } as CSSProperties}
            aria-hidden="true"
        >
            <span className={panelStyles.orbGlow} />
            <span className={panelStyles.orbRing} />
            <span className={panelStyles.orbCore}>
                <MicOnIcon />
            </span>
        </span>
    );
}

/** A quiet select for a device, showing its name and a chevron. */
function DeviceSelect({
    label,
    icon,
    devices,
    value,
    onChange,
}: {
    label: string;
    icon: JSX.Element;
    devices: ArrivalSetupDevice[];
    value: string;
    onChange: (id: string) => void;
}): JSX.Element {
    return (
        <label className={panelStyles.device}>
            <span className={panelStyles.deviceIcon}>{icon}</span>
            <span className={panelStyles.deviceText}>
                <span className={panelStyles.fieldLabel}>{label}</span>
                <select value={value} onChange={(e) => onChange(e.target.value)}>
                    {devices.map((d) => (
                        <option key={d.id} value={d.id}>
                            {d.label}
                        </option>
                    ))}
                </select>
            </span>
        </label>
    );
}

function SoundStep({ vm, snapshot }: { vm: ArrivalSetupViewModel; snapshot: ArrivalSetupViewSnapshot }): JSX.Element {
    const { translate: _t } = useI18n();
    const { microphone } = snapshot;
    let check: JSX.Element;
    if (microphone.access === "granted") {
        check = (
            <div className={classNames(styles.reveal, panelStyles.soundCheck)} style={at(230)}>
                <MicrophoneOrb level={microphone.level} hearing={microphone.hearing} />
                <div className={panelStyles.devices}>
                    <DeviceSelect
                        label={_t("desktop|arrival|setup_sound_microphone")}
                        icon={<MicOnIcon />}
                        devices={microphone.inputs}
                        value={microphone.inputId}
                        onChange={vm.setInput}
                    />
                    {microphone.outputs.length > 0 && (
                        <DeviceSelect
                            label={_t("desktop|arrival|setup_sound_speaker")}
                            icon={<VolumeOnIcon />}
                            devices={microphone.outputs}
                            value={microphone.outputId}
                            onChange={vm.setOutput}
                        />
                    )}
                    <button
                        type="button"
                        className={classNames(styles.ghost, panelStyles.testSound)}
                        onClick={vm.playTestSound}
                    >
                        <VolumeOnIcon aria-hidden="true" />
                        {_t("desktop|arrival|setup_sound_test")}
                    </button>
                </div>
            </div>
        );
    } else {
        check = (
            <div className={classNames(styles.reveal, panelStyles.soundCheck)} style={at(230)}>
                <MicrophoneOrb level={0} hearing={false} />
                <div className={panelStyles.devices}>
                    {microphone.access === "denied" ? (
                        <p className={panelStyles.soundNote}>{_t("desktop|arrival|setup_sound_denied")}</p>
                    ) : (
                        <button type="button" className={styles.ghost} onClick={vm.allowMicrophone}>
                            {_t("desktop|arrival|setup_sound_allow")}
                        </button>
                    )}
                </div>
            </div>
        );
    }
    return (
        <>
            <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                {_t("desktop|arrival|setup_sound_title")}
            </Heading>
            <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                {_t("desktop|arrival|setup_sound_body")}
            </p>
            {check}
            <StepActions vm={vm} ms={330} />
        </>
    );
}

/** A field with a button at its end, submitted with Enter. */
function InlineForm({
    label,
    placeholder,
    action,
    busy,
    onSubmit,
}: {
    label: string;
    placeholder: string;
    action: string;
    busy?: boolean;
    onSubmit: (value: string) => void;
}): JSX.Element {
    const [value, setValue] = useState("");
    const submit = (e: FormEvent): void => {
        e.preventDefault();
        if (value.trim() && !busy) onSubmit(value.trim());
    };
    return (
        <form className={panelStyles.inlineForm} onSubmit={submit}>
            <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={placeholder}
                aria-label={label}
                spellCheck={false}
                autoComplete="off"
            />
            <button type="submit" disabled={!value.trim() || busy}>
                {busy ? <OrbitSpinner /> : action}
            </button>
        </form>
    );
}

function PeopleStep({ vm, snapshot }: { vm: ArrivalSetupViewModel; snapshot: ArrivalSetupViewSnapshot }): JSX.Element {
    const { translate: _t } = useI18n();
    const { search } = snapshot;
    return (
        <>
            <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                {_t("desktop|arrival|setup_people_title")}
            </Heading>
            <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                {_t("desktop|arrival|setup_people_body")}
            </p>
            <div className={classNames(styles.reveal, panelStyles.address)} style={at(220)}>
                <span className={panelStyles.addressText}>
                    <span className={panelStyles.fieldLabel}>{_t("desktop|arrival|setup_people_address")}</span>
                    <span className={panelStyles.addressValue}>{snapshot.userId}</span>
                </span>
                <button type="button" className={panelStyles.copy} onClick={vm.copyAddress} aria-live="polite">
                    {snapshot.copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                    {snapshot.copied
                        ? _t("desktop|arrival|setup_people_copied")
                        : _t("desktop|arrival|setup_people_copy")}
                </button>
            </div>
            <div className={classNames(styles.reveal, panelStyles.find)} style={at(290)}>
                <span className={panelStyles.fieldLabel}>{_t("desktop|arrival|setup_people_find")}</span>
                <InlineForm
                    label={_t("desktop|arrival|setup_people_find")}
                    placeholder={_t("desktop|arrival|setup_people_find_placeholder")}
                    action={_t("desktop|arrival|setup_people_find_action")}
                    busy={search.state === "searching"}
                    onSubmit={vm.findPerson}
                />
                {search.state === "found" && search.person && (
                    <div className={panelStyles.person}>
                        <Avatar name={search.person.displayName} url={search.person.avatarUrl} size={40} />
                        <span className={panelStyles.personText}>
                            <span className={panelStyles.personName}>{search.person.displayName}</span>
                            <span className={panelStyles.personId}>{search.person.userId}</span>
                        </span>
                        <button type="button" className={panelStyles.sayHi} onClick={vm.messagePerson}>
                            {_t("desktop|arrival|setup_people_message")}
                        </button>
                    </div>
                )}
                {search.state === "not_found" && (
                    <p className={panelStyles.fieldNote} role="status">
                        {_t("desktop|arrival|setup_people_not_found")}
                    </p>
                )}
            </div>
            <div className={classNames(styles.reveal, panelStyles.find)} style={at(360)}>
                <span className={panelStyles.fieldLabel}>{_t("desktop|arrival|setup_people_join")}</span>
                <InlineForm
                    label={_t("desktop|arrival|setup_people_join")}
                    placeholder={_t("desktop|arrival|setup_people_join_placeholder")}
                    action={_t("desktop|arrival|setup_people_join_action")}
                    onSubmit={vm.joinServer}
                />
                {snapshot.inviteInvalid && (
                    <p className={panelStyles.fieldNote} role="alert">
                        {_t("desktop|arrival|setup_people_join_invalid")}
                    </p>
                )}
            </div>
            <StepActions vm={vm} last ms={440} />
        </>
    );
}

/**
 * "Make it yours", for someone who has just made their account: their profile, a look, a sound check and a way to
 * find their people, one step at a time over the sky.
 */
export function ArrivalSetupPanel({
    vm,
    onStep,
}: Readonly<{
    vm: ArrivalSetupViewModel;
    /** Called as each step begins, so the sky can move with it. */
    onStep?: (step: ArrivalSetupStep) => void;
}>): JSX.Element {
    const snapshot = useViewModel(vm);
    const { shown: step, exiting } = useShown(snapshot.step);
    useEffect(() => {
        onStep?.(snapshot.step);
        // Only when the step changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [snapshot.step]);

    let content: JSX.Element;
    if (step === "profile") content = <ProfileStep vm={vm} snapshot={snapshot} />;
    else if (step === "look") content = <LookStep vm={vm} snapshot={snapshot} />;
    else if (step === "sound") content = <SoundStep vm={vm} snapshot={snapshot} />;
    else content = <PeopleStep vm={vm} snapshot={snapshot} />;

    return (
        <div key={step} className={classNames(styles.panel, panelStyles.setupPanel, { [styles.exiting]: exiting })}>
            <Steps step={step} />
            {content}
        </div>
    );
}
