/** A homeserver request the renderer hands to the desktop app's main process. */
export interface HomeserverFetchRequest {
    /** Names the request for {@link HomeserverFetchApi.abort}, unique per window. */
    id: string;
    url: string;
    method: string;
    headers: [string, string][];
    body?: string;
}

/** The answer to a {@link HomeserverFetchRequest}. */
export interface HomeserverFetchResponse {
    status: number;
    statusText: string;
    headers: [string, string][];
    body: ArrayBuffer | null;
    /** The request was aborted before it was answered. */
    aborted?: boolean;
}

/**
 * Sends homeserver requests from the desktop app's main process, which asks the server's CORS permission once per
 * origin rather than before nearly every request.
 */
export interface HomeserverFetchApi {
    fetch(request: HomeserverFetchRequest): Promise<HomeserverFetchResponse>;
    abort(id: string): void;
}
