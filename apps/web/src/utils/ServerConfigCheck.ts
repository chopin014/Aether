import { type IConfigOptions } from "../IConfigOptions";
import SdkConfig from "../SdkConfig";
import { type ValidatedServerConfig } from "./ValidatedServerConfig";

let pendingCheck: Promise<void> | undefined;
let checking = false;
let checkedConfig: ValidatedServerConfig | undefined;

/**
 * Note that the default server's configuration is being checked with the server in the background, while the app
 * starts with {@link provisionalServerConfig}.
 * @param check - The check, giving the checked configuration once it is in the app's config. Its failure is handled by
 *     whoever started it.
 */
export function setPendingServerConfigCheck(check: Promise<ValidatedServerConfig | undefined> | undefined): void {
    checkedConfig = undefined;
    checking = !!check;
    if (!check) {
        pendingCheck = undefined;
        return;
    }
    const tracked: Promise<void> = check.then(
        (config) => {
            if (pendingCheck !== tracked) return;
            checkedConfig = config;
            checking = false;
        },
        () => {
            if (pendingCheck === tracked) checking = false;
        },
    );
    pendingCheck = tracked;
}

/** Whether the default server's configuration is still being checked in the background. */
export function isServerConfigCheckPending(): boolean {
    return checking;
}

/**
 * Wait until the default server's configuration is checked, if it is being checked in the background. Anything that
 * offers to sign in or register uses what the server says, such as whether it signs people in with OAuth, so it waits
 * for this first. Never rejects.
 */
export async function serverConfigChecked(): Promise<void> {
    await pendingCheck;
}

/**
 * Put the checked configuration of the default server back into the app's config, if the background check has
 * finished. For whatever replaces the whole config with one made before the check finished.
 */
export function applyCheckedServerConfig(): void {
    if (checkedConfig) SdkConfig.add({ validated_server_config: checkedConfig });
}

function httpUrl(value: string | undefined): URL | undefined {
    if (!value) return undefined;
    try {
        const url = new URL(value);
        return url.hostname && (url.protocol === "https:" || url.protocol === "http:") ? url : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The default server's configuration as the app's config gives it, without asking the server anything. It has what a
 * signed-in session needs at startup, and none of what only the server can say, such as how it signs people in.
 * Undefined when the config names the server some other way, such as by a domain to look up, or is not valid.
 * @param config - The app's config.
 */
export function provisionalServerConfig(config: IConfigOptions): ValidatedServerConfig | undefined {
    const wellKnown = config.default_server_config;
    const hsUrl = config.default_hs_url;
    // Configs that need a lookup, or that verifyServerConfig rejects, take the usual path.
    if (config.default_server_name || (hsUrl && wellKnown)) return undefined;

    const baseUrl = wellKnown ? wellKnown["m.homeserver"]?.base_url : hsUrl;
    const url = httpUrl(baseUrl);
    if (!baseUrl || !url) return undefined;
    const serverName = (wellKnown && wellKnown["m.homeserver"]?.server_name) || url.hostname;
    return {
        // Discovery drops a trailing slash from the base URL.
        hsUrl: baseUrl.replace(/\/+$/, ""),
        hsName: serverName,
        hsNameIsDifferent: url.hostname !== serverName,
        isUrl: (wellKnown ? wellKnown["m.identity_server"]?.base_url : config.default_is_url) ?? "",
        isDefault: true,
        isNameResolvable: true,
        warning: "",
    };
}
