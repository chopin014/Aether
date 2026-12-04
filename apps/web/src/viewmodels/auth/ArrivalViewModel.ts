/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";
import {
    BaseViewModel,
    type ArrivalIntent,
    type ArrivalLanguage,
    type ArrivalProgress,
    type ArrivalStage,
    type ArrivalViewModel as ArrivalViewModelInterface,
    type ArrivalViewSnapshot,
} from "@element-hq/web-shared-components";

import { _t, getCurrentLanguage } from "../../languageHandler";
import { getAllLanguagesWithLabels } from "../../i18n/utils";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import PlatformPeg from "../../PlatformPeg";
import SdkConfig from "../../SdkConfig";
import { type ValidatedServerConfig } from "../../utils/ValidatedServerConfig";
import { getOAuthClientId } from "../../utils/oauth/registerClient";
import { isUserRegistrationSupported } from "../../utils/oauth/isUserRegistrationSupported";
import { startOAuthLogin } from "../../utils/oauth/authorize";
import { clearArrivalSession, saveArrivalSession } from "./arrivalSession";

export interface ArrivalViewModelProps {
    serverConfig: ValidatedServerConfig;
    /** Where to start: the welcome, or back from the browser. */
    stage: "welcome" | "returning";
    intent?: ArrivalIntent;
    /** When the sky's clock started, when carrying on from before a reload. */
    clockOrigin?: number;
    /**
     * Opens the full sign-in or sign-up form. Used for "Use another server", and when the server does not sign in
     * through the browser.
     */
    openForm: (intent: ArrivalIntent) => void;
    /** The arrival has faded out. */
    onFinished: () => void;
}

/** The person's own language and the others Aether speaks, by their names in those languages. */
async function loadLanguages(): Promise<ArrivalLanguage[]> {
    const languages = await getAllLanguagesWithLabels();
    return languages
        .map((l) => {
            // Some languages name themselves in lower case ("português"); a menu entry starts with a capital.
            const name = l.labelInTargetLanguage || l.label;
            return { value: l.value, label: name.charAt(0).toLocaleUpperCase(l.value) + name.slice(1) };
        })
        .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Drives {@link ArrivalView}: starts signing in or signing up in the browser when the server supports it, and
 * follows the app back through signing in until it is ready to show.
 */
export class ArrivalViewModel
    extends BaseViewModel<ArrivalViewSnapshot, ArrivalViewModelProps>
    implements ArrivalViewModelInterface
{
    /** The app's client id with the server's sign-in service, fetched while the person reads the welcome. */
    private clientId: Promise<string> | null = null;
    /** After "You're in", the person makes Aether theirs before the arrival fades into the app. */
    private setupNext = false;

    public constructor(props: ArrivalViewModelProps) {
        const language = getCurrentLanguage();
        super(props, {
            stage: props.stage,
            intent: props.intent ?? "create",
            browserOpened: false,
            serverName: props.serverConfig.hsName,
            progress: "signing_in",
            clockOrigin: props.clockOrigin ?? Date.now(),
            sound: true,
            language,
            languages: [{ value: language, label: language }],
            canChangeServer: !SdkConfig.get().disable_custom_urls,
        });
        void loadLanguages().then(
            (languages) => {
                if (languages.length) this.snapshot.merge({ languages });
            },
            (error) => logger.warn("Arrival: could not list languages", error),
        );
        if (props.stage === "welcome") this.prepareSignIn();
    }

    /** Registers the app with the server's sign-in service ahead of time, so the browser opens at once. */
    private prepareSignIn(): void {
        const metadata = this.props.serverConfig.delegatedAuthentication;
        if (!metadata || this.clientId) return;
        this.clientId = getOAuthClientId(metadata, SdkConfig.get().oidc_static_clients);
        // A failure is reported when the person asks to go on; try again then.
        this.clientId.catch((error) => {
            logger.warn("Arrival: could not register with the sign-in service", error);
            this.clientId = null;
        });
    }

    private go(intent: ArrivalIntent): void {
        const metadata = this.props.serverConfig.delegatedAuthentication;
        if (!metadata || (intent === "create" && !isUserRegistrationSupported(metadata))) {
            // This server signs in inside the app: hand over to the full form.
            this.props.openForm(intent);
            return;
        }
        this.prepareSignIn();
        this.snapshot.merge({ stage: "browser", intent, browserOpened: false, error: undefined });
    }

    public getStarted = (): void => this.go("create");

    public signIn = (): void => this.go("signin");

    public openBrowser = async (): Promise<void> => {
        const { serverConfig } = this.props;
        const metadata = serverConfig.delegatedAuthentication;
        if (!metadata || this.snapshot.current.stage !== "browser") return;
        try {
            this.prepareSignIn();
            const clientId = await this.clientId!;
            if (this.snapshot.current.stage !== "browser") return;
            saveArrivalSession({
                clockOrigin: this.snapshot.current.clockOrigin,
                intent: this.snapshot.current.intent,
            });
            await startOAuthLogin(
                metadata,
                clientId,
                serverConfig.hsUrl,
                serverConfig.isUrl,
                this.snapshot.current.intent === "create",
            );
            this.snapshot.merge({ browserOpened: true });
        } catch (error) {
            logger.error("Arrival: could not open the sign-in page", error);
            clearArrivalSession();
            this.snapshot.merge({
                stage: "welcome",
                browserOpened: false,
                error: _t("auth|arrival_browser_failed", { server: serverConfig.hsName }),
            });
        }
    };

    public reopenBrowser = (): void => {
        void this.openBrowser();
    };

    public goBack = (): void => {
        clearArrivalSession();
        this.snapshot.merge({ stage: "welcome", browserOpened: false, error: undefined });
    };

    public changeServer = (): void => {
        // From the welcome, someone choosing their own server usually has an account there already; the sign-in
        // form also links to making one.
        const { stage, intent } = this.snapshot.current;
        this.props.openForm(stage === "browser" ? intent : "signin");
    };

    public setLanguage = (language: string): void => {
        if (language === getCurrentLanguage()) return;
        void SettingsStore.setValue("language", null, SettingLevel.DEVICE, language).then(() =>
            PlatformPeg.get()?.reload(),
        );
    };

    public leave = (): void => {
        if (this.snapshot.current.stage === "arrived")
            this.snapshot.merge({ stage: this.setupNext ? "setup" : "leaving" });
    };

    public finished = (): void => {
        clearArrivalSession();
        this.props.onFinished();
    };

    /** Shows what the app is doing while the person comes back from the browser. */
    public setProgress(progress: ArrivalProgress): void {
        if (this.snapshot.current.stage === "returning") this.snapshot.merge({ progress });
    }

    /** Signed in on a new device: the person confirms it's them, to unlock their messages here. */
    public unlock(): void {
        if (this.snapshot.current.stage === "returning") this.snapshot.merge({ stage: "unlock" });
    }

    /** Signed in and ready: welcome the person, then fade into the app. */
    public arrive(displayName?: string): void {
        const { stage } = this.snapshot.current;
        if (stage !== "returning" && stage !== "unlock") return;
        this.snapshot.merge({ stage: "arrived", displayName });
    }

    /** After "You're in", show the steps that make Aether the person's own before fading into the app. */
    public offerSetup(): void {
        this.setupNext = true;
    }

    /** The person has made Aether theirs: fade into the app. */
    public finishSetup(): void {
        if (this.snapshot.current.stage === "setup") this.snapshot.merge({ stage: "leaving" });
    }

    /** Signing in failed after the browser: back to the welcome, with what went wrong. */
    public fail(error: string): void {
        this.setupNext = false;
        clearArrivalSession();
        this.snapshot.merge({ stage: "welcome", browserOpened: false, error });
    }

    /** The stage the arrival is on. */
    public get stage(): ArrivalStage {
        return this.snapshot.current.stage;
    }

    /** Whether the person set out to make an account or to sign in. */
    public get intent(): ArrivalIntent {
        return this.snapshot.current.intent;
    }
}
