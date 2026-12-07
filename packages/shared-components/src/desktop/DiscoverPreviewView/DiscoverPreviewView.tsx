/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useId, useState } from "react";
import { Avatar, Button, Heading, InlineSpinner, Text } from "@vector-im/compound-web";
import {
    CheckIcon,
    ErrorIcon,
    PublicIcon,
    SpaceIcon,
    UserProfileIcon,
    VolumeOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { _t } from "../../core/i18n/i18n";
import { useI18n } from "../../core/i18n/i18nContext";
import { LinkedText } from "../../core/utils/LinkedText";
import { TextChannelIcon } from "../TextChannelIcon";
import { type DiscoverEntry } from "../DiscoverView/DiscoverView";
import { decorativeColour } from "../DiscoverView/DiscoverCard";
import styles from "./DiscoverPreviewView.module.css";

/** A channel inside a previewed Space. */
export interface DiscoverPreviewChannel {
    roomId: string;
    name: string;
    kind: "text" | "voice" | "space";
}

/** Progress of a report about the previewed community. */
export type DiscoverReportState = "closed" | "editing" | "sending" | "sent" | "failed";

/** What the preview of a public community shows. */
export interface DiscoverPreviewViewSnapshot {
    entry: DiscoverEntry;
    isSpace: boolean;
    /** The whole topic; links stay clickable. */
    topic?: string;
    /** The first channels of a Space, in its order. */
    channels: DiscoverPreviewChannel[];
    /** Channels left out of the list. */
    moreChannels: number;
    /** `unavailable` when the Space's channels can only be listed after joining. */
    channelsStatus: "loading" | "ready" | "unavailable";
    /** Its history is public, so the user can read it before joining. */
    canLookAround: boolean;
    /** It needs approval to join. */
    askToJoin: boolean;
    report: DiscoverReportState;
    reportReason: string;
}

/** What the preview of a public community can do. */
export interface DiscoverPreviewViewActions {
    join: () => void;
    lookAround: () => void;
    close: () => void;
    startReport: () => void;
    cancelReport: () => void;
    setReportReason: (reason: string) => void;
    sendReport: () => void;
}

/** Model of the preview of a public community. */
export type DiscoverPreviewViewModel = ViewModel<DiscoverPreviewViewSnapshot, DiscoverPreviewViewActions>;

/** Shortest report the crawler accepts. */
const MIN_REASON = 5;

function ChannelIcon({ kind }: { kind: DiscoverPreviewChannel["kind"] }): JSX.Element {
    if (kind === "voice") return <VolumeOnIcon className={styles.channelIcon} aria-hidden />;
    if (kind === "space") return <SpaceIcon className={styles.channelIcon} aria-hidden />;
    return <TextChannelIcon className={styles.channelIcon} aria-hidden />;
}

/** A public community before joining it: its banner, topic, the channels inside, and how to get in. */
export function DiscoverPreviewView({ vm }: { vm: DiscoverPreviewViewModel }): JSX.Element {
    const s = useViewModel(vm);
    const { language } = useI18n();
    const [imageFailed, setImageFailed] = useState(false);
    const reasonId = useId();
    const { entry } = s;
    const imageUrl = imageFailed ? undefined : entry.avatarUrl;
    const members = new Intl.NumberFormat(language).format(entry.memberCount);
    const languageName = entry.language
        ? (new Intl.DisplayNames([language], { type: "language" }).of(entry.language) ?? entry.language)
        : undefined;

    return (
        <div className={styles.preview}>
            <div className={styles.banner} data-colour={decorativeColour(entry.roomId)} aria-hidden>
                {imageUrl && (
                    <img className={styles.bannerImage} src={imageUrl} alt="" onError={() => setImageFailed(true)} />
                )}
            </div>
            <div className={styles.identity}>
                <span className={styles.avatar}>
                    <Avatar id={entry.roomId} name={entry.name} src={imageUrl} size="72px" type="square" />
                </span>
                <Heading as="h2" size="md" weight="semibold" className={styles.name}>
                    {entry.name}
                </Heading>
                <div className={styles.facts}>
                    <Text as="span" size="sm" className={styles.fact}>
                        <UserProfileIcon aria-hidden />
                        {_t("desktop|discover|members", { count: entry.memberCount, formattedCount: members })}
                    </Text>
                    {entry.origin && (
                        <Text as="span" size="sm" className={styles.fact}>
                            <PublicIcon aria-hidden />
                            {_t("desktop|discover|origin", { server: entry.origin })}
                        </Text>
                    )}
                    {languageName && (
                        <Text as="span" size="sm" className={styles.fact}>
                            {languageName}
                        </Text>
                    )}
                </div>
            </div>
            <div className={styles.body}>
                {s.topic && (
                    <LinkedText as="p" className={styles.topic} dir="auto">
                        {s.topic}
                    </LinkedText>
                )}
                {s.isSpace && (
                    <section aria-labelledby={`${reasonId}-channels`}>
                        <Text as="h3" size="xs" weight="semibold" className={styles.label} id={`${reasonId}-channels`}>
                            {_t("desktop|discover|preview_channels")}
                        </Text>
                        {s.channelsStatus === "loading" && (
                            <div className={styles.channelsNote} role="status">
                                <InlineSpinner />
                            </div>
                        )}
                        {s.channelsStatus === "unavailable" && (
                            <Text size="sm" className={styles.channelsNote}>
                                {_t("desktop|discover|preview_channels_unavailable")}
                            </Text>
                        )}
                        {s.channelsStatus === "ready" && (
                            <ul className={styles.channels}>
                                {s.channels.map((channel) => (
                                    <li key={channel.roomId} className={styles.channel}>
                                        <ChannelIcon kind={channel.kind} />
                                        <Text as="span" size="sm" className={styles.channelName}>
                                            {channel.name}
                                        </Text>
                                    </li>
                                ))}
                                {s.moreChannels > 0 && (
                                    <li className={styles.channel}>
                                        <Text as="span" size="sm" className={styles.channelsNote}>
                                            {_t("desktop|discover|preview_more_channels", { count: s.moreChannels })}
                                        </Text>
                                    </li>
                                )}
                            </ul>
                        )}
                    </section>
                )}
                {s.report === "closed" && (
                    <div className={styles.actions}>
                        <Button kind="tertiary" size="md" className={styles.reportButton} onClick={vm.startReport}>
                            {_t("desktop|discover|report")}
                        </Button>
                        <span className={styles.spacer} />
                        {s.canLookAround && (
                            <Button kind="secondary" size="md" onClick={vm.lookAround}>
                                {_t("desktop|discover|look_around")}
                            </Button>
                        )}
                        <Button kind="primary" size="md" onClick={vm.join}>
                            {s.askToJoin ? _t("desktop|discover|ask_to_join") : _t("desktop|discover|join")}
                        </Button>
                    </div>
                )}
                {(s.report === "editing" || s.report === "sending" || s.report === "failed") && (
                    <form
                        className={styles.report}
                        onSubmit={(event) => {
                            event.preventDefault();
                            vm.sendReport();
                        }}
                    >
                        <label htmlFor={reasonId}>
                            <Text as="span" size="sm" weight="semibold">
                                {_t("desktop|discover|report_label")}
                            </Text>
                        </label>
                        <textarea
                            id={reasonId}
                            className={styles.reason}
                            value={s.reportReason}
                            onChange={(event) => vm.setReportReason(event.target.value)}
                            disabled={s.report === "sending"}
                            rows={3}
                            maxLength={1000}
                            autoFocus
                        />
                        <Text size="xs" className={styles.channelsNote}>
                            {_t("desktop|discover|report_note")}
                        </Text>
                        {s.report === "failed" && (
                            <Text size="sm" role="alert" className={styles.error}>
                                <ErrorIcon aria-hidden />
                                {_t("desktop|discover|report_failed")}
                            </Text>
                        )}
                        <div className={styles.actions}>
                            <span className={styles.spacer} />
                            <Button kind="tertiary" size="md" type="button" onClick={vm.cancelReport}>
                                {_t("action|cancel")}
                            </Button>
                            <Button
                                kind="primary"
                                destructive
                                size="md"
                                type="submit"
                                disabled={s.reportReason.trim().length < MIN_REASON || s.report === "sending"}
                            >
                                {_t("desktop|discover|report_send")}
                            </Button>
                        </div>
                    </form>
                )}
                {s.report === "sent" && (
                    <div className={styles.actions}>
                        <Text size="sm" role="status" className={styles.sent}>
                            <CheckIcon aria-hidden />
                            {_t("desktop|discover|report_sent")}
                        </Text>
                        <span className={styles.spacer} />
                        <Button kind="secondary" size="md" onClick={vm.close}>
                            {_t("action|close")}
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
