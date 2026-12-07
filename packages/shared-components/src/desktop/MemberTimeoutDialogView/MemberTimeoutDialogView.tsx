/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useId } from "react";
import { Button, Heading, InlineSpinner, Text, TextInput } from "@vector-im/compound-web";
import classNames from "classnames";

import { _t, _td } from "../../core/i18n/i18n";
import { useViewModel, type ViewModel } from "../../core/viewmodel";
import styles from "./MemberTimeoutDialogView.module.css";

/** How long a timeout lasts: Discord's choices. */
export const TIMEOUT_DURATIONS = ["60s", "5m", "10m", "1h", "1d", "1w"] as const;
export type TimeoutDuration = (typeof TIMEOUT_DURATIONS)[number];

/** The longest reason, as in Discord. */
export const TIMEOUT_REASON_MAX_LENGTH = 512;

/** What the timeout dialog shows. */
export interface MemberTimeoutDialogViewSnapshot {
    /** The name of the person being timed out. */
    personName: string;
    duration: TimeoutDuration;
    /** Why, as typed; optional. */
    reason: string;
    /** Whether the timeout is being sent. */
    busy: boolean;
    /** Why the last attempt failed. */
    error?: string;
}

/** What the timeout dialog's controls do. */
export interface MemberTimeoutDialogViewActions {
    setDuration: (duration: TimeoutDuration) => void;
    setReason: (reason: string) => void;
    /** Time the person out, and close the dialog once that is accepted. */
    submit: () => void;
    cancel: () => void;
}

/** The view model behind the timeout dialog. */
export type MemberTimeoutDialogViewModel = ViewModel<MemberTimeoutDialogViewSnapshot, MemberTimeoutDialogViewActions>;

const DURATION_LABELS: Record<TimeoutDuration, TranslationKey> = {
    "60s": _td("desktop|timeout_dialog|duration|60s"),
    "5m": _td("desktop|timeout_dialog|duration|5m"),
    "10m": _td("desktop|timeout_dialog|duration|10m"),
    "1h": _td("desktop|timeout_dialog|duration|1h"),
    "1d": _td("desktop|timeout_dialog|duration|1d"),
    "1w": _td("desktop|timeout_dialog|duration|1w"),
};

/**
 * Discord's "Timeout" dialog: pick how long someone may only read the server, and optionally say why.
 */
export function MemberTimeoutDialogView({ vm }: { vm: MemberTimeoutDialogViewModel }): JSX.Element {
    const s = useViewModel(vm);
    const reasonId = useId();
    const durationsId = useId();
    return (
        <form
            className={styles.dialog}
            onSubmit={(event) => {
                event.preventDefault();
                if (!s.busy) vm.submit();
            }}
        >
            <Heading as="h2" size="md" weight="semibold" className={styles.title}>
                {_t("desktop|timeout_dialog|title", { name: s.personName })}
            </Heading>
            <Text as="p" size="sm" className={styles.description}>
                {_t("desktop|timeout_dialog|description")}
            </Text>
            <fieldset className={styles.durations} disabled={s.busy} aria-labelledby={durationsId}>
                <Text as="span" size="sm" weight="semibold" id={durationsId} className={styles.label}>
                    {_t("desktop|timeout_dialog|duration_label")}
                </Text>
                <div className={styles.durationList}>
                    {TIMEOUT_DURATIONS.map((duration) => (
                        <label
                            key={duration}
                            className={classNames(styles.duration, s.duration === duration && styles.durationSelected)}
                        >
                            <input
                                type="radio"
                                name="timeoutDuration"
                                className={styles.radio}
                                checked={s.duration === duration}
                                onChange={() => vm.setDuration(duration)}
                            />
                            {_t(DURATION_LABELS[duration])}
                        </label>
                    ))}
                </div>
            </fieldset>
            <label className={styles.field} htmlFor={reasonId}>
                <Text as="span" size="sm" weight="semibold" className={styles.label}>
                    {_t("desktop|timeout_dialog|reason_label")}
                </Text>
                <TextInput
                    id={reasonId}
                    value={s.reason}
                    placeholder={_t("desktop|timeout_dialog|reason_placeholder")}
                    onChange={(event) => vm.setReason(event.target.value)}
                    disabled={s.busy}
                    autoComplete="off"
                    maxLength={TIMEOUT_REASON_MAX_LENGTH}
                />
            </label>
            <Text as="p" size="xs" className={styles.note}>
                {_t("desktop|timeout_dialog|lift_note")}
            </Text>
            {s.error && (
                <Text as="p" size="sm" role="alert" className={styles.error}>
                    {s.error}
                </Text>
            )}
            <div className={styles.actions}>
                <Button type="button" kind="tertiary" onClick={vm.cancel} disabled={s.busy}>
                    {_t("action|cancel")}
                </Button>
                <Button type="submit" kind="primary" destructive disabled={s.busy}>
                    {s.busy && <InlineSpinner />}
                    {_t("desktop|timeout_dialog|submit")}
                </Button>
            </div>
        </form>
    );
}
