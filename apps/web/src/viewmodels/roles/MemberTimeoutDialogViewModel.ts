/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type MemberTimeoutDialogViewModel as MemberTimeoutDialogViewModelInterface,
    type MemberTimeoutDialogViewSnapshot,
    type TimeoutDuration,
} from "@element-hq/web-shared-components";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { setMemberTimeout } from "../../roles/applyRoles";
import { MAX_TIMEOUT_MS } from "../../roles/roleEvents";
import { RoleStore } from "../../roles/RoleStore";

/** How long each choice lasts. */
const DURATION_MS: Record<TimeoutDuration, number> = {
    "60s": 60_000,
    "5m": 5 * 60_000,
    "10m": 10 * 60_000,
    "1h": 60 * 60_000,
    "1d": 24 * 60 * 60_000,
    "1w": 7 * 24 * 60 * 60_000,
};

/** The person and server a timeout dialog is about. */
export interface MemberTimeoutDialogViewModelProps {
    client: MatrixClient;
    /** The server (Space) the timeout applies in. */
    server: Room;
    userId: string;
    /** Closes the dialog. */
    onFinished: () => void;
}

/**
 * Times a member out of a server: it records the timeout in the server, then carries it into every room, where the
 * member then sits below everyone until it ends.
 */
export class MemberTimeoutDialogViewModel
    extends BaseViewModel<MemberTimeoutDialogViewSnapshot, MemberTimeoutDialogViewModelProps>
    implements MemberTimeoutDialogViewModelInterface
{
    public constructor(props: MemberTimeoutDialogViewModelProps) {
        const { client, server, userId } = props;
        super(props, {
            personName: server.getMember(userId)?.name || client.getUser(userId)?.displayName || userId,
            duration: "60s",
            reason: "",
            busy: false,
        });
    }

    public setDuration = (duration: TimeoutDuration): void => {
        this.snapshot.merge({ duration, error: undefined });
    };

    public setReason = (reason: string): void => {
        this.snapshot.merge({ reason });
    };

    public cancel = (): void => {
        this.props.onFinished();
    };

    public submit = (): void => {
        void this.send();
    };

    private async send(): Promise<void> {
        const { client, server, userId, onFinished } = this.props;
        const roles = RoleStore.instance.rolesOf(server);
        if (!roles.canTimeout(client.getSafeUserId(), userId)) {
            this.snapshot.merge({ error: _t("roles|timeout_not_allowed") });
            return;
        }
        const { duration, reason } = this.snapshot.current;
        const until = Date.now() + Math.min(DURATION_MS[duration], MAX_TIMEOUT_MS);
        this.snapshot.merge({ busy: true, error: undefined });
        let recorded = false;
        try {
            // The dialog closes once the server has recorded the timeout; the rooms are updated after, as with roles.
            const result = await setMemberTimeout(
                client,
                server,
                roles,
                userId,
                until,
                reason.trim() || undefined,
                () => {
                    recorded = true;
                    onFinished();
                },
            );
            if (result.failed.length) logger.warn("Some channels did not take the timeout", result.failed);
        } catch (error) {
            logger.warn("Could not time the member out", error);
            if (!recorded && !this.isDisposed) this.snapshot.merge({ busy: false, error: _t("roles|timeout_failed") });
        }
    }
}
