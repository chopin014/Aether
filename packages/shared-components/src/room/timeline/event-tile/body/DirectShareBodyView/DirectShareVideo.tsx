import React, { type JSX, type ReactNode } from "react";
import classNames from "classnames";
import FolderIcon from "@vector-im/compound-design-tokens/assets/web/icons/folder";

import { useI18n } from "../../../../../core/i18n/i18nContext";
import { formatSeconds } from "../../../../../core/utils/DateUtils";
import { FileCardIconButton, FileCardLine, FileName, type FileCardLineProps } from "../FileCard";
import styles from "./DirectShareVideo.module.css";

/** A video that is shared directly, as its message describes it. */
export interface DirectShareVideoInfo {
    /** The size of the video, in pixels. */
    width: number;
    height: number;
    /** How long it is, in seconds, if known. */
    duration?: number;
    /** A tiny frame of it, as a data URL; it is shown blurred. */
    poster: string;
    /** Where it plays from, once it is on this computer. */
    src?: string;
}

/** The room a video may take in the timeline, in pixels. */
const MAX_WIDTH = 400;
const MAX_HEIGHT = 320;
/** Narrower than this and the orbit over it would not fit. */
const MIN_WIDTH = 180;
const MIN_HEIGHT = 120;

/** How big a video is shown. Only the most extreme shapes are cut, so that they still can be seen and pressed. */
function frameSize({ width, height }: DirectShareVideoInfo): { width: number; height: number } {
    const scale = Math.min(MAX_WIDTH / width, MAX_HEIGHT / height);
    return {
        width: Math.round(Math.max(MIN_WIDTH, width * scale)),
        height: Math.round(Math.max(MIN_HEIGHT, height * scale)),
    };
}

interface DirectShareVideoProps {
    name: string;
    video: DirectShareVideoInfo;
    /** The line under it. */
    line: FileCardLineProps;
    /** What is over the picture until the video is here: the orbit, or buttons. */
    children?: ReactNode;
    /** Whether nothing more will come of it, which draws it faintly. */
    quiet?: boolean;
    /** Shows it in its folder; only offered for a video that was downloaded. */
    onShowInFolder?: () => void;
    /** Called when the video turns out not to play in this app. */
    onError: () => void;
    className?: string;
}

/** A video in the timeline: a blurred hint of it while it is elsewhere, then the video itself. */
export function DirectShareVideo({
    name,
    video,
    line,
    children,
    quiet,
    onShowInFolder,
    onError,
    className,
}: DirectShareVideoProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { width, height } = frameSize(video);

    return (
        <div className={classNames(styles.share, className)} data-quiet={quiet || undefined}>
            <div className={styles.frame} style={{ width, aspectRatio: `${width} / ${height}` }}>
                <img className={styles.poster} src={video.poster} alt="" draggable={false} />
                {video.src ? (
                    <video
                        className={styles.video}
                        src={video.src}
                        controls
                        preload="metadata"
                        aria-label={name}
                        onError={onError}
                    />
                ) : (
                    <>
                        <div className={styles.veil} />
                        {children && <div className={styles.middle}>{children}</div>}
                        {video.duration !== undefined && (
                            <span className={styles.duration}>
                                {formatSeconds(video.duration, { hoursMinLength: 1, minutesMinLength: 1 })}
                            </span>
                        )}
                    </>
                )}
                {video.src && onShowInFolder && (
                    <div className={styles.corner}>
                        <FileCardIconButton label={_t("timeline|direct_share|show_in_folder")} onClick={onShowInFolder}>
                            <FolderIcon />
                        </FileCardIconButton>
                    </div>
                )}
            </div>
            <div className={styles.caption}>
                <FileName name={name} className={styles.name} />
                <FileCardLine {...line} />
            </div>
        </div>
    );
}
