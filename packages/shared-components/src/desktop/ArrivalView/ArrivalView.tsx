/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type CSSProperties, type JSX, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import classNames from "classnames";
import { Heading } from "@vector-im/compound-web";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { ArrivalScene, ease } from "./scene/ArrivalScene";
import { ArrivalSound } from "./scene/arrivalSound";
import { ArrowIcon, OrbitSpinner } from "./ArrivalParts";
import { ArrivalUnlockPanel, type ArrivalUnlockViewModel } from "./ArrivalUnlockPanel";
import { ArrivalSetupPanel, type ArrivalSetupStep, type ArrivalSetupViewModel } from "./ArrivalSetupPanel";
import styles from "./ArrivalView.module.css";

/**
 * Where the person is in their arrival.
 * - `welcome`: the opening, with the promise and the way in.
 * - `browser`: their browser is open on the sign-in or sign-up page; Aether waits.
 * - `returning`: back from the browser; signing in and loading.
 * - `unlock`: signed in on a new device; the person confirms it's them to unlock their messages.
 * - `arrived`: signed in; a short welcome.
 * - `setup`: a new account; the person makes Aether theirs, one step at a time.
 * - `leaving`: the arrival fades into the app.
 */
export type ArrivalStage = "welcome" | "browser" | "returning" | "unlock" | "arrived" | "setup" | "leaving";

/** Whether the person is making an account or signing in to one they have. */
export type ArrivalIntent = "create" | "signin";

/** What the app is doing while the person comes back from the browser. */
export type ArrivalProgress = "signing_in" | "syncing" | "securing";

/** One language the person can pick. */
export interface ArrivalLanguage {
    value: string;
    label: string;
}

export interface ArrivalViewSnapshot {
    stage: ArrivalStage;
    intent: ArrivalIntent;
    /** True once the browser has been asked to open the page. */
    browserOpened: boolean;
    /** The server accounts live on, in plain words, such as "matrix.org". */
    serverName: string;
    progress: ArrivalProgress;
    /** The person's name, once signed in. */
    displayName?: string;
    /** Something went wrong, in words the person can act on. */
    error?: string;
    /**
     * When the sky's clock started (ms since the epoch). The app keeps it through the reload that brings the person
     * back from the browser, so the planet, stars and satellite carry on where they were.
     */
    clockOrigin: number;
    /** Play the arrival's sounds. */
    sound: boolean;
    /** The language the app speaks, and the ones it can speak. */
    language: string;
    languages: ArrivalLanguage[];
    /** Offer to use a server other than {@link serverName}. */
    canChangeServer: boolean;
}

export interface ArrivalViewActions {
    /** Make a new account. */
    getStarted: () => void;
    /** Sign in to an existing account. */
    signIn: () => void;
    /** Open the browser on the sign-in page. The view calls this once the camera has moved, so the move is seen. */
    openBrowser: () => void;
    /** Open the sign-in page in the browser again. */
    reopenBrowser: () => void;
    /** Stop waiting for the browser and go back to the welcome. */
    goBack: () => void;
    /** Use another server, with the full sign-in form. */
    changeServer: () => void;
    setLanguage: (language: string) => void;
    /** "You're in" has been seen: start fading into the app. */
    leave: () => void;
    /** The arrival has faded out; the app can take over. */
    finished: () => void;
}

export type ArrivalViewModel = ViewModel<ArrivalViewSnapshot, ArrivalViewActions>;

interface ArrivalViewProps {
    vm: ArrivalViewModel;
    /** Unlocking messages, shown on the `unlock` stage. */
    unlock?: ArrivalUnlockViewModel;
    /** Making Aether yours, shown on the `setup` stage. */
    setup?: ArrivalSetupViewModel;
}

/** How long content takes to leave before the next stage's content arrives, in ms. */
const EXIT_MS = 420;
/** When the title starts to rise during the opening, in ms: just before the sun clears the planet. */
const TITLE_AT_MS = 1150;
/** When the sun clears the planet's edge during the opening, in ms. */
const SUNRISE_AT_MS = 2150;
/** How long after "Get started" the browser opens, so the camera's sweep is seen first. */
const BROWSER_AFTER_MS = 2100;
/** How long "You're in" stays before the arrival fades into the app. */
const ARRIVED_HOLD_MS = 2300;
/** How long the fade into the app takes. */
const LEAVE_MS = 1100;
/** How long each stage's words wait after the previous words have gone, in ms, while the camera moves. */
const STAGE_AT_MS: Partial<Record<ArrivalStage, number>> = { browser: 1100, unlock: 500, setup: 350 };
/** After this long waiting for the browser, explain how to get back. */
const BROWSER_HINT_AFTER_MS = 25000;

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

/**
 * Makes the page beside the arrival inert while it covers the window, so the keyboard, clicks and screen readers
 * can't reach the app underneath. Each sibling gets back the state it had before.
 */
function useInertSiblings(ref: React.RefObject<HTMLElement | null>, active: boolean): void {
    useEffect(() => {
        const parent = ref.current?.parentElement;
        if (!active || !parent) return;
        const siblings = [...parent.children].filter(
            (el): el is HTMLElement => el instanceof HTMLElement && el !== ref.current && !el.inert,
        );
        for (const el of siblings) el.inert = true;
        return () => {
            for (const el of siblings) el.inert = false;
        };
    }, [ref, active]);
}

/**
 * The stage whose content is on screen. When the stage changes, the old content first plays its exit, then the
 * new content enters.
 */
function useShownStage(stage: ArrivalStage, reduced: boolean): { shown: ArrivalStage; exiting: boolean } {
    const [shown, setShown] = useState(stage);
    const [exiting, setExiting] = useState(false);
    useEffect(() => {
        // Leaving fades everything out together, so the words on screen stay until they have gone.
        if (stage === shown || stage === "leaving") return;
        setExiting(true);
        const timer = window.setTimeout(
            () => {
                setShown(stage);
                setExiting(false);
            },
            reduced ? 150 : EXIT_MS,
        );
        return () => window.clearTimeout(timer);
    }, [stage, shown, reduced]);
    return { shown, exiting };
}

/**
 * How much the font tightens or loosens each pair of letters in `text`, in em. Letters in separate boxes lose
 * the font's kerning, so the title puts it back by hand.
 */
function measureKerning(text: string, font: string): number[] {
    const chars = Array.from(text);
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return chars.map(() => 0);
    const size = 100;
    ctx.font = font.replace(/\d+px/, `${size}px`);
    const width = (s: string): number => ctx.measureText(s).width;
    return chars.map((c, i) => {
        const next = chars[i + 1];
        if (!next || c === " " || next === " ") return 0;
        return (width(c + next) - width(c) - width(next)) / size;
    });
}

/** A line of the title, one span per letter so each can rise on its own. */
function TitleLine({
    text,
    className,
    first,
    fontsReady,
    glint,
}: {
    text: string;
    className: string;
    first: number;
    fontsReady: boolean;
    /** Lay a band of light over the line that crosses it once. */
    glint?: boolean;
}): JSX.Element {
    const ref = useRef<HTMLSpanElement>(null);
    const [kerning, setKerning] = useState<number[]>([]);
    useLayoutEffect(() => {
        if (!fontsReady || !ref.current) return;
        const style = getComputedStyle(ref.current);
        setKerning(measureKerning(text, `${style.fontStyle} ${style.fontWeight} 100px ${style.fontFamily}`));
    }, [fontsReady, text]);
    // Each letter with its place in the line and, for letters, its turn to rise (spaces do not take a turn).
    const letters = useMemo(() => {
        let turn = first;
        return Array.from(text).map((char, position) => ({ char, position, turn: char === " " ? -1 : turn++ }));
    }, [text, first]);
    return (
        <span ref={ref} className={classNames(styles.titleLine, className)} aria-hidden="true">
            {letters.map((letter) =>
                letter.char === " " ? (
                    <span key={letter.position} className={styles.space}>
                        {" "}
                    </span>
                ) : (
                    <span
                        key={letter.position}
                        className={styles.char}
                        style={
                            {
                                "--i": letter.turn,
                                "marginRight": `${kerning[letter.position] ?? 0}em`,
                            } as CSSProperties
                        }
                    >
                        {letter.char}
                    </span>
                ),
            )}
            {glint && (
                // The same letters again, set flat on top, so one band of light can cross them all.
                <span className={styles.glint}>
                    {letters.map((letter) =>
                        letter.char === " " ? (
                            <span key={letter.position} className={styles.space}>
                                {" "}
                            </span>
                        ) : (
                            <span key={letter.position} style={{ marginRight: `${kerning[letter.position] ?? 0}em` }}>
                                {letter.char}
                            </span>
                        ),
                    )}
                </span>
            )}
        </span>
    );
}

function GlobeIcon(): JSX.Element {
    return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" />
            <path
                d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5Z"
                stroke="currentColor"
                strokeWidth="1.5"
            />
        </svg>
    );
}

/**
 * Aether's arrival: the first thing a new person sees, and the bridge through signing in. A live sky fills the
 * window; the words and buttons sit over it and change with the {@link ArrivalStage}.
 */
export function ArrivalView({ vm, unlock, setup }: Readonly<ArrivalViewProps>): JSX.Element {
    const snapshot = useViewModel(vm);
    const { translate: _t } = useI18n();
    const reduced = usePrefersReducedMotion();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sceneRef = useRef<ArrivalScene | null>(null);
    const soundRef = useRef<ArrivalSound | null>(null);
    const [sceneFailed, setSceneFailed] = useState(false);
    const [fontsReady, setFontsReady] = useState(false);
    const [hint, setHint] = useState(false);
    const { stage } = snapshot;
    const { shown, exiting } = useShownStage(stage, reduced);
    const previousStage = useRef<ArrivalStage | null>(null);
    // Whether the opening has played: going back to the welcome later sweeps round to it instead.
    const openedRef = useRef(false);
    const rootRef = useRef<HTMLDivElement>(null);
    // The app takes the keyboard back as soon as the arrival starts to dissolve.
    useInertSiblings(rootRef, stage !== "leaving");

    // The sky. Created once; the stage effect below moves its camera.
    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const scene = ArrivalScene.create(canvas, {
            shot: stage === "welcome" ? "dawn" : "orbit",
            clockOrigin: snapshot.clockOrigin,
            reducedMotion: reduced,
        });
        if (!scene) {
            setSceneFailed(true);
            return;
        }
        sceneRef.current = scene;
        scene.start();
        return () => {
            scene.dispose();
            sceneRef.current = null;
        };
        // The scene lives as long as the view; later changes are handled by the stage effect.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const sound = new ArrivalSound();
        soundRef.current = sound;
        return () => sound.dispose();
    }, []);

    // Hold the title back until its fonts have loaded, so letters never swap typeface mid-rise.
    useEffect(() => {
        let cancelled = false;
        const fonts = document.fonts;
        if (!fonts?.load) {
            setFontsReady(true);
            return;
        }
        const done = (): void => {
            if (!cancelled) setFontsReady(true);
        };
        const timeout = window.setTimeout(done, 900);
        void (async (): Promise<void> => {
            try {
                await Promise.all([
                    fonts.load('italic 400 64px "Aether Display Serif"'),
                    fonts.load('500 64px "Aether Display Sans"'),
                    fonts.load('400 16px "Aether Display Sans"'),
                ]);
            } catch {
                // Fall back to the next fonts in the stack.
            }
            done();
        })();
        return () => {
            cancelled = true;
            window.clearTimeout(timeout);
        };
    }, []);

    // Camera, light and sound for each change of stage.
    useEffect(() => {
        const scene = sceneRef.current;
        const from = previousStage.current;
        previousStage.current = stage;
        const timers: number[] = [];
        const later = (ms: number, fn: () => void): void => {
            // Kept in `timers`, which the cleanup below clears; the rule cannot follow the array.
            // oxlint-disable-next-line react-web-api/no-leaked-timeout
            const timer = window.setTimeout(fn, reduced ? Math.min(ms, 300) : ms);
            timers.push(timer);
        };
        const playSound = (fn: (s: ArrivalSound) => void): void => {
            const sound = soundRef.current;
            if (!snapshot.sound || !sound) return;
            void sound.resume().then((ok) => ok && fn(sound));
        };

        if (stage === "welcome") {
            if (!openedRef.current) {
                openedRef.current = true;
                // The opening: stars come out, the air glows, then the sun clears the planet's edge.
                void scene?.moveTo("sunrise", 3.6, ease.inOut, {
                    exposure: { delay: 0.1, seconds: 1.9 },
                    stars: { delay: 0, seconds: 1.6 },
                    nebula: { delay: 0.3, seconds: 2.4 },
                    atmosphere: { delay: 0.6, seconds: 2.2 },
                });
                later(SUNRISE_AT_MS, () => playSound((s) => s.sunrise()));
            } else if (from) {
                void scene?.moveTo("sunrise", 3.0, ease.sweep);
            }
        } else if (stage === "browser") {
            if (from === "welcome") {
                playSound((s) => s.depart());
                void scene?.moveTo("orbit", 3.4, ease.sweep);
                later(BROWSER_AFTER_MS, vm.openBrowser);
            } else {
                scene?.cut("orbit");
                vm.openBrowser();
            }
        } else if (stage === "returning") {
            if (from !== "browser") scene?.cut("orbit");
        } else if (stage === "unlock") {
            void scene?.moveTo("unlock", 2.8, ease.inOut);
        } else if (stage === "arrived") {
            scene?.dockSatellite(1.6);
            later(500, () => scene?.pulseRing(2.4));
            void scene?.moveTo("arrived", 2.6, ease.inOut);
            later(450, () => playSound((s) => s.arrive()));
        } else if (stage === "leaving") {
            playSound((s) => s.enter());
            void scene?.moveTo("through", LEAVE_MS / 1000 + 0.3, ease.in);
            later(LEAVE_MS, vm.finished);
        }
        return () => timers.forEach((t) => window.clearTimeout(t));
        // Each stage starts its own choreography once.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stage]);

    // Each step of making Aether yours carries the camera on round the planet.
    const setupStepRef = useRef<ArrivalSetupStep | null>(null);
    const onSetupStep = (step: ArrivalSetupStep): void => {
        const first = setupStepRef.current === null;
        if (setupStepRef.current === step) return;
        setupStepRef.current = step;
        void sceneRef.current?.moveTo(step, first ? 3 : 2.4, ease.inOut);
        const sound = soundRef.current;
        if (!first && snapshot.sound && sound) void sound.resume().then((ok) => ok && sound.tap());
    };

    // Explain how to come back if the browser trip takes a while.
    useEffect(() => {
        setHint(false);
        if (stage !== "browser" || !snapshot.browserOpened) return;
        const timer = window.setTimeout(() => setHint(true), BROWSER_HINT_AFTER_MS);
        return () => window.clearTimeout(timer);
    }, [stage, snapshot.browserOpened]);

    // Stay on "You're in" a moment, then fade into the app.
    useEffect(() => {
        if (stage !== "arrived") return;
        const timer = window.setTimeout(vm.leave, reduced ? 900 : ARRIVED_HOLD_MS);
        return () => window.clearTimeout(timer);
    }, [stage, vm, reduced]);

    const titleTop = _t("desktop|arrival|title_line1");
    const titleBottom = _t("desktop|arrival|title_line2");
    const firstLineLetters = Array.from(titleTop).filter((c) => c !== " ").length;

    let content: JSX.Element;
    if (shown === "welcome") {
        content = (
            <div
                className={classNames(styles.welcome, { [styles.waitForFonts]: !fontsReady })}
                style={{ "--title-at": `${reduced ? 0 : TITLE_AT_MS}ms` } as CSSProperties}
            >
                <Heading as="h1" className={styles.title} aria-label={`${titleTop} ${titleBottom}`}>
                    <TitleLine text={titleTop} className={styles.titleSerif} first={0} fontsReady={fontsReady} />
                    <TitleLine
                        text={titleBottom}
                        className={styles.titleSans}
                        first={firstLineLetters}
                        fontsReady={fontsReady}
                        glint={!reduced}
                    />
                </Heading>
                <p className={classNames(styles.reveal, styles.tagline)} style={{ "--at": "2450ms" } as CSSProperties}>
                    {_t("desktop|arrival|tagline")}
                </p>
                {snapshot.error && (
                    <p className={classNames(styles.reveal, styles.error)} role="alert">
                        {snapshot.error}
                    </p>
                )}
                <div
                    className={classNames(styles.reveal, styles.actions)}
                    style={{ "--at": "2700ms" } as CSSProperties}
                >
                    <button type="button" className={styles.primary} onClick={vm.getStarted}>
                        <span>{_t("desktop|arrival|get_started")}</span>
                        <ArrowIcon />
                    </button>
                    <button type="button" className={styles.quiet} onClick={vm.signIn}>
                        {_t("desktop|arrival|have_account")}
                    </button>
                </div>
            </div>
        );
    } else if (shown === "browser") {
        const create = snapshot.intent === "create";
        content = (
            <div className={styles.panel}>
                <p className={classNames(styles.reveal, styles.kicker)} style={{ "--at": "0ms" } as CSSProperties}>
                    {_t("desktop|arrival|browser_kicker")}
                </p>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={{ "--at": "70ms" }}>
                    {_t("desktop|arrival|browser_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={{ "--at": "140ms" } as CSSProperties}>
                    {create
                        ? _t("desktop|arrival|browser_body_create", { server: snapshot.serverName })
                        : _t("desktop|arrival|browser_body_signin", { server: snapshot.serverName })}
                </p>
                <p
                    className={classNames(styles.reveal, styles.status)}
                    style={{ "--at": "210ms" } as CSSProperties}
                    aria-live="polite"
                >
                    <OrbitSpinner />
                    {snapshot.browserOpened
                        ? _t("desktop|arrival|browser_waiting")
                        : _t("desktop|arrival|browser_opening")}
                </p>
                {hint && <p className={classNames(styles.reveal, styles.hint)}>{_t("desktop|arrival|browser_hint")}</p>}
                {snapshot.error && (
                    <p className={classNames(styles.reveal, styles.error)} role="alert">
                        {snapshot.error}
                    </p>
                )}
                <div
                    className={classNames(styles.reveal, styles.panelActions)}
                    style={{ "--at": "280ms" } as CSSProperties}
                >
                    <button
                        type="button"
                        className={styles.ghost}
                        onClick={vm.reopenBrowser}
                        disabled={!snapshot.browserOpened}
                    >
                        {_t("desktop|arrival|browser_reopen")}
                    </button>
                    <button type="button" className={styles.quiet} onClick={vm.goBack}>
                        {_t("desktop|arrival|go_back")}
                    </button>
                </div>
            </div>
        );
    } else if (shown === "returning" || (shown === "unlock" && !unlock)) {
        const progress = {
            signing_in: _t("desktop|arrival|progress_signing_in"),
            syncing: _t("desktop|arrival|progress_syncing"),
            securing: _t("desktop|arrival|progress_securing"),
        }[snapshot.progress];
        content = (
            <div className={styles.panel}>
                <p className={classNames(styles.reveal, styles.kicker)} style={{ "--at": "0ms" } as CSSProperties}>
                    {_t("desktop|arrival|returning_kicker")}
                </p>
                <Heading as="h2" className={classNames(styles.reveal, styles.heading)} style={{ "--at": "70ms" }}>
                    {_t("desktop|arrival|returning_title")}
                </Heading>
                <p
                    className={classNames(styles.reveal, styles.status)}
                    style={{ "--at": "140ms" } as CSSProperties}
                    aria-live="polite"
                >
                    <OrbitSpinner />
                    <span key={snapshot.progress} className={styles.progressText}>
                        {progress}
                    </span>
                </p>
            </div>
        );
    } else if (shown === "unlock" && unlock) {
        content = <ArrivalUnlockPanel vm={unlock} />;
    } else if (shown === "setup" && setup) {
        content = <ArrivalSetupPanel vm={setup} onStep={onSetupStep} />;
    } else {
        // `arrived`, and `leaving`, which keeps the same words while everything fades.
        content = (
            <div className={classNames(styles.panel, styles.arrivedPanel)}>
                <Heading as="h2" className={classNames(styles.reveal, styles.arrivedTitle)} style={{ "--at": "350ms" }}>
                    {_t("desktop|arrival|arrived_title")}
                </Heading>
                <p className={classNames(styles.reveal, styles.body)} style={{ "--at": "520ms" } as CSSProperties}>
                    {snapshot.displayName
                        ? _t("desktop|arrival|arrived_body_named", { name: snapshot.displayName })
                        : _t("desktop|arrival|arrived_body")}
                </p>
            </div>
        );
    }

    return (
        <div
            ref={rootRef}
            className={classNames(styles.root, {
                [styles.leaving]: stage === "leaving",
                [styles.reduced]: reduced,
                [styles.noScene]: sceneFailed,
            })}
            data-window-controls-theme=""
        >
            <canvas ref={canvasRef} className={styles.sky} aria-hidden="true" />
            <div className={styles.dragRegion} aria-hidden="true" />
            <main
                className={classNames(styles.stage, { [styles.exiting]: exiting })}
                key={shown}
                // Words wait for the camera when it has far to go, so the move is seen first.
                style={{ "--stage-at": `${reduced ? 0 : (STAGE_AT_MS[shown] ?? 0)}ms` } as CSSProperties}
            >
                {content}
            </main>
            {shown === "welcome" && (
                <footer className={classNames(styles.footer, { [styles.exiting]: exiting })}>
                    <label className={styles.language}>
                        <GlobeIcon />
                        <span>{snapshot.languages.find((l) => l.value === snapshot.language)?.label}</span>
                        <select
                            value={snapshot.language}
                            onChange={(e) => vm.setLanguage(e.target.value)}
                            aria-label={_t("desktop|arrival|language")}
                        >
                            {snapshot.languages.map((l) => (
                                <option key={l.value} value={l.value}>
                                    {l.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    {snapshot.canChangeServer && (
                        <button type="button" className={styles.footerLink} onClick={vm.changeServer}>
                            {_t("desktop|arrival|change_server")}
                        </button>
                    )}
                </footer>
            )}
        </div>
    );
}
