import { forgetDevicePreviews } from "./devicePreview";
import { LinkPictures } from "./LinkPictures";
import { LinkPreviewCache } from "./LinkPreviewCache";

/** Forgets every link and preview that was seen, so that nothing of one account is there for the next. */
export function forgetLinkPreviews(): void {
    LinkPreviewCache.instance.clear();
    LinkPictures.instance.clear();
    forgetDevicePreviews();
}
