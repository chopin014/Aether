/** Discord's answer when asked for a server template: its HTTP status and its JSON body, or null if it had none. */
export interface DiscordTemplateFetchResult {
    status: number;
    body: unknown;
}
