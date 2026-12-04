/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, type FormEvent, useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { Heading } from "@vector-im/compound-web";
import {
    ChevronRightIcon,
    ComputerIcon,
    DevicesIcon,
    KeyIcon,
    MobileIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { type SasEmoji, tEmoji } from "../../crypto/SasEmoji/SasEmojiTranslate";
import { ArrowIcon, OrbitSpinner, at, useShown } from "./ArrivalParts";
import styles from "./ArrivalView.module.css";
import panelStyles from "./ArrivalPanels.module.css";

/**
 * Where the person is in unlocking their messages on this device.
 * - `loading`: finding out which ways of confirming are available.
 * - `choose`: pick another device or the recovery key.
 * - `key`: typing the recovery key.
 * - `device`: waiting for the other device to accept.
 * - `compare`: comparing emoji with the other device.
 * - `confirm_skip`: making sure the person wants to leave their messages locked for now.
 * - `unlocking`: confirmed; Aether is fetching the keys.
 * - `unlocked`: done.
 */
export type ArrivalUnlockStep =
    | "loading"
    | "choose"
    | "key"
    | "device"
    | "compare"
    | "confirm_skip"
    | "unlocking"
    | "unlocked";

export interface ArrivalUnlockViewSnapshot {
    step: ArrivalUnlockStep;
    /** Another of the person's devices is signed in and can confirm this one. */
    canUseDevice: boolean;
    /** The account has a recovery key (or passphrase) set up. */
    canUseKey: boolean;
    /** The person may leave their messages locked and carry on. */
    canSkip: boolean;
    /** Checking the recovery key that was typed. */
    checkingKey: boolean;
    /** Why the last recovery key did not work. */
    keyError?: "wrong" | "failed";
    /** Why confirming with the other device stopped. */
    deviceProblem?: "cancelled" | "mismatch";
    /** The seven emoji to compare, once the devices have agreed on them. */
    emoji: string[];
}

export interface ArrivalUnlockViewActions {
    useDevice: () => void;
    useKey: () => void;
    submitKey: (key: string) => void;
    /** The emoji on both devices are the same. */
    confirmEmoji: () => void;
    /** The emoji differ: stop, someone may be listening in. */
    rejectEmoji: () => void;
    /** Back to the choice. */
    back: () => void;
    /** Neither way works: start again with new keys. */
    cantConfirm: () => void;
    skip: () => void;
    confirmSkip: () => void;
    /** "Unlocked" has been seen: carry on into the app. */
    finish: () => void;
}

export type ArrivalUnlockViewModel = ViewModel<ArrivalUnlockViewSnapshot, ArrivalUnlockViewActions>;

/** How long "Unlocked" stays before the arrival carries on, in ms. */
const UNLOCKED_HOLD_MS = 1500;

/** A way to confirm it's you: a large button with an icon, a title and a line of explanation. */
function Choice({
    icon,
    title,
    detail,
    disabled,
    onClick,
    ms,
}: {
    icon: JSX.Element;
    title: string;
    detail: string;
    disabled: boolean;
    onClick: () => void;
    ms: number;
}): JSX.Element {
    return (
        <button
            type="button"
            className={classNames(styles.reveal, panelStyles.choice)}
            style={at(ms)}
            onClick={onClick}
            disabled={disabled}
        >
            <span className={panelStyles.choiceIcon}>{icon}</span>
            <span className={panelStyles.choiceText}>
                <span className={panelStyles.choiceTitle}>{title}</span>
                <span className={panelStyles.choiceDetail}>{detail}</span>
            </span>
            {!disabled && <ChevronRightIcon className={panelStyles.choiceChevron} aria-hidden="true" />}
        </button>
    );
}

/** A tick drawn inside a ring, both tracing themselves in. */
function UnlockedMark(): JSX.Element {
    return (
        <svg className={panelStyles.unlockedMark} width="72" height="72" viewBox="0 0 72 72" aria-hidden="true">
            <circle className={panelStyles.unlockedRing} cx="36" cy="36" r="33" />
            <path className={panelStyles.unlockedTick} d="M23 37.5l9 9 17-19" />
        </svg>
    );
}

/** The recovery key's field, which keeps the focus while the person types or pastes. */
function KeyForm({
    checking,
    error,
    onSubmit,
}: {
    checking: boolean;
    error?: "wrong" | "failed";
    onSubmit: (key: string) => void;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const [key, setKey] = useState("");
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        // After the words have risen, so the caret does not blink in mid-air.
        const timer = window.setTimeout(() => input.current?.focus(), 450);
        return () => window.clearTimeout(timer);
    }, []);
    useEffect(() => {
        if (error) input.current?.select();
    }, [error]);
    const submit = (e: FormEvent): void => {
        e.preventDefault();
        if (key.trim() && !checking) onSubmit(key.trim());
    };
    return (
        <form className={classNames(styles.reveal, panelStyles.keyForm)} style={at(210)} onSubmit={submit}>
            <input
                ref={input}
                className={classNames(panelStyles.keyInput, { [panelStyles.keyInputError]: !!error })}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                aria-label={_t("desktop|arrival|unlock_key_label")}
                aria-invalid={!!error}
                aria-describedby={error ? "arrival-key-error" : undefined}
                placeholder="EsTc ••••  ••••  ••••  ••••"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={checking}
            />
            {error && (
                <p id="arrival-key-error" className={panelStyles.fieldError} role="alert">
                    {error === "wrong"
                        ? _t("desktop|arrival|unlock_key_wrong")
                        : _t("desktop|arrival|unlock_key_failed")}
                </p>
            )}
            <div className={panelStyles.formActions}>
                <button type="submit" className={styles.primary} disabled={!key.trim() || checking}>
                    {checking ? <OrbitSpinner /> : null}
                    <span>{_t("desktop|arrival|unlock_key_submit")}</span>
                    {!checking && <ArrowIcon />}
                </button>
            </div>
        </form>
    );
}

/**
 * Unlocking messages on a new device, inside the arrival: the person confirms it's them with another device or
 * their recovery key, so the keys to their encrypted history come to this device.
 */
export function ArrivalUnlockPanel({ vm }: Readonly<{ vm: ArrivalUnlockViewModel }>): JSX.Element {
    const snapshot = useViewModel(vm);
    const { translate: _t, language } = useI18n();
    const { shown: step, exiting } = useShown(snapshot.step);

    // Stay on "Unlocked" a moment, then carry on.
    useEffect(() => {
        if (step !== "unlocked") return;
        const timer = window.setTimeout(vm.finish, UNLOCKED_HOLD_MS);
        return () => window.clearTimeout(timer);
    }, [step, vm]);

    let content: JSX.Element;
    if (step === "loading" || step === "unlocking") {
        content = (
            <>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(0)}>
                    {_t("desktop|arrival|unlock_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.status)} style={at(90)} aria-live="polite">
                    <OrbitSpinner />
                    {step === "loading" ? _t("desktop|arrival|unlock_loading") : _t("desktop|arrival|unlock_unlocking")}
                </p>
            </>
        );
    } else if (step === "choose") {
        content = (
            <>
                <p className={classNames(styles.reveal, styles.kicker)} style={at(0)}>
                    {_t("desktop|arrival|unlock_kicker")}
                </p>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                    {_t("desktop|arrival|unlock_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                    {_t("desktop|arrival|unlock_body")}
                </p>
                {snapshot.deviceProblem && (
                    <p className={classNames(styles.reveal, styles.error)} role="alert">
                        {snapshot.deviceProblem === "mismatch"
                            ? _t("desktop|arrival|unlock_device_mismatch")
                            : _t("desktop|arrival|unlock_device_cancelled")}
                    </p>
                )}
                <div className={panelStyles.choices}>
                    <Choice
                        ms={220}
                        icon={<DevicesIcon />}
                        title={_t("desktop|arrival|unlock_use_device")}
                        detail={
                            snapshot.canUseDevice
                                ? _t("desktop|arrival|unlock_use_device_detail")
                                : _t("desktop|arrival|unlock_use_device_none")
                        }
                        disabled={!snapshot.canUseDevice}
                        onClick={vm.useDevice}
                    />
                    <Choice
                        ms={290}
                        icon={<KeyIcon />}
                        title={_t("desktop|arrival|unlock_use_key")}
                        detail={
                            snapshot.canUseKey
                                ? _t("desktop|arrival|unlock_use_key_detail")
                                : _t("desktop|arrival|unlock_use_key_none")
                        }
                        disabled={!snapshot.canUseKey}
                        onClick={vm.useKey}
                    />
                </div>
                <div className={classNames(styles.reveal, panelStyles.links)} style={at(380)}>
                    <button
                        type="button"
                        // With no other way to confirm, starting again is the way forward.
                        className={
                            snapshot.canUseDevice || snapshot.canUseKey
                                ? styles.quiet
                                : classNames(styles.ghost, panelStyles.leadButton)
                        }
                        onClick={vm.cantConfirm}
                    >
                        {_t("desktop|arrival|unlock_cant_confirm")}
                    </button>
                    {snapshot.canSkip && (
                        <button type="button" className={styles.quiet} onClick={vm.skip}>
                            {_t("desktop|arrival|unlock_later")}
                        </button>
                    )}
                </div>
            </>
        );
    } else if (step === "key") {
        content = (
            <>
                <p className={classNames(styles.reveal, styles.kicker)} style={at(0)}>
                    {_t("desktop|arrival|unlock_key_kicker")}
                </p>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                    {_t("desktop|arrival|unlock_key_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                    {_t("desktop|arrival|unlock_key_body")}
                </p>
                <KeyForm checking={snapshot.checkingKey} error={snapshot.keyError} onSubmit={vm.submitKey} />
                <div className={classNames(styles.reveal, panelStyles.links)} style={at(300)}>
                    <button type="button" className={styles.quiet} onClick={vm.back} disabled={snapshot.checkingKey}>
                        {_t("desktop|arrival|go_back")}
                    </button>
                </div>
            </>
        );
    } else if (step === "device") {
        content = (
            <>
                <p className={classNames(styles.reveal, styles.kicker)} style={at(0)}>
                    {_t("desktop|arrival|unlock_device_kicker")}
                </p>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                    {_t("desktop|arrival|unlock_device_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                    {_t("desktop|arrival|unlock_device_body")}
                </p>
                <div className={classNames(styles.reveal, panelStyles.signal)} style={at(210)} aria-hidden="true">
                    <ComputerIcon />
                    <span className={panelStyles.signalPath} />
                    <MobileIcon />
                </div>
                <p className={classNames(styles.reveal, styles.status)} style={at(280)} aria-live="polite">
                    <OrbitSpinner />
                    {_t("desktop|arrival|unlock_device_waiting")}
                </p>
                <div className={classNames(styles.reveal, panelStyles.links)} style={at(350)}>
                    <button type="button" className={styles.quiet} onClick={vm.back}>
                        {_t("desktop|arrival|go_back")}
                    </button>
                </div>
            </>
        );
    } else if (step === "compare") {
        content = (
            <>
                <p className={classNames(styles.reveal, styles.kicker)} style={at(0)}>
                    {_t("desktop|arrival|unlock_device_kicker")}
                </p>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(70)}>
                    {_t("desktop|arrival|unlock_compare_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(140)}>
                    {_t("desktop|arrival|unlock_compare_body")}
                </p>
                <ol className={panelStyles.emoji} aria-label={_t("desktop|arrival|unlock_compare_title")}>
                    {snapshot.emoji.map((symbol, i) => (
                        <li
                            // The same emoji can appear twice: its place in the row is what is compared.
                            // oxlint-disable-next-line react/no-array-index-key
                            key={i}
                            className={classNames(styles.reveal, panelStyles.emojiTile)}
                            style={at(220 + i * 55)}
                        >
                            <span className={panelStyles.emojiSymbol} aria-hidden="true">
                                {symbol}
                            </span>
                            <span className={panelStyles.emojiName}>{tEmoji(symbol as SasEmoji, language)}</span>
                        </li>
                    ))}
                </ol>
                <div className={classNames(styles.reveal, styles.panelActions)} style={at(640)}>
                    <button type="button" className={styles.primary} onClick={vm.confirmEmoji}>
                        <span>{_t("desktop|arrival|unlock_compare_match")}</span>
                    </button>
                    <button type="button" className={styles.ghost} onClick={vm.rejectEmoji}>
                        {_t("desktop|arrival|unlock_compare_mismatch")}
                    </button>
                </div>
            </>
        );
    } else if (step === "confirm_skip") {
        content = (
            <>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(0)}>
                    {_t("desktop|arrival|unlock_skip_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(70)}>
                    {_t("desktop|arrival|unlock_skip_body")}
                </p>
                <div className={classNames(styles.reveal, styles.panelActions)} style={at(160)}>
                    <button type="button" className={styles.ghost} onClick={vm.back}>
                        {_t("desktop|arrival|unlock_skip_back")}
                    </button>
                    <button type="button" className={styles.quiet} onClick={vm.confirmSkip}>
                        {_t("desktop|arrival|unlock_skip_confirm")}
                    </button>
                </div>
            </>
        );
    } else {
        content = (
            <>
                <div className={classNames(styles.reveal, panelStyles.unlockedMarkWrap)} style={at(0)}>
                    <UnlockedMark />
                </div>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={at(260)}>
                    {_t("desktop|arrival|unlock_done_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(340)}>
                    {_t("desktop|arrival|unlock_done_body")}
                </p>
            </>
        );
    }

    return (
        // Keyed by step, so each step's words rise in on their own.
        <div key={step} className={classNames(styles.panel, { [styles.exiting]: exiting })}>
            {content}
        </div>
    );
}
