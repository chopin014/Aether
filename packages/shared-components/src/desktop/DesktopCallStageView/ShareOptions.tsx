import React, { useId, useState, type JSX, type ReactNode } from "react";
import { ChevronDownIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { useI18n } from "../../core/i18n/i18nContext";
import styles from "./DesktopCallStageView.module.css";
import type { DesktopCallStagePolicyLimits, DesktopCallStageQualityState } from "./DesktopCallStageView";

/** Frame rates offered for a screen share before deployment limits. */
const FPS_OPTIONS = [15, 30, 60];

/** A bitrate as people read it, such as "750 kbps" or "6 Mbps". */
function bitrateLabel(bitrate: number): string {
    return bitrate >= 1_000_000 ? `${bitrate / 1_000_000} Mbps` : `${bitrate / 1000} kbps`;
}

/** Props for {@link ShareOptions}. */
export interface ShareOptionsProps {
    /** Whether this device shares its screen now. */
    sharing: boolean;
    quality: DesktopCallStageQualityState;
    limits: DesktopCallStagePolicyLimits;
    /** Whether the share can carry the computer's sound here. */
    canShareSound: boolean;
    /** Whether shares let people in the call ask to play; absent where the computer cannot be shared. */
    letOthersPlay?: boolean;
    setQuality: (quality: Partial<DesktopCallStageQualityState>) => void;
    setLetOthersPlay?: (on: boolean) => void;
    /** Starts the share, or stops it while it is on. */
    toggleShare: () => void;
}

/** A setting that is on or off, with what it does under its name. */
function Switch({
    label,
    description,
    checked,
    disabled,
    onChange,
    testId,
}: {
    label: string;
    description: ReactNode;
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
    testId: string;
}): JSX.Element {
    const inputId = useId();
    const descriptionId = useId();
    return (
        <div className={styles.shareSwitch} data-disabled={disabled || undefined}>
            <span className={styles.shareSwitchText}>
                <label htmlFor={inputId} className={styles.shareSwitchLabel}>
                    {label}
                </label>
                <span id={descriptionId} className={styles.shareSwitchDescription}>
                    {description}
                </span>
            </span>
            <input
                id={inputId}
                type="checkbox"
                role="switch"
                className={styles.shareSwitchInput}
                checked={checked}
                aria-checked={checked}
                aria-describedby={descriptionId}
                disabled={disabled}
                data-testid={testId}
                onChange={(event) => onChange(event.currentTarget.checked)}
            />
        </div>
    );
}

/** One row of choices, such as the frame rates. */
function Choices<T extends number | null>({
    title,
    options,
    value,
    limit,
    onChange,
    testId,
}: {
    title: string;
    options: readonly { key: string; label: string; value: T }[];
    value: T;
    limit: number | null;
    onChange: (value: T) => void;
    testId: string;
}): JSX.Element {
    return (
        <>
            <p className={styles.menuSectionTitle}>{title}</p>
            <div className={styles.pillSelector}>
                {options.map((option) => (
                    <button
                        key={option.key}
                        type="button"
                        className={styles.pillOption}
                        disabled={option.value !== null && limit !== null && option.value > limit}
                        aria-pressed={value === option.value}
                        data-testid={`${testId}-${option.key}`}
                        onClick={() => onChange(option.value)}
                    >
                        {option.label}
                    </button>
                ))}
            </div>
        </>
    );
}

/**
 * What a screen share does, chosen before or while sharing: whether it carries the computer's sound, whether people in
 * the call can join in and play, and its picture quality, which most people leave alone.
 */
export function ShareOptions(props: ShareOptionsProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { quality, limits } = props;
    const [qualityOpen, setQualityOpen] = useState(false);
    const qualityId = useId();

    const values = (list: readonly (number | null)[]): number[] =>
        [...new Set(list.filter((value): value is number => typeof value === "number" && value > 0))].sort(
            (a, b) => a - b,
        );
    const resolutions = [
        ...values([720, 1080, 1440, quality.resolutionHeight, limits.maxResolutionHeight]).map((height) => ({
            key: `${height}p`,
            label: `${height}p`,
            value: height as number | null,
        })),
        { key: "Source", label: _t("desktop|call_stage|resolution_source"), value: null },
    ];
    const frameRates = values([...FPS_OPTIONS, quality.frameRate, limits.maxFrameRate]).map((fps) => ({
        key: String(fps),
        label: `${fps} FPS`,
        value: fps,
    }));
    const bitrates = [
        { key: "Auto", label: _t("desktop|call_stage|bitrate_auto"), value: null as number | null },
        ...values([1_500_000, 3_500_000, 6_000_000, quality.maxBitrate, limits.maxBitrate]).map((bitrate) => ({
            key: String(bitrate),
            label: bitrateLabel(bitrate),
            value: bitrate as number | null,
        })),
    ];
    const summary = [
        quality.resolutionHeight ? `${quality.resolutionHeight}p` : _t("desktop|call_stage|resolution_source"),
        `${quality.frameRate} FPS`,
        quality.maxBitrate ? bitrateLabel(quality.maxBitrate) : _t("desktop|call_stage|bitrate_auto").toLowerCase(),
    ].join(" · ");

    return (
        <div className={styles.shareOptions} data-testid="share-options">
            <Switch
                label={_t("desktop|call_stage|share_sound")}
                description={
                    props.canShareSound
                        ? _t("desktop|call_stage|share_sound_description")
                        : _t("desktop|call_stage|video_only_capture")
                }
                checked={props.canShareSound && quality.includeSystemAudio}
                disabled={!props.canShareSound}
                onChange={(includeSystemAudio) => props.setQuality({ includeSystemAudio })}
                testId="screenshare-system-audio-toggle"
            />
            {props.letOthersPlay !== undefined && props.setLetOthersPlay && (
                <Switch
                    label={_t("desktop|call_stage|let_others_play")}
                    description={_t("desktop|call_stage|let_others_play_description")}
                    checked={props.letOthersPlay}
                    onChange={(on) => props.setLetOthersPlay?.(on)}
                    testId="share-let-others-play"
                />
            )}
            <button
                type="button"
                className={styles.shareQualityToggle}
                aria-expanded={qualityOpen}
                aria-controls={qualityId}
                data-testid="share-quality-toggle"
                onClick={() => setQualityOpen(!qualityOpen)}
            >
                <span className={styles.shareSwitchLabel}>{_t("desktop|call_stage|stream_quality_settings")}</span>
                <span className={styles.shareQualitySummary}>{summary}</span>
                <ChevronDownIcon width={18} height={18} aria-hidden="true" data-open={qualityOpen || undefined} />
            </button>
            {qualityOpen && (
                <div id={qualityId} className={styles.shareQuality}>
                    <Choices
                        title={_t("desktop|call_stage|resolution_label")}
                        options={resolutions}
                        value={quality.resolutionHeight}
                        limit={limits.maxResolutionHeight}
                        onChange={(resolutionHeight) => props.setQuality({ resolutionHeight })}
                        testId="screenshare-res"
                    />
                    <Choices
                        title={_t("desktop|call_stage|frame_rate_label")}
                        options={frameRates}
                        value={quality.frameRate}
                        limit={limits.maxFrameRate}
                        onChange={(frameRate) => props.setQuality({ frameRate })}
                        testId="screenshare-fps"
                    />
                    <Choices
                        title={_t("desktop|call_stage|max_bandwidth_label")}
                        options={bitrates}
                        value={quality.maxBitrate}
                        limit={limits.maxBitrate}
                        onChange={(maxBitrate) => props.setQuality({ maxBitrate })}
                        testId="screenshare-bitrate"
                    />
                </div>
            )}
            <button
                type="button"
                className={styles.primaryActionBtn}
                data-danger={props.sharing || undefined}
                data-testid="screenshare-menu-action-btn"
                onClick={props.toggleShare}
            >
                {props.sharing ? _t("desktop|call_stage|stop_sharing") : _t("desktop|call_stage|start_stream_btn")}
            </button>
        </div>
    );
}
