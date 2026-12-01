/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { VideoCallSolidIcon, VoiceCallSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { _t } from "../../core/i18n/i18n";
import styles from "./DmOngoingCallView.module.css";

/** Someone in a conversation's call. */
export interface DmOngoingCallViewPerson {
    userId: string;
    displayName: string;
    avatarUrl?: string;
    /** Shown in place of a missing avatar. */
    initialLetter: string;
}

/** A conversation's call, as someone who is not in it sees it. */
export interface DmOngoingCallViewSnapshot {
    /** The people in the call. Nothing is shown while it is empty. */
    people: DmOngoingCallViewPerson[];
}

/** Joining the call. */
export interface DmOngoingCallViewActions {
    /** Join with the microphone only. */
    joinVoice: () => void;
    /** Join with the camera on. */
    joinVideo: () => void;
}

/** Model contract for a conversation's ongoing call. */
export type DmOngoingCallViewModel = ViewModel<DmOngoingCallViewSnapshot, DmOngoingCallViewActions>;

/**
 * The call area at the top of a conversation whose call is going on without the user: who is in it, and buttons to
 * join, as Discord shows a call the user did not answer or left.
 */
export function DmOngoingCallView({
    vm,
}: {
    /** The call and how to join it. */
    vm: DmOngoingCallViewModel;
}): JSX.Element | null {
    const { people } = useViewModel(vm);
    if (people.length === 0) return null;
    return (
        <section className={styles.area} aria-label={_t("desktop|dm_ongoing_call|label")} data-testid="dm-ongoing-call">
            <ul className={styles.people}>
                {people.map((person) => (
                    <li key={person.userId} className={styles.person} title={person.displayName}>
                        <div className={styles.avatar}>
                            {person.avatarUrl ? (
                                <img src={person.avatarUrl} alt="" className={styles.avatarImage} />
                            ) : (
                                <span aria-hidden>{person.initialLetter}</span>
                            )}
                        </div>
                        <span className={styles.visuallyHidden}>{person.displayName}</span>
                    </li>
                ))}
            </ul>
            <div className={styles.actions}>
                <button
                    type="button"
                    className={styles.join}
                    onClick={vm.joinVideo}
                    aria-label={_t("desktop|dm_ongoing_call|join_video")}
                    title={_t("desktop|dm_ongoing_call|join_video")}
                >
                    <VideoCallSolidIcon aria-hidden />
                </button>
                <button
                    type="button"
                    className={styles.join}
                    onClick={vm.joinVoice}
                    aria-label={_t("desktop|dm_ongoing_call|join_voice")}
                    title={_t("desktop|dm_ongoing_call|join_voice")}
                >
                    <VoiceCallSolidIcon aria-hidden />
                </button>
            </div>
        </section>
    );
}
