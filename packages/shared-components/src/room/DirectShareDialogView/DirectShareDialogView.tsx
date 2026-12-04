/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { Button, Heading, Text } from "@vector-im/compound-web";
import ComputerIcon from "@vector-im/compound-design-tokens/assets/web/icons/computer";
import GroupIcon from "@vector-im/compound-design-tokens/assets/web/icons/group";
import LockSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/lock-solid";
import VisibilityOnIcon from "@vector-im/compound-design-tokens/assets/web/icons/visibility-on";
import ExportArchiveIcon from "@vector-im/compound-design-tokens/assets/web/icons/export-archive";
import FolderIcon from "@vector-im/compound-design-tokens/assets/web/icons/folder";

import { useI18n } from "../../core/i18n/i18nContext";
import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { formatBytes } from "../../core/utils/FormattingUtils";
import styles from "./DirectShareDialogView.module.css";

/** Something about to be shared directly. */
export interface DirectShareDialogItem {
    name: string;
    kind: "file" | "folder";
    size: number;
}

export interface DirectShareDialogViewSnapshot {
    /**
     * - send: before sharing files directly for the first time.
     * - download: before downloading directly for the first time.
     * - explain: how it works, from a card's "Why?".
     */
    mode: "send" | "download" | "explain";
    /** What is about to be shared, when sending. */
    items: DirectShareDialogItem[];
    /** The homeserver's upload limit in bytes, when files go directly because they are over it. */
    serverLimit: number | null;
    /** Who shared the files, when downloading. */
    sharerName?: string;
}

export interface DirectShareDialogViewActions {
    confirm: () => void;
    cancel: () => void;
}

export type DirectShareDialogViewModel = ViewModel<DirectShareDialogViewSnapshot, DirectShareDialogViewActions>;

function Point({ icon, title, body }: { icon: JSX.Element; title: string; body: string }): JSX.Element {
    return (
        <li className={styles.point}>
            <span className={styles.pointIcon} aria-hidden>
                {icon}
            </span>
            <div>
                <Text as="div" size="sm" weight="semibold" className={styles.pointTitle}>
                    {title}
                </Text>
                <Text as="div" size="sm" className={styles.pointBody}>
                    {body}
                </Text>
            </div>
        </li>
    );
}

/**
 * Explains, before it first happens, what sharing files directly means: the files go from one computer to the
 * other with no size limit and no server keeping them, end-to-end encrypted, and the two computers learn each other's
 * IP address.
 */
export function DirectShareDialogView({ vm }: { vm: DirectShareDialogViewModel }): JSX.Element {
    const s = useViewModel(vm);
    const { translate: _t } = useI18n();
    const send = s.mode === "send";
    const download = s.mode === "download";

    const title = send
        ? _t("timeline|direct_share|dialog|title_send")
        : download
          ? _t("timeline|direct_share|dialog|title_download", { name: s.sharerName ?? "" })
          : _t("timeline|direct_share|dialog|title_explain");

    const lead =
        send && s.serverLimit !== null
            ? _t("timeline|direct_share|dialog|lead_too_big", { limit: formatBytes(s.serverLimit, 0) })
            : send
              ? _t("timeline|direct_share|dialog|lead_send")
              : _t("timeline|direct_share|dialog|lead_download");

    return (
        <div className={styles.dialog}>
            <div className={styles.picture} aria-hidden>
                <span className={styles.computer}>
                    <ComputerIcon />
                </span>
                <span className={styles.beam}>
                    <span className={styles.packet} />
                </span>
                <span className={styles.computer}>
                    <ComputerIcon />
                </span>
            </div>
            <Heading as="h2" size="sm" weight="semibold" className={styles.title}>
                {title}
            </Heading>
            <Text as="p" size="md" className={styles.lead}>
                {lead}
            </Text>
            {send && s.items.length > 0 && (
                <ul className={styles.items}>
                    {s.items.map((item) => (
                        <li key={`${item.kind}:${item.name}:${item.size}`} className={styles.item}>
                            {item.kind === "folder" ? <FolderIcon /> : <ExportArchiveIcon />}
                            <Text as="span" size="sm" weight="medium" className={styles.itemName}>
                                {item.name}
                            </Text>
                            <Text as="span" size="sm" className={styles.itemSize}>
                                {formatBytes(item.size, 1)}
                            </Text>
                        </li>
                    ))}
                </ul>
            )}
            <ul className={styles.points}>
                <Point
                    icon={<LockSolidIcon />}
                    title={_t("timeline|direct_share|dialog|private_title")}
                    body={_t("timeline|direct_share|dialog|private_body")}
                />
                <Point
                    icon={<GroupIcon />}
                    title={
                        send
                            ? _t("timeline|direct_share|dialog|online_title_send")
                            : _t("timeline|direct_share|dialog|online_title")
                    }
                    body={
                        send
                            ? _t("timeline|direct_share|dialog|online_body_send")
                            : _t("timeline|direct_share|dialog|online_body")
                    }
                />
                <Point
                    icon={<VisibilityOnIcon />}
                    title={_t("timeline|direct_share|dialog|ip_title")}
                    body={_t("timeline|direct_share|dialog|ip_body")}
                />
            </ul>
            <div className={styles.buttons}>
                {s.mode === "explain" ? (
                    <Button kind="primary" size="md" onClick={vm.confirm}>
                        {_t("timeline|direct_share|dialog|got_it")}
                    </Button>
                ) : (
                    <>
                        <Button kind="secondary" size="md" onClick={vm.cancel}>
                            {_t("action|cancel")}
                        </Button>
                        <Button kind="primary" size="md" onClick={vm.confirm} autoFocus>
                            {send
                                ? _t("timeline|direct_share|dialog|confirm_send")
                                : _t("timeline|direct_share|dialog|confirm_download")}
                        </Button>
                    </>
                )}
            </div>
        </div>
    );
}
