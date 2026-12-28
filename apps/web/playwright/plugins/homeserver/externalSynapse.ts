/** A Synapse that is already running, which the tests use instead of starting one in a container. */
export interface ExternalSynapse {
    /** Where the client-server API is served, such as `http://localhost:8008`. */
    baseUrl: string;
    /** The server's `registration_shared_secret`, with which test users are registered. */
    registrationSharedSecret: string;
}

/**
 * Read `AETHER_EXTERNAL_SYNAPSE`, given as `<base url>|<registration shared secret>`. Undefined when it is unset or
 * empty; an error when it is set but cannot be used, so a typo never falls back to starting containers.
 */
export function parseExternalSynapse(value: string | undefined): ExternalSynapse | undefined {
    if (!value) return undefined;
    const separator = value.indexOf("|");
    const baseUrl = separator < 0 ? value : value.slice(0, separator);
    const registrationSharedSecret = separator < 0 ? "" : value.slice(separator + 1);
    if (!/^https?:\/\/[^/]+$/.test(baseUrl.replace(/\/+$/, "")) || !registrationSharedSecret) {
        throw new Error('AETHER_EXTERNAL_SYNAPSE must be "<base url>|<registration shared secret>"');
    }
    return { baseUrl: baseUrl.replace(/\/+$/, ""), registrationSharedSecret };
}

/**
 * The Synapse named by `AETHER_EXTERNAL_SYNAPSE`, if any. With it set, the tests start no homeserver, LiveKit or other
 * container and no Docker network: see docs/playwright.md.
 */
export const externalSynapse = parseExternalSynapse(process.env.AETHER_EXTERNAL_SYNAPSE);
