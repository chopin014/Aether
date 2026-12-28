import React, { type JSX } from "react";
import { Field, HelpMessage, InlineField, Label, RadioInput } from "@vector-im/compound-web";
import { _t, _td } from "../../../../../languageHandler";

import { useSettingValue } from "../../../../../hooks/useSettings";
import { type EncryptedLinkPreviews } from "../../../../../link-previews/missingPreviewPolicy";
import PlatformPeg from "../../../../../PlatformPeg";
import { SettingLevel } from "../../../../../settings/SettingLevel";
import SettingsStore from "../../../../../settings/SettingsStore";
import SettingsFlag from "../../../elements/SettingsFlag";

const CHOICES: Record<EncryptedLinkPreviews, { label: TranslationKey; description: TranslationKey }> = {
    ask: {
        label: _td("settings|link_previews|encrypted_ask"),
        description: _td("settings|link_previews|encrypted_ask_description"),
    },
    device: {
        label: _td("settings|link_previews|encrypted_device"),
        description: _td("settings|link_previews|encrypted_device_description"),
    },
    server: {
        label: _td("settings|link_previews|encrypted_server"),
        description: _td("settings|link_previews|encrypted_server_description"),
    },
    never: {
        label: _td("settings|link_previews|encrypted_never"),
        description: _td("settings|link_previews|encrypted_never_description"),
    },
};

/** Who gets to know about links so that they can have previews. */
export function LinkPreviewSettings(): JSX.Element {
    const choice = useSettingValue("encryptedLinkPreviews");
    const shown = useSettingValue("urlPreviewsEnabled");
    const canFetch = PlatformPeg.get()?.canFetchLinkPreviews ?? false;
    const label = _t("settings|link_previews|encrypted");

    return (
        <>
            <SettingsFlag name="urlPreviewsEnabled" level={SettingLevel.DEVICE} />
            {shown && canFetch && <SettingsFlag name="sendLinkPreviews" level={SettingLevel.DEVICE} />}
            {shown && (
                <Field role="radiogroup" name="encrypted_link_previews" aria-label={label}>
                    {/* A label cannot be linked to a group. */}
                    <Label>{label}</Label>
                    {(Object.keys(CHOICES) as EncryptedLinkPreviews[])
                        .filter((value) => value !== "device" || canFetch)
                        .map((value) => (
                            <InlineField
                                key={value}
                                name={`encrypted_link_previews_${value}`}
                                className="mx_MediaPreviewAccountSetting_Radio"
                                control={
                                    <RadioInput
                                        id={`mx_encrypted_link_previews_${value}`}
                                        checked={choice === value}
                                        onChange={() =>
                                            void SettingsStore.setValue(
                                                "encryptedLinkPreviews",
                                                null,
                                                SettingLevel.DEVICE,
                                                value,
                                            )
                                        }
                                    />
                                }
                            >
                                <Label htmlFor={`mx_encrypted_link_previews_${value}`}>
                                    {_t(CHOICES[value].label)}
                                </Label>
                                <HelpMessage>{_t(CHOICES[value].description)}</HelpMessage>
                            </InlineField>
                        ))}
                </Field>
            )}
        </>
    );
}
