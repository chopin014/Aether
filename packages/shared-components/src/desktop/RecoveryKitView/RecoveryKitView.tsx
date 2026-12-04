/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, {
    type CSSProperties,
    type JSX,
    type KeyboardEvent,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import classNames from "classnames";
import { Heading } from "@vector-im/compound-web";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import styles from "./RecoveryKitView.module.css";

/**
 * Where the person is in making their recovery key.
 * - `intro`: what a recovery key is for, and the offer to make one.
 * - `creating`: the key is being made.
 * - `kit`: the key, to copy or save.
 * - `confirming`: the person has saved it; Aether turns recovery on with it.
 * - `done`: recovery is on.
 * - `error`: making or turning on the key failed.
 */
export type RecoveryKitStep = "intro" | "creating" | "kit" | "confirming" | "done" | "error";

export interface RecoveryKitViewSnapshot {
    step: RecoveryKitStep;
    /** The account the key belongs to, such as "@maya:matrix.org". */
    userId: string;
    /** The day the key was made, in the person's language. */
    dateLabel: string;
    /** The key, in groups of four separated by spaces, once made. */
    recoveryKey?: string;
    /** The key has just been copied. */
    copied: boolean;
    /** The key has been saved as a file. */
    savedFile: boolean;
}

export interface RecoveryKitViewActions {
    /** Make the recovery key. */
    makeKey: () => void;
    copy: () => void;
    /** Save the key as a text file. */
    saveFile: () => void;
    /** The person has saved the key: turn recovery on with it. */
    confirm: () => void;
    /** Put the recovery key off until later. */
    remindLater: () => void;
    /** Try the step that failed again. */
    retry: () => void;
    /** Close the kit once recovery is on. */
    close: () => void;
}

export type RecoveryKitViewModel = ViewModel<RecoveryKitViewSnapshot, RecoveryKitViewActions>;

interface RecoveryKitViewProps {
    vm: RecoveryKitViewModel;
}

/** How long content takes to leave before the next step's content arrives, in ms. */
const EXIT_MS = 320;

/** The characters a recovery key can contain, for the moment the key settles into place. */
const KEY_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** The steps the person can leave by putting the key off until later. */
const CAN_LEAVE: ReadonlySet<RecoveryKitStep> = new Set(["intro", "kit", "error"]);

function usePrefersReducedMotion(): boolean {
    const [reduced, setReduced] = useState(
        () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
    );
    useEffect(() => {
        const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
        if (!query) return;
        const onChange = (): void => setReduced(query.matches);
        query.addEventListener("change", onChange);
        return () => query.removeEventListener("change", onChange);
    }, []);
    return reduced;
}

/** Steps that share what is on screen: making the key keeps the offer up, and turning it on keeps the card up. */
function screenOf(step: RecoveryKitStep): RecoveryKitStep {
    if (step === "creating") return "intro";
    if (step === "confirming") return "kit";
    return step;
}

/**
 * The screen on show. When the step moves to another screen, the old content first plays its exit, then the new
 * content enters.
 */
function useShownScreen(step: RecoveryKitStep, reduced: boolean): { shown: RecoveryKitStep; exiting: boolean } {
    const screen = screenOf(step);
    const [shown, setShown] = useState(screen);
    const [exiting, setExiting] = useState(false);
    useEffect(() => {
        if (screen === shown) return;
        setExiting(true);
        const timer = window.setTimeout(
            () => {
                setShown(screen);
                setExiting(false);
            },
            reduced ? 120 : EXIT_MS,
        );
        return () => window.clearTimeout(timer);
    }, [screen, shown, reduced]);
    return { shown, exiting };
}

/** Aether's mark: a planet in its ring. */
function AetherMark({ className }: { className?: string }): JSX.Element {
    return (
        <svg className={className} viewBox="7.47 33.27 105.06 53.46" fill="currentColor" aria-hidden="true">
            <path d="M43.684 74.757A22 22 0 1 1 81.657 63.869A34.6 11.8 -16 0 1 43.684 74.757Z" />
            <path
                fillRule="evenodd"
                d="M112.148 45.047A54.25 23.05 -16 0 1 7.852 74.953A54.25 23.05 -16 0 1 112.148 45.047ZM67.311 39.25A49.75 18.55 -16 1 1 42.804 46.277A22 22 0 0 1 67.311 39.25Z"
            />
            <path
                fillRule="evenodd"
                opacity="0.6"
                d="M71.4 41.184A39.2 16.4 -16 1 1 40.361 50.085A22 22 0 0 0 39.016 53.393A36.8 14 -16 1 0 74.295 43.277A22 22 0 0 0 71.4 41.184Z"
            />
        </svg>
    );
}

/** A small planet with a light going round it: "working on it". */
function OrbitSpinner(): JSX.Element {
    return (
        <span className={styles.orbitSpinner} aria-hidden="true">
            <span className={styles.orbitSpinnerPlanet} />
            <span className={styles.orbitSpinnerPath}>
                <span className={styles.orbitSpinnerMoon} />
            </span>
        </span>
    );
}

function CopyIcon(): JSX.Element {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.6" />
            <path
                d="M15.5 5.5v-.25A1.75 1.75 0 0 0 13.75 3.5h-8.5A1.75 1.75 0 0 0 3.5 5.25v8.5c0 .97.78 1.75 1.75 1.75h.25"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
            />
        </svg>
    );
}

function SaveIcon(): JSX.Element {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
                d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

function CheckIcon(): JSX.Element {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
                d="M5.5 12.5l4 4 9-9.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

/**
 * The key, one group of four per cell. As the card arrives each character runs through other characters and
 * settles on its own, group after group, so the key is seen being made.
 */
function KeyGroups({ groups, settle }: { groups: string[]; settle: boolean }): JSX.Element {
    const text = groups.join("");
    const [shown, setShown] = useState(() => (settle ? scrambled(text, 0) : text));
    useEffect(() => {
        if (!settle) {
            setShown(text);
            return;
        }
        let frame = 0;
        let lastSettled = -1;
        let lastShuffle = 0;
        const start = performance.now();
        const tick = (now: number): void => {
            const elapsed = now - start;
            // Each character settles 26 ms after the one before it, after a short run-up.
            const settled = Math.max(0, Math.floor((elapsed - 380) / 26));
            // The unsettled characters change about twenty times a second: busy, but not a flicker.
            if (settled !== lastSettled || now - lastShuffle > 50) {
                lastSettled = settled;
                lastShuffle = now;
                setShown(scrambled(text, settled));
            }
            if (settled < text.length) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [text, settle]);

    // Each group with its characters' places in the whole key, which also serve as their keys.
    const cells = useMemo(
        () =>
            groups.map((group, g) => {
                const first = groups.slice(0, g).join("").length;
                return { first, chars: Array.from(group).map((char, c) => ({ char, at: first + c })) };
            }),
        [groups],
    );

    return (
        <span className={styles.keyGroups} aria-hidden="true">
            {cells.map((cell) => (
                <span key={cell.first} className={styles.keyGroup}>
                    {cell.chars.map(({ char, at }) => {
                        const now = shown[at] ?? char;
                        return (
                            <span key={at} className={classNames({ [styles.keyCharMoving]: now !== char })}>
                                {now}
                            </span>
                        );
                    })}
                </span>
            ))}
        </span>
    );
}

/** `text` with every character after the first `settled` swapped for a random one. */
function scrambled(text: string, settled: number): string {
    let out = text.slice(0, settled);
    for (let i = settled; i < text.length; i++) {
        out += KEY_ALPHABET[Math.floor(Math.random() * KEY_ALPHABET.length)];
    }
    return out;
}

/** What the card shows: blank before the key is made, the key itself, or put away once recovery is on. */
type CardFace = "blank" | "making" | "key" | "sealing" | "sealed";

function cardFaceOf(step: RecoveryKitStep, hasKey: boolean): CardFace {
    if (step === "creating") return "making";
    if (step === "confirming") return "sealing";
    if (step === "done") return "sealed";
    return hasKey && step === "kit" ? "key" : "blank";
}

/** Twelve groups of four quiet dots: the place the key will take. */
function KeyPlaceholder(): JSX.Element {
    return (
        <span className={styles.keyGroups} aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => (
                <span key={i} className={styles.keyGroupBlank} style={{ "--i": i } as CSSProperties}>
                    {"····"}
                </span>
            ))}
        </span>
    );
}

/**
 * The keepsake card. It stays on screen from the offer to the end: blank at first, the key settles onto it once
 * made, a light runs round its edge while recovery turns on, and it is put away with a check when recovery is on.
 */
function KeyCard({
    face,
    recoveryKey,
    userId,
    dateLabel,
    reduced,
}: {
    face: CardFace;
    recoveryKey?: string;
    userId: string;
    dateLabel: string;
    reduced: boolean;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const groups = useMemo(() => recoveryKey?.split(/\s+/).filter(Boolean) ?? [], [recoveryKey]);
    const showsKey = (face === "key" || face === "sealing") && groups.length > 0;
    return (
        <figure className={classNames(styles.card, styles[`card_${face}`])}>
            <svg
                className={styles.cardOrbits}
                viewBox="0 0 460 290"
                preserveAspectRatio="xMaxYMax slice"
                aria-hidden="true"
            >
                <circle cx="404" cy="262" r="70" />
                <ellipse cx="404" cy="262" rx="190" ry="52" transform="rotate(-16 404 262)" />
            </svg>
            <div className={styles.cardTop}>
                <span className={styles.cardBrand}>
                    <AetherMark className={styles.cardMark} />
                    <span className={styles.cardLabel}>{_t("desktop|recovery_kit|card_label")}</span>
                </span>
                {face === "sealed" ? (
                    <span className={styles.cardSeal} aria-hidden="true">
                        <CheckIcon />
                    </span>
                ) : (
                    <span className={styles.cardDate}>{dateLabel}</span>
                )}
            </div>
            {showsKey ? (
                <p
                    className={styles.key}
                    aria-label={_t("desktop|recovery_kit|card_aria", { key: groups.join(" ") })}
                    data-testid="recoveryKey"
                >
                    <KeyGroups groups={groups} settle={!reduced} />
                </p>
            ) : (
                <p className={styles.key}>
                    <KeyPlaceholder />
                </p>
            )}
            <figcaption className={styles.cardBottom}>
                <span className={styles.cardHandle}>{userId}</span>
                <span className={styles.cardWordmark} aria-hidden="true">
                    Aether
                </span>
            </figcaption>
            {showsKey && !reduced && <span className={styles.cardSheen} aria-hidden="true" />}
        </figure>
    );
}

/** Gives each line of a screen its moment to arrive. */
function at(ms: number): CSSProperties {
    return { "--at": `${ms}ms` } as CSSProperties;
}

/**
 * Aether's recovery kit: offered after a person's first conversation, it makes the recovery key that unlocks their
 * messages on a new device, hands it over as a keepsake card to copy or save, and turns recovery on once it is safe.
 */
export function RecoveryKitView({ vm }: Readonly<RecoveryKitViewProps>): JSX.Element {
    const snapshot = useViewModel(vm);
    const { translate: _t } = useI18n();
    const reduced = usePrefersReducedMotion();
    const headingId = useId();
    const { step } = snapshot;
    const { shown, exiting } = useShownScreen(step, reduced);
    const rootRef = useRef<HTMLElement>(null);

    // Bring focus into the kit as each screen arrives, so the keyboard and screen readers follow along. The kit
    // itself takes focus, rather than a button, so no focus ring shouts over the words.
    useEffect(() => {
        if (exiting) return;
        rootRef.current?.focus({ preventScroll: true });
    }, [shown, exiting]);

    const onKeyDown = (e: KeyboardEvent): void => {
        if (e.key !== "Escape" || !CAN_LEAVE.has(step)) return;
        e.preventDefault();
        e.stopPropagation();
        vm.remindLater();
    };

    const face = cardFaceOf(step, !!snapshot.recoveryKey);
    const confirming = step === "confirming";
    const showTools = shown === "kit" && !exiting;

    let words: JSX.Element;
    if (shown === "intro") {
        // Still busy while this screen leaves for the next one, so the button does not flick back.
        const creating = step !== "intro";
        words = (
            <>
                <p className={classNames(styles.reveal, styles.kicker)} style={at(0)}>
                    {_t("desktop|recovery_kit|kicker")}
                </p>
                <Heading as="h2" id={headingId} className={classNames(styles.reveal, styles.heading)} style={at(60)}>
                    {_t("desktop|recovery_kit|intro_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(130)}>
                    {_t("desktop|recovery_kit|intro_body")}
                </p>
                <p className={classNames(styles.reveal, styles.note)} style={at(190)}>
                    {_t("desktop|recovery_kit|intro_note")}
                </p>
                <div className={classNames(styles.reveal, styles.actions)} style={at(260)}>
                    <button
                        type="button"
                        className={classNames(styles.primary, { [styles.busy]: creating })}
                        onClick={vm.makeKey}
                        disabled={creating}
                        aria-busy={creating}
                    >
                        {creating && <OrbitSpinner />}
                        <span>
                            {creating ? _t("desktop|recovery_kit|creating") : _t("desktop|recovery_kit|make_key")}
                        </span>
                    </button>
                    <button type="button" className={styles.quiet} onClick={vm.remindLater} disabled={creating}>
                        {_t("desktop|recovery_kit|remind_later")}
                    </button>
                </div>
            </>
        );
    } else if (shown === "kit") {
        words = (
            <>
                <Heading as="h2" id={headingId} className={classNames(styles.reveal, styles.heading)} style={at(60)}>
                    {_t("desktop|recovery_kit|kit_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(130)}>
                    {_t("desktop|recovery_kit|kit_body")}
                </p>
                <div className={classNames(styles.reveal, styles.actions)} style={at(900)}>
                    <button
                        type="button"
                        className={classNames(styles.primary, { [styles.busy]: confirming })}
                        onClick={vm.confirm}
                        disabled={confirming}
                        aria-busy={confirming}
                    >
                        {confirming && <OrbitSpinner />}
                        <span>
                            {confirming ? _t("desktop|recovery_kit|confirming") : _t("desktop|recovery_kit|confirm")}
                        </span>
                    </button>
                    <button type="button" className={styles.quiet} onClick={vm.remindLater} disabled={confirming}>
                        {_t("desktop|recovery_kit|remind_later")}
                    </button>
                </div>
            </>
        );
    } else if (shown === "done") {
        words = (
            <>
                <Heading as="h2" id={headingId} className={classNames(styles.reveal, styles.heading)} style={at(0)}>
                    {_t("desktop|recovery_kit|done_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(80)}>
                    {_t("desktop|recovery_kit|done_body")}
                </p>
                <div className={classNames(styles.reveal, styles.actions)} style={at(180)}>
                    <button type="button" className={styles.primary} onClick={vm.close}>
                        <span>{_t("desktop|recovery_kit|done")}</span>
                    </button>
                </div>
            </>
        );
    } else {
        words = (
            <>
                <Heading as="h2" id={headingId} className={classNames(styles.reveal, styles.heading)} style={at(0)}>
                    {_t("desktop|recovery_kit|error_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={at(70)} role="alert">
                    {_t("desktop|recovery_kit|error_body")}
                </p>
                <div className={classNames(styles.reveal, styles.actions)} style={at(160)}>
                    <button type="button" className={styles.primary} onClick={vm.retry}>
                        <span>{_t("desktop|recovery_kit|try_again")}</span>
                    </button>
                    <button type="button" className={styles.quiet} onClick={vm.remindLater}>
                        {_t("desktop|recovery_kit|remind_later")}
                    </button>
                </div>
            </>
        );
    }

    return (
        <section
            ref={rootRef}
            className={classNames(styles.root, { [styles.reduced]: reduced })}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby={headingId}
            onKeyDown={onKeyDown}
        >
            <div className={styles.words}>
                <div className={classNames(styles.content, { [styles.exiting]: exiting })} key={shown}>
                    {words}
                </div>
            </div>
            <div className={styles.stage}>
                <KeyCard
                    face={face}
                    recoveryKey={snapshot.recoveryKey}
                    userId={snapshot.userId}
                    dateLabel={snapshot.dateLabel}
                    reduced={reduced}
                />
                <div className={classNames(styles.tools, { [styles.toolsShown]: showTools })} aria-hidden={!showTools}>
                    <button
                        type="button"
                        className={classNames(styles.tool, { [styles.toolDone]: snapshot.copied })}
                        onClick={vm.copy}
                        disabled={confirming || !showTools}
                        tabIndex={showTools ? 0 : -1}
                    >
                        {snapshot.copied ? <CheckIcon /> : <CopyIcon />}
                        <span aria-live="polite">
                            {snapshot.copied ? _t("desktop|recovery_kit|copied") : _t("desktop|recovery_kit|copy")}
                        </span>
                    </button>
                    <button
                        type="button"
                        className={classNames(styles.tool, { [styles.toolDone]: snapshot.savedFile })}
                        onClick={vm.saveFile}
                        disabled={confirming || !showTools}
                        tabIndex={showTools ? 0 : -1}
                    >
                        {snapshot.savedFile ? <CheckIcon /> : <SaveIcon />}
                        <span>
                            {snapshot.savedFile
                                ? _t("desktop|recovery_kit|saved_file")
                                : _t("desktop|recovery_kit|save_file")}
                        </span>
                    </button>
                </div>
            </div>
        </section>
    );
}
