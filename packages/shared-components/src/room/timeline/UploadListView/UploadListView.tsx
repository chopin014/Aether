import React, { type JSX } from "react";
import CloseIcon from "@vector-im/compound-design-tokens/assets/web/icons/close";
import classNames from "classnames";

import { useI18n } from "../../../core/i18n/i18nContext";
import { useViewModel, type ViewModel } from "../../../core/viewmodel";
import { formatShareSize } from "../event-tile/body/DirectShareBodyView";
import { FileCard, FileCardButton, FileCardIconButton, FileCardProgress } from "../event-tile/body/FileCard";
import styles from "./UploadListView.module.css";

/** A file that is being sent, or was not. */
export interface UploadListItem {
    id: number;
    name: string;
    mimetype?: string;
    folder?: boolean;
    state:
        | {
              kind: "uploading";
              /** Its size and how much of it is on the server, in bytes. */
              size: number;
              done: number;
          }
        | {
              /** It is shared from this computer, and is checked first. */
              kind: "preparing";
              size: number;
              done: number;
          }
        | {
              kind: "failed";
              reason: "offline" | "connection" | "too-big" | "changed" | "other";
              canRetry: boolean;
          };
}

export interface UploadListViewSnapshot {
    uploads: UploadListItem[];
}

export interface UploadListViewActions {
    /** Stops sending a file. */
    cancel: (id: number) => void;
    /** Sends a file again that was not sent. */
    retry: (id: number) => void;
    /** Gives up on a file that was not sent. */
    dismiss: (id: number) => void;
}

export type UploadListViewModel = ViewModel<UploadListViewSnapshot, UploadListViewActions>;

function failureText(
    _t: ReturnType<typeof useI18n>["translate"],
    state: UploadListItem["state"] & { kind: "failed" },
): string {
    switch (state.reason) {
        case "offline":
            return _t("timeline|upload|failed_offline");
        case "connection":
            return _t("timeline|upload|failed_connection");
        case "too-big":
            return _t("timeline|upload|failed_too_big");
        case "changed":
            return _t("timeline|upload|failed_changed");
        case "other":
            return _t("timeline|upload|failed_other");
    }
}

interface UploadCardProps {
    upload: UploadListItem;
    vm: UploadListViewModel;
    className?: string;
}

function UploadCard({ upload, vm, className }: UploadCardProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { id, name, mimetype, folder, state } = upload;
    const card = { name, mimetype, folder, className };

    if (state.kind === "failed") {
        return (
            <FileCard
                {...card}
                status={failureText(_t, state)}
                tone="critical"
                actions={
                    <>
                        <FileCardIconButton plain label={_t("action|dismiss")} onClick={() => vm.dismiss(id)}>
                            <CloseIcon />
                        </FileCardIconButton>
                        {state.canRetry && (
                            <FileCardButton onClick={() => vm.retry(id)}>
                                {_t("timeline|upload|send_again")}
                            </FileCardButton>
                        )}
                    </>
                }
            />
        );
    }

    const { size, done } = state;
    const progress = size > 0 ? Math.min(1, done / size) : 1;
    let status: string;
    if (state.kind === "preparing") {
        status = _t("timeline|upload|preparing", { percent: `${Math.floor(progress * 100)}%` });
    } else if (done > 0 && progress < 1) {
        // An encrypted file is slightly larger than the one that was picked.
        status = _t("timeline|upload|sending_progress", {
            done: formatShareSize(done),
            total: formatShareSize(size),
        });
    } else {
        status = _t("timeline|upload|sending");
    }
    // Nothing is known before the first bytes are there, and nothing is left to count after the last.
    const known = done > 0 && progress < 1;
    return (
        <FileCard
            {...card}
            status={status}
            ticking
            actions={
                <FileCardProgress
                    label={_t("action|cancel")}
                    progress={known ? progress : null}
                    onClick={() => vm.cancel(id)}
                >
                    <CloseIcon />
                </FileCardProgress>
            }
        />
    );
}

interface UploadListViewProps {
    vm: UploadListViewModel;
    className?: string;
}

/** The files being sent, as the cards they become, at the end of the timeline where their messages will be. */
export function UploadListView({ vm, className }: UploadListViewProps): JSX.Element | null {
    const { uploads } = useViewModel(vm);
    const { translate: _t } = useI18n();
    if (!uploads.length) return null;
    return (
        <ul className={classNames(styles.list, className)} aria-label={_t("timeline|upload|list")}>
            {uploads.map((upload) => (
                <li key={upload.id}>
                    <UploadCard upload={upload} vm={vm} className={styles.card} />
                </li>
            ))}
        </ul>
    );
}
