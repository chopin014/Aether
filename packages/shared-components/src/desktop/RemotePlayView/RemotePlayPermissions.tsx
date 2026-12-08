import React, { type JSX } from "react";
import { Text } from "@vector-im/compound-web";
import type { RemotePlayPermission } from "shared-types";

import { useI18n } from "../../core/i18n/i18nContext";
import type { RemotePlayClipboardNotice } from "./RemotePlayView";

type Translate = ReturnType<typeof useI18n>["translate"];

/** Short labels for each of the four grants. */
export function permissionLabels(_t: Translate): Record<RemotePlayPermission, string> {
    return {
        controller: _t("desktop|remote_play|controller"),
        keyboard: _t("desktop|remote_play|keyboard"),
        mouse: _t("desktop|remote_play|mouse"),
        clipboard: _t("desktop|remote_play|clipboard"),
    };
}

/** Announces a clipboard delivery or refusal without showing its contents. */
export function ClipboardNotice({ kind }: { kind: RemotePlayClipboardNotice["kind"] }): JSX.Element {
    const { translate: _t } = useI18n();
    return (
        <Text size="xs" role="status">
            {kind === "received"
                ? _t("desktop|remote_play|clipboard_received")
                : _t("desktop|remote_play|clipboard_too_large")}
        </Text>
    );
}
