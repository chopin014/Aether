/** What is wanted from an address: a page to read, a picture, or the answer of a site's preview service. */
export type LinkPreviewFetchKind = "page" | "image" | "json";

/** What a site answered to the desktop host. */
export interface LinkPreviewFetchResult {
    /** The HTTP status. Anything but a success has no body. */
    status: number;
    /** The address that answered, after any redirects. */
    url: string;
    /** The `Content-Type`, as it was sent. */
    contentType: string;
    /**
     * What was sent, already uncompressed. A page can be cut short, as what describes it comes first. Empty for files
     * that are neither pages nor pictures.
     */
    body: Uint8Array;
}
