import React, { type JSX } from "react";

import { useI18n } from "../../../../../core/i18n/i18nContext";
import { useViewModel, type ViewModel } from "../../../../../core/viewmodel";
import { formatShareSize } from "../DirectShareBodyView";
import { FileCardButton, FileCardLine } from "../FileCard";
import styles from "./FilesTogetherView.module.css";

export interface FilesTogetherViewSnapshot {
    /** How many files there are. */
    count: number;
    /** The size of all of them in bytes, if known. */
    size?: number;
    /** Which one is being downloaded, counted from one, while they are. */
    downloading?: number;
    /** How many could not be downloaded the last time. */
    failed?: number;
}

export interface FilesTogetherViewActions {
    /** Saves every file on this computer, or after a problem those that are missing. */
    downloadAll: () => void;
}

export type FilesTogetherViewModel = ViewModel<FilesTogetherViewSnapshot, FilesTogetherViewActions>;

/** The line that ends a card of files sent together: what they add up to, and a button to download them all. */
export function FilesTogetherView({ vm }: { vm: FilesTogetherViewModel }): JSX.Element {
    const { count, size, downloading, failed } = useViewModel(vm);
    const { translate: _t } = useI18n();

    let status = _t("timeline|m.file|together", { count });
    if (size !== undefined) status += ` · ${formatShareSize(size)}`;
    if (downloading !== undefined)
        status = _t("timeline|m.file|downloading_all", { number: downloading, total: count });
    else if (failed) status = _t("timeline|m.file|download_all_failed", { count: failed });

    return (
        <div className={styles.together}>
            <FileCardLine status={status} tone={failed && downloading === undefined ? "critical" : "neutral"} />
            {downloading === undefined && (
                <FileCardButton onClick={vm.downloadAll}>
                    {failed ? _t("action|retry") : _t("timeline|m.file|download_all")}
                </FileCardButton>
            )}
        </div>
    );
}
