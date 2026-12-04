/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import classNames from "classnames";
import { Button, IconButton, InlineSpinner, Text, Tooltip } from "@vector-im/compound-web";
import CheckCircleSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/check-circle-solid";
import CloseIcon from "@vector-im/compound-design-tokens/assets/web/icons/close";
import DocumentIcon from "@vector-im/compound-design-tokens/assets/web/icons/document";
import ErrorSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/error-solid";
import ExportArchiveIcon from "@vector-im/compound-design-tokens/assets/web/icons/export-archive";
import FolderIcon from "@vector-im/compound-design-tokens/assets/web/icons/folder";
import HomeIcon from "@vector-im/compound-design-tokens/assets/web/icons/home";
import HourglassIcon from "@vector-im/compound-design-tokens/assets/web/icons/hourglass";
import PauseSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/pause-solid";
import PlaySolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/play-solid";

import { useI18n } from "../../../../../core/i18n/i18nContext";
import { useViewModel, type ViewModel } from "../../../../../core/viewmodel";
import { formatBytes } from "../../../../../core/utils/FormattingUtils";
import styles from "./DirectShareBodyView.module.css";

/**
 * What is happening with a direct share, as the card shows it:
 * - sharing: shared from this computer; `downloading` people are downloading from it now.
 * - stopped / changed: no longer shared, by choice or because the files changed after being shared.
 * - ready: not downloaded here yet.
 * - connecting, waiting (everyone who has it is offline), unreachable (online, but no direct connection).
 * - downloading, paused, checking (the finished download is read back and checked), complete.
 * - no_space, error: the download stopped.
 * - unsupported: this app cannot download it (the web app).
 */
export type DirectShareBodyState =
    | { kind: "sharing"; downloading: number; rate: number }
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
          /** Who it is coming from now. */
          sources: string[];
          /** Whether it all comes across the local network, as between two computers at home. */
          localNetwork: boolean;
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
    /** The size of everything shared, in bytes. */
    size: number;
    fileCount: number;
    /** Whether it was shared from this device. */
    mine: boolean;
    /** The name of the person who shared it. */
    sharerName: string;
    /** How many other people have it and help share it. */
    peopleWithIt: number;
    /** Whether this device shares it on with others after downloading it. */
    helping: boolean;
    state: DirectShareBodyState;
}

export interface DirectShareBodyViewActions {
    download: () => void;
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
}

export type DirectShareBodyViewModel = ViewModel<DirectShareBodyViewSnapshot, DirectShareBodyViewActions>;

const ARCHIVE_EXTENSIONS = /\.(zip|rar|7z|tar|gz|tgz|xz|bz2|zst|mrpack|jar|iso)$/i;

/** The bytes as a short size, like "1.2 GB". */
export function formatShareSize(bytes: number): string {
    return formatBytes(bytes, bytes >= 1024 * 1024 * 1024 ? 2 : 1);
}

function FileTypeIcon({ kind, name }: Pick<DirectShareBodyViewSnapshot, "kind" | "name">): JSX.Element {
    if (kind === "folder") return <FolderIcon />;
    if (ARCHIVE_EXTENSIONS.test(name)) return <ExportArchiveIcon />;
    return <DocumentIcon />;
}

/** Time left, rounded the way people say it. */
function useTimeLeft(): (seconds: number) => string {
    const { translate: _t } = useI18n();
    return (seconds) => {
        if (seconds < 60)
            return _t("timeline|direct_share|seconds_left", { count: Math.max(5, Math.ceil(seconds / 5) * 5) });
        if (seconds < 90 * 60) return _t("timeline|direct_share|minutes_left", { count: Math.round(seconds / 60) });
        return _t("timeline|direct_share|hours_left", { count: Math.round(seconds / 3600) });
    };
}

function ProgressBar({ done, total, paused }: { done: number; total: number; paused?: boolean }): JSX.Element {
    const percent = total > 0 ? Math.min(100, (done / total) * 100) : 100;
    return (
        <div
            className={classNames(styles.progress, paused && styles.progressPaused)}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(percent)}
        >
            <div className={styles.progressFill} style={{ width: `${percent}%` }} />
        </div>
    );
}

/**
 * The card of a message that shares files directly from someone's computer: what is shared, and the download's
 * progress, in plain words at each step.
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
    const timeLeft = useTimeLeft();
    const { state } = s;
    const name = s.sharerName;

    const meta =
        s.kind === "folder"
            ? _t("timeline|direct_share|folder_meta", { count: s.fileCount, size: formatShareSize(s.size) })
            : formatShareSize(s.size);

    let tone: "neutral" | "live" | "good" | "warning" | "critical" = "neutral";
    let statusIcon: JSX.Element | null = null;
    let line: React.ReactNode = null;
    let detail: React.ReactNode = null;
    let actions: React.ReactNode = null;
    let progress: JSX.Element | null = null;

    const cancelButton = (
        <Tooltip label={_t("timeline|direct_share|cancel")}>
            <IconButton size="28px" onClick={vm.cancel} aria-label={_t("timeline|direct_share|cancel")}>
                <CloseIcon />
            </IconButton>
        </Tooltip>
    );

    switch (state.kind) {
        case "sharing":
            tone = "live";
            line =
                state.downloading > 0
                    ? _t("timeline|direct_share|sending_to", {
                          count: state.downloading,
                          rate: `${formatShareSize(state.rate)}/s`,
                      })
                    : _t("timeline|direct_share|sharing_from_here");
            detail =
                s.peopleWithIt > 0
                    ? _t("timeline|direct_share|people_have_it", { count: s.peopleWithIt })
                    : _t("timeline|direct_share|keep_open");
            actions = (
                <Button kind="secondary" size="md" onClick={vm.stopSharing}>
                    {_t("timeline|direct_share|stop_sharing")}
                </Button>
            );
            break;
        case "stopped":
            line = s.mine
                ? _t("timeline|direct_share|stopped_mine")
                : _t("timeline|direct_share|stopped_other", { name });
            break;
        case "changed":
            tone = "warning";
            statusIcon = <ErrorSolidIcon />;
            line = s.mine
                ? _t("timeline|direct_share|changed_mine")
                : _t("timeline|direct_share|changed_other", { name });
            break;
        case "ready":
            line = _t("timeline|direct_share|from_computer", { name });
            if (s.peopleWithIt > 0) detail = _t("timeline|direct_share|people_have_it", { count: s.peopleWithIt });
            actions = (
                <Button kind="primary" size="md" onClick={vm.download}>
                    {_t("action|download")}
                </Button>
            );
            break;
        case "connecting":
            tone = "live";
            statusIcon = <InlineSpinner size={14} />;
            line =
                state.to && state.to.length > 1
                    ? _t("timeline|direct_share|connecting_many", { name: state.to[0], count: state.to.length - 1 })
                    : _t("timeline|direct_share|connecting", { name: state.to?.[0] ?? name });
            actions = cancelButton;
            break;
        case "waiting":
            statusIcon = <HourglassIcon />;
            // Others who downloaded it can share it too, so it is not only the sharer being waited for.
            line =
                s.peopleWithIt > 0
                    ? _t("timeline|direct_share|waiting_any")
                    : _t("timeline|direct_share|waiting", { name });
            detail = _t("timeline|direct_share|waiting_detail");
            actions = cancelButton;
            break;
        case "unreachable":
            tone = "warning";
            statusIcon = <InlineSpinner size={14} />;
            line = _t("timeline|direct_share|unreachable", { name });
            detail = (
                <button type="button" className={styles.link} onClick={vm.explain}>
                    {_t("timeline|direct_share|why")}
                </button>
            );
            actions = cancelButton;
            break;
        case "downloading": {
            tone = "live";
            progress = <ProgressBar done={state.done} total={s.size} />;
            const parts = [
                _t("timeline|direct_share|progress", {
                    done: formatShareSize(state.done),
                    total: formatShareSize(s.size),
                }),
            ];
            if (state.rate > 0) parts.push(`${formatShareSize(state.rate)}/s`);
            if (state.eta !== null) parts.push(timeLeft(state.eta));
            line = parts.join(" · ");
            const from =
                state.sources.length > 1
                    ? _t("timeline|direct_share|from_people", {
                          name: state.sources[0],
                          count: state.sources.length - 1,
                      })
                    : _t("timeline|direct_share|from_person", { name: state.sources[0] ?? name });
            detail = (
                <>
                    {from}
                    {state.localNetwork && (
                        <span className={styles.badge}>
                            <HomeIcon width={12} height={12} />
                            {_t("timeline|direct_share|local_network")}
                        </span>
                    )}
                </>
            );
            actions = (
                <>
                    <Tooltip label={_t("timeline|direct_share|pause")}>
                        <IconButton size="28px" onClick={vm.pause} aria-label={_t("timeline|direct_share|pause")}>
                            <PauseSolidIcon />
                        </IconButton>
                    </Tooltip>
                    {cancelButton}
                </>
            );
            break;
        }
        case "paused":
            progress = <ProgressBar done={state.done} total={s.size} paused />;
            line = _t("timeline|direct_share|paused", {
                done: formatShareSize(state.done),
                total: formatShareSize(s.size),
            });
            actions = (
                <>
                    <Tooltip label={_t("timeline|direct_share|resume")}>
                        <IconButton size="28px" onClick={vm.resume} aria-label={_t("timeline|direct_share|resume")}>
                            <PlaySolidIcon />
                        </IconButton>
                    </Tooltip>
                    {cancelButton}
                </>
            );
            break;
        case "checking":
            tone = "live";
            progress = <ProgressBar done={s.size} total={s.size} />;
            statusIcon = <InlineSpinner size={14} />;
            line = _t("timeline|direct_share|checking");
            break;
        case "complete":
            tone = "good";
            statusIcon = <CheckCircleSolidIcon />;
            line = _t("timeline|direct_share|downloaded");
            if (state.uploading > 0) {
                detail = _t("timeline|direct_share|helping_now", { count: state.uploading });
            } else if (s.helping) {
                detail = _t("timeline|direct_share|helping");
            }
            actions = (
                <>
                    <Tooltip label={_t("timeline|direct_share|show_in_folder")}>
                        <IconButton
                            size="28px"
                            onClick={vm.showInFolder}
                            aria-label={_t("timeline|direct_share|show_in_folder")}
                        >
                            <FolderIcon />
                        </IconButton>
                    </Tooltip>
                    <Button kind="primary" size="md" onClick={vm.open}>
                        {_t("timeline|direct_share|open")}
                    </Button>
                </>
            );
            break;
        case "no_space":
            tone = "critical";
            statusIcon = <ErrorSolidIcon />;
            line =
                state.free === null
                    ? _t("timeline|direct_share|no_space_unknown", { needed: formatShareSize(state.needed) })
                    : _t("timeline|direct_share|no_space", {
                          needed: formatShareSize(state.needed),
                          free: formatShareSize(state.free),
                      });
            actions = (
                <Button kind="secondary" size="md" onClick={vm.retry}>
                    {_t("action|retry")}
                </Button>
            );
            break;
        case "error":
            tone = "critical";
            statusIcon = <ErrorSolidIcon />;
            line = _t("timeline|direct_share|error");
            actions = (
                <Button kind="secondary" size="md" onClick={vm.retry}>
                    {_t("action|retry")}
                </Button>
            );
            break;
        case "unsupported":
            line = _t("timeline|direct_share|unsupported", { name });
            break;
    }

    const complete = state.kind === "complete";

    return (
        <div className={classNames(styles.card, className)} data-state={state.kind}>
            <div className={styles.top}>
                <div className={classNames(styles.icon, complete && styles.iconDone)} aria-hidden>
                    <FileTypeIcon kind={s.kind} name={s.name} />
                </div>
                <div className={styles.titles}>
                    <Text as="div" size="md" weight="semibold" className={styles.name} title={s.name}>
                        {s.name}
                    </Text>
                    <Text as="div" size="sm" className={styles.meta}>
                        {meta}
                    </Text>
                </div>
                {actions && <div className={styles.actions}>{actions}</div>}
            </div>
            {progress}
            <div className={classNames(styles.status, styles[tone])} aria-live="polite">
                {statusIcon ? (
                    <span className={styles.statusIcon}>{statusIcon}</span>
                ) : (
                    <span className={styles.dot} aria-hidden />
                )}
                <Text as="span" size="sm" className={styles.line}>
                    {line}
                </Text>
            </div>
            {detail && (
                <Text as="div" size="sm" className={styles.detail}>
                    {detail}
                </Text>
            )}
        </div>
    );
}
