import React, { type JSX } from "react";
import DownloadIcon from "@vector-im/compound-design-tokens/assets/web/icons/download";
import ExpandIcon from "@vector-im/compound-design-tokens/assets/web/icons/expand";
import RestartIcon from "@vector-im/compound-design-tokens/assets/web/icons/restart";

import { useI18n } from "../../../../../core/i18n/i18nContext";
import { useViewModel, type ViewModel } from "../../../../../core/viewmodel";
import { formatShareSize } from "../DirectShareBodyView";
import { FileCard, FileCardIconButton, FileCardProgress } from "../FileCard";

export interface FileTileViewSnapshot {
    name: string;
    mimetype?: string;
    /** Its size in bytes, if known. */
    size?: number;
    /** What opening it in the app does, for the files it can show. */
    openLabel?: string;
    /** Whether the download is going on, or did not work. */
    downloadState: "idle" | "busy" | "failed";
}

export interface FileTileViewActions {
    /** Saves the file on this computer. */
    download: () => void;
    /** Shows the file in the app. */
    open: () => void;
}

export type FileTileViewModel = ViewModel<FileTileViewSnapshot, FileTileViewActions>;

/** The card of a message with a file: what it is, and buttons to open or download it. */
export function FileTileView({ vm, className }: { vm: FileTileViewModel; className?: string }): JSX.Element {
    const { name, mimetype, size, openLabel, downloadState } = useViewModel(vm);
    const { translate: _t } = useI18n();
    const failed = downloadState === "failed";
    const sizeText = size === undefined ? _t("timeline|m.file|size_unknown") : formatShareSize(size);

    return (
        <FileCard
            name={name}
            mimetype={mimetype}
            status={failed ? _t("timeline|m.file|download_failed") : sizeText}
            tone={failed ? "critical" : "neutral"}
            className={className}
            actions={
                <>
                    {openLabel && (
                        <FileCardIconButton plain label={openLabel} onClick={vm.open}>
                            <ExpandIcon />
                        </FileCardIconButton>
                    )}
                    {downloadState === "busy" ? (
                        <FileCardProgress label={_t("timeline|m.file|downloading")} progress={null}>
                            <DownloadIcon />
                        </FileCardProgress>
                    ) : (
                        <FileCardIconButton
                            label={failed ? _t("action|retry") : _t("action|download")}
                            onClick={vm.download}
                        >
                            {failed ? <RestartIcon /> : <DownloadIcon />}
                        </FileCardIconButton>
                    )}
                </>
            }
        />
    );
}
