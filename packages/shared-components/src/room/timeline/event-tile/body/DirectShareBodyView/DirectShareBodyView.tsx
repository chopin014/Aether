import React, { type JSX, type ReactNode } from "react";
import ArrowUpIcon from "@vector-im/compound-design-tokens/assets/web/icons/arrow-up";
import CheckIcon from "@vector-im/compound-design-tokens/assets/web/icons/check";
import DownloadIcon from "@vector-im/compound-design-tokens/assets/web/icons/download";
import FolderIcon from "@vector-im/compound-design-tokens/assets/web/icons/folder";
import HourglassIcon from "@vector-im/compound-design-tokens/assets/web/icons/hourglass";
import PauseSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/pause-solid";
import PlaySolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/play-solid";
import RestartIcon from "@vector-im/compound-design-tokens/assets/web/icons/restart";

import { useI18n } from "../../../../../core/i18n/i18nContext";
import { useViewModel, type ViewModel } from "../../../../../core/viewmodel";
import { formatBytes } from "../../../../../core/utils/FormattingUtils";
import {
    FileCard,
    FileCardButton,
    FileCardDone,
    FileCardIconButton,
    FileCardLink,
    FileCardPresence,
    type FileCardLineProps,
} from "../FileCard";
import { DirectShareVideo, type DirectShareVideoInfo } from "./DirectShareVideo";
import { Orbit, type OrbitPart, type OrbitPerson, type OrbitProps } from "../Orbit";

/** Someone who has the files of a direct share. */
export interface DirectSharePerson {
    /** Their user ID. */
    id: string;
    name: string;
    avatarUrl?: string;
    /** The colour of their name, as a CSS colour. */
    colour: string;
    /**
     * Whether they seem to be around. Only a hint: the download is always tried, as they may be around without
     * saying so, or their status may be late.
     */
    presence: "online" | "offline" | "unknown";
}

/**
 * What is happening with a direct share, as the card shows it. People are given by their ID, for those in
 * {@link DirectShareBodyViewSnapshot.people}.
 * - sharing: shared from this computer; `to` are the people downloading from it now.
 * - stopped / changed: no longer shared, by choice or because the files changed after being shared.
 * - ready: not downloaded here yet.
 * - connecting, waiting (everyone who has it is offline), unreachable (online, but no direct connection).
 * - downloading, paused, checking (the finished download is read back and checked), complete.
 * - no_space, error: the download stopped.
 * - unsupported: this app cannot download it (the web app).
 */
export type DirectShareBodyState =
    | {
          kind: "sharing";
          /** Everyone downloading now, and how much of it they have, from 0 to 1. */
          to: Array<{ person: DirectSharePerson; progress: number }>;
          rate: number;
      }
    | { kind: "stopped" }
    | { kind: "changed" }
    | { kind: "ready" }
    /** `to`: the names of the people being connected to; the sharer when not given. */
    | { kind: "connecting"; to?: string[] }
    | { kind: "waiting" }
    | { kind: "unreachable" }
    | {
          kind: "downloading";
          done: number;
          rate: number;
          /** Seconds left, when known. */
          eta: number | null;
          /** How many bytes came from each person. */
          from: Array<{ id: string; bytes: number }>;
      }
    | { kind: "paused"; done: number }
    | { kind: "checking" }
    | { kind: "complete"; uploading: number }
    | { kind: "no_space"; needed: number; free: number | null }
    | { kind: "error" }
    | { kind: "unsupported" };

export interface DirectShareBodyViewSnapshot {
    /** The file's name, or the folder's. */
    name: string;
    kind: "file" | "folder";
    /** The file's MIME type, if known. */
    mimetype?: string;
    /** The size of everything shared, in bytes. */
    size: number;
    fileCount: number;
    /** Whether it was shared from this device. */
    mine: boolean;
    /** The name of the person who shared it. */
    sharerName: string;
    /** Everyone else who has it: the sharer first, then the people who downloaded it and help share it. */
    people: DirectSharePerson[];
    /** For a video that comes with a hint of what it shows; it is then shown as a video rather than as a card. */
    video?: DirectShareVideoInfo;
    /** Whether it is a video that can be played while it downloads. */
    playable?: boolean;
    state: DirectShareBodyState;
}

export interface DirectShareBodyViewActions {
    download: () => void;
    /** Plays the video as soon as there is enough of it, downloading it if needed. */
    play: () => void;
    pause: () => void;
    resume: () => void;
    /** Stops the download and deletes what was downloaded. */
    cancel: () => void;
    retry: () => void;
    open: () => void;
    showInFolder: () => void;
    stopSharing: () => void;
    /** Explains how direct sharing works and what it means for privacy. */
    explain: () => void;
    /** Called when the video turns out not to play in this app, to show it as a card instead. */
    videoFailed: () => void;
}

export type DirectShareBodyViewModel = ViewModel<DirectShareBodyViewSnapshot, DirectShareBodyViewActions>;

/** The bytes as a short size, like "1.24 GB". */
export function formatShareSize(bytes: number): string {
    const [value] = formatBytes(bytes, 0).split(" ");
    // Three digits already say enough; more only make a moving number harder to read.
    return formatBytes(bytes, Number(value) >= 100 ? 0 : bytes >= 1024 * 1024 * 1024 ? 2 : 1);
}

/** Time left, as short as it can be said. */
function useTimeLeft(): (seconds: number) => string {
    const { translate: _t } = useI18n();
    return (seconds) => {
        // In fives while there is more to go, so that it does not flicker.
        const rounded = seconds > 10 ? Math.ceil(seconds / 5) * 5 : Math.max(1, Math.ceil(seconds));
        if (rounded < 60) return _t("timeline|direct_share|seconds_short", { count: rounded });
        if (seconds < 90 * 60) return _t("timeline|direct_share|minutes_short", { count: Math.round(seconds / 60) });
        return _t("timeline|direct_share|hours_short", { count: Math.round(seconds / 3600) });
    };
}

/** The parts of the ring for what came from each person, in the order people are seen. */
function partsFrom(
    snapshot: DirectShareBodyViewSnapshot,
    done: number,
    from: Array<{ id: string; bytes: number }>,
): OrbitPart[] {
    const { people, size } = snapshot;
    if (size === 0) return [];
    const parts: OrbitPart[] = from.map(({ id, bytes }) => ({
        colour: people.find((person) => person.id === id)?.colour ?? "var(--cpd-color-text-secondary)",
        share: bytes / size,
    }));
    // What came before this app started again, whose source is not known any more.
    const unknown = done - from.reduce((total, { bytes }) => total + bytes, 0);
    if (unknown > 0) parts.unshift({ colour: "var(--cpd-color-text-secondary)", share: unknown / size });
    return parts;
}

/** What a card says and offers in its current state. */
interface Presentation extends FileCardLineProps {
    quiet?: boolean;
    /** The orbit at its end, while the files are on their way between people. */
    orbit?: Omit<OrbitProps, "people"> & { people?: OrbitPerson[] };
    /** Buttons at its end instead. */
    actions?: ReactNode;
}

const awayPeople = (people: DirectSharePerson[]): OrbitPerson[] => people.map((person) => ({ ...person, away: true }));

/** Puts the state of a direct share in words, and says what its ring shows. */
function usePresentation(vm: DirectShareBodyViewModel, s: DirectShareBodyViewSnapshot): Presentation {
    const { translate: _t } = useI18n();
    const timeLeft = useTimeLeft();
    const { state, people } = s;
    const name = s.sharerName;
    const total = formatShareSize(s.size);
    const size =
        s.kind === "folder" ? _t("timeline|direct_share|folder_size", { count: s.fileCount, size: total }) : total;
    const byPresence = people.map((person) => ({ ...person, away: person.presence === "offline" }));
    const cancel = <FileCardLink onClick={vm.cancel}>{_t("action|cancel")}</FileCardLink>;
    const retry = (
        <FileCardIconButton label={_t("action|retry")} onClick={vm.retry}>
            <RestartIcon />
        </FileCardIconButton>
    );

    switch (state.kind) {
        case "ready": {
            const online = people.some((person) => person.presence === "online");
            const offline = people.length > 0 && people.every((person) => person.presence === "offline");
            let who: string;
            if (people.length > 1) who = _t("timeline|direct_share|people_have_it", { count: people.length });
            else if (online) who = _t("timeline|direct_share|is_online", { name });
            else if (offline) who = _t("timeline|direct_share|is_offline", { name });
            else who = _t("timeline|direct_share|from_person", { name });
            return {
                status: (
                    <>
                        {size}
                        {" · "}
                        {(online || offline) && <FileCardPresence online={online} />}
                        {who}
                    </>
                ),
                orbit: {
                    icon: s.playable ? <PlaySolidIcon /> : <DownloadIcon />,
                    label: s.playable ? _t("action|play") : _t("action|download"),
                    onClick: s.playable ? vm.play : vm.download,
                    broken: offline,
                    people: byPresence,
                },
            };
        }
        case "connecting": {
            const to = state.to?.length ? state.to : [name];
            return {
                status:
                    to.length > 1
                        ? _t("timeline|direct_share|connecting_many", { name: to[0], count: to.length - 1 })
                        : _t("timeline|direct_share|connecting", { name: to[0] }),
                links: cancel,
                orbit: { icon: <DownloadIcon />, ghost: true, busy: true },
            };
        }
        case "waiting":
            return {
                // Others who downloaded it can share it too, so it is not only the sharer being waited for.
                status:
                    people.length > 1
                        ? _t("timeline|direct_share|waiting_any")
                        : _t("timeline|direct_share|waiting", { name }),
                links: cancel,
                orbit: { icon: <HourglassIcon />, ghost: true, broken: true, people: awayPeople(people) },
            };
        case "unreachable":
            return {
                status: _t("timeline|direct_share|unreachable", { name }),
                tone: "warning",
                links: (
                    <>
                        <FileCardLink onClick={vm.explain}>{_t("timeline|direct_share|why")}</FileCardLink>
                        {/* It goes on trying by itself until then. */}
                        {cancel}
                    </>
                ),
                orbit: {
                    icon: <RestartIcon />,
                    label: _t("timeline|direct_share|try_now"),
                    onClick: vm.resume,
                    ghost: true,
                    warning: true,
                    broken: true,
                },
            };
        case "downloading": {
            const rest = [];
            if (state.rate > 0) rest.push(`${formatShareSize(state.rate)}/s`);
            if (state.eta !== null) rest.push(timeLeft(state.eta));
            return {
                status: (
                    <>
                        {_t(
                            "timeline|direct_share|progress",
                            { done: formatShareSize(state.done), total },
                            { strong: (text) => <strong>{text}</strong> },
                        )}
                        {rest.map((part) => ` · ${part}`)}
                    </>
                ),
                ticking: true,
                orbit: {
                    icon: <PauseSolidIcon />,
                    label: _t("timeline|direct_share|pause"),
                    onClick: vm.pause,
                    parts: partsFrom(s, state.done, state.from),
                    progress: s.size > 0 ? state.done / s.size : 1,
                    progressLabel: s.name,
                },
            };
        }
        case "paused": {
            const progress = s.size > 0 ? state.done / s.size : 1;
            return {
                status: _t("timeline|direct_share|paused_at", { percent: `${Math.floor(progress * 100)}%` }),
                links: cancel,
                orbit: {
                    icon: <PlaySolidIcon />,
                    label: _t("timeline|direct_share|resume"),
                    onClick: vm.resume,
                    people: awayPeople(people),
                    parts: [{ colour: "var(--cpd-color-text-secondary)", share: progress }],
                    progress,
                    progressLabel: s.name,
                },
            };
        }
        case "checking":
            return {
                status: _t("timeline|direct_share|checking"),
                orbit: { icon: <CheckIcon />, ghost: true, busy: true },
            };
        case "complete":
            return {
                status: (
                    <>
                        {/* The size gives way to what is going on. */}
                        {state.uploading === 0 && `${size} · `}
                        <FileCardDone>{_t("timeline|direct_share|downloaded")}</FileCardDone>
                        {state.uploading > 0 &&
                            ` · ${_t("timeline|direct_share|helping_now", { count: state.uploading })}`}
                    </>
                ),
                actions: (
                    <>
                        <FileCardIconButton
                            plain
                            label={_t("timeline|direct_share|show_in_folder")}
                            onClick={vm.showInFolder}
                        >
                            <FolderIcon />
                        </FileCardIconButton>
                        {s.playable ? (
                            <FileCardButton onClick={vm.play}>{_t("action|play")}</FileCardButton>
                        ) : (
                            <FileCardButton onClick={vm.open}>{_t("timeline|direct_share|open")}</FileCardButton>
                        )}
                    </>
                ),
            };
        case "sharing": {
            const stop = (
                <FileCardLink onClick={vm.stopSharing}>
                    {state.to.length > 0
                        ? _t("timeline|direct_share|stop_sharing_short")
                        : _t("timeline|direct_share|stop_sharing")}
                </FileCardLink>
            );
            if (state.to.length === 0) {
                let status = _t("timeline|direct_share|shared_from_here");
                if (people.length === 1) status = _t("timeline|direct_share|person_has_it", { name: people[0].name });
                if (people.length > 1) {
                    status = _t("timeline|direct_share|people_have_it", { count: people.length });
                }
                return {
                    status,
                    links: stop,
                    orbit: {
                        icon: <ArrowUpIcon />,
                        ghost: true,
                        outgoing: true,
                        ringColour: "var(--cpd-color-text-action-accent)",
                    },
                };
            }
            const rate = `${formatShareSize(state.rate)}/s`;
            const receiving = state.to.map(({ person }) => person);
            return {
                status:
                    state.to.length === 1
                        ? _t("timeline|direct_share|sending_to_person", { name: receiving[0].name, rate })
                        : _t("timeline|direct_share|sending_to", { count: state.to.length, rate }),
                links: stop,
                ticking: true,
                orbit: {
                    icon: <ArrowUpIcon />,
                    ghost: true,
                    outgoing: true,
                    people: receiving,
                    // Everyone gets an equal stretch of the ring, which fills as their copy does.
                    parts: state.to.flatMap(({ person, progress }) => [
                        { colour: person.colour, share: progress / state.to.length },
                        { colour: "transparent", share: (1 - progress) / state.to.length },
                    ]),
                },
            };
        }
        case "stopped":
            return {
                status: s.mine
                    ? _t("timeline|direct_share|stopped_mine")
                    : _t("timeline|direct_share|stopped_other", { name }),
                quiet: true,
            };
        case "changed":
            return {
                status: s.mine
                    ? _t("timeline|direct_share|changed_mine")
                    : _t("timeline|direct_share|changed_other", { name }),
                quiet: true,
            };
        case "no_space":
            return {
                status:
                    state.free === null
                        ? _t("timeline|direct_share|no_space_unknown", { needed: formatShareSize(state.needed) })
                        : _t("timeline|direct_share|no_space", {
                              missing: formatShareSize(Math.max(1024 * 1024, state.needed - state.free)),
                          }),
                tone: "critical",
                actions: retry,
            };
        case "error":
            return { status: _t("timeline|direct_share|error"), tone: "critical", actions: retry };
        case "unsupported":
            return {
                status: (
                    <>
                        {size}
                        {" · "}
                        {_t("timeline|direct_share|unsupported")}
                    </>
                ),
            };
    }
}

/**
 * The card of a message that shares files directly from someone's computer: what is shared, who has it, and how the
 * download is going.
 */
export function DirectShareBodyView({
    vm,
    className,
}: {
    vm: DirectShareBodyViewModel;
    className?: string;
}): JSX.Element {
    const s = useViewModel(vm);
    const { translate: _t } = useI18n();
    const { orbit, actions, quiet, ...line } = usePresentation(vm, s);
    const names = (orbit?.people ?? s.people).map((person) => person.name).join(", ");
    const peopleLabel =
        orbit?.people && s.state.kind === "sharing"
            ? _t("timeline|direct_share|getting_it", { names })
            : _t("timeline|direct_share|who_has_it", { names });
    const ring = (size: OrbitProps["size"], label = orbit?.label): ReactNode =>
        orbit && <Orbit people={s.people} peopleLabel={names && peopleLabel} size={size} {...orbit} label={label} />;
    if (s.video) {
        // Once it plays, what is over it moves out of the way; there is nothing to do about a video shared from here.
        const coming = s.state.kind !== "complete" && s.state.kind !== "sharing";
        // The video has a pause button too.
        const label = s.state.kind === "downloading" ? _t("timeline|direct_share|pause_download") : undefined;
        return (
            <DirectShareVideo
                name={s.name}
                video={s.video}
                line={line}
                quiet={quiet}
                onShowInFolder={s.state.kind === "complete" ? vm.showInFolder : undefined}
                onError={vm.videoFailed}
                className={className}
                corner={coming ? (ring("small", label) ?? actions) : undefined}
                cornerStays={s.state.kind !== "downloading"}
            >
                {/* One that is all here only has to be opened, which takes a moment. */}
                {(coming || !s.video.src) && (ring("large") ?? actions)}
            </DirectShareVideo>
        );
    }
    return (
        <FileCard
            name={s.name}
            mimetype={s.mimetype}
            folder={s.kind === "folder"}
            className={className}
            quiet={quiet}
            actions={ring("small") ?? actions}
            {...line}
        />
    );
}
