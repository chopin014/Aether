/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { Button, InlineSpinner, Text } from "@vector-im/compound-web";
import { ErrorSolidIcon, InfoSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../core/i18n/i18n";
import { type RoleApplyStatus } from "./ServerRolesView";
import styles from "./ServerRolesView.module.css";

/**
 * How the roles are being carried into the server's channels: progress while it runs, channels left behind, and notes
 * on where Matrix can only approximate them.
 */
export function RoleApplyBanner({
    vm,
    status,
}: {
    /** Carries the roles into the channels left behind. */
    vm: { applyNow: () => void };
    status: RoleApplyStatus;
}): JSX.Element | null {
    if (status.progress) {
        return (
            <div className={styles.banner} role="status">
                <InlineSpinner />
                <Text as="span" size="sm">
                    {status.progress.waiting
                        ? _t("desktop|roles|applying_slowed", {
                              done: status.progress.done,
                              total: status.progress.total,
                          })
                        : _t("desktop|roles|applying", { done: status.progress.done, total: status.progress.total })}
                </Text>
            </div>
        );
    }
    return (
        <>
            {status.error && (
                <div className={styles.bannerError} role="alert">
                    <ErrorSolidIcon aria-hidden="true" />
                    <Text as="span" size="sm">
                        {status.error}
                    </Text>
                </div>
            )}
            {status.outOfDate > 0 && (
                <div className={styles.banner} role="status">
                    <InfoSolidIcon aria-hidden="true" />
                    <Text as="span" size="sm" className={styles.bannerText}>
                        {_t("desktop|roles|out_of_date", { count: status.outOfDate })}
                    </Text>
                    <Button kind="secondary" size="md" onClick={vm.applyNow}>
                        {_t("desktop|roles|apply_now")}
                    </Button>
                </div>
            )}
            {status.notes.length > 0 && (
                <details className={styles.notes}>
                    <summary>
                        <Text as="span" size="sm" weight="semibold">
                            {_t("desktop|roles|notes_title", { count: status.notes.length })}
                        </Text>
                    </summary>
                    <ul>
                        {status.notes.map((note) => (
                            <li key={note}>
                                <Text as="span" size="sm">
                                    {note}
                                </Text>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </>
    );
}
