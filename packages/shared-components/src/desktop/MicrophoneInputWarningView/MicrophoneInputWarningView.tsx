/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import classNames from "classnames";
import { Text } from "@vector-im/compound-web";
import { CloseIcon, MicOffSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import styles from "./MicrophoneInputWarningView.module.css";

/**
 * Why the call cannot hear the microphone although the user has not muted it: the system reports it muted, as a
 * headset's mute switch does, or it delivers no sound at all.
 */
export type MicrophoneInputWarningProblem = "muted" | "no_input";

/** What the warning shows; nothing while {@link problem} is null. */
export interface MicrophoneInputWarningViewSnapshot {
    problem: MicrophoneInputWarningProblem | null;
}

/** Actions offered by the warning. */
export interface MicrophoneInputWarningViewActions {
    /** Opens the voice settings, where the microphone can be chosen and tested. */
    openVoiceSettings: () => void;
    /** Hides the warning until the microphone works again and then stops again. */
    dismiss: () => void;
}

/** View model contract for the microphone input warning. */
export type MicrophoneInputWarningViewModel = ViewModel<
    MicrophoneInputWarningViewSnapshot,
    MicrophoneInputWarningViewActions
>;

interface Props {
    /** The model that tells whether the microphone has a problem, and acts on the warning. */
    vm: MicrophoneInputWarningViewModel;
    /** Places the warning; the view only draws it. */
    className?: string;
}

/**
 * Warns the user, and only them, that their call cannot hear their unmuted microphone. Everyone else still sees them
 * unmuted, as they would in a call where the room is quiet.
 */
export function MicrophoneInputWarningView({ vm, className }: Props): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { problem } = useViewModel(vm);
    if (!problem) return null;
    return (
        <div className={classNames(styles.bar, className)} role="alert">
            <MicOffSolidIcon className={styles.icon} width={20} height={20} aria-hidden />
            <Text as="span" size="sm" weight="medium" className={styles.message}>
                {problem === "muted"
                    ? _t("desktop|voice|input_warning_muted")
                    : _t("desktop|voice|input_warning_no_input")}
            </Text>
            <button type="button" className={styles.settings} onClick={vm.openVoiceSettings}>
                {_t("desktop|voice|voice_settings")}
            </button>
            <button type="button" className={styles.dismiss} onClick={vm.dismiss} aria-label={_t("action|dismiss")}>
                <CloseIcon width={20} height={20} aria-hidden />
            </button>
        </div>
    );
}
