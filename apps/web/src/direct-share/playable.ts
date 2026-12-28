import { type DirectShareInfo } from "./content";

/** The extensions that the desktop app serves as video; it goes by them too. */
const VIDEO_NAME = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;

/** Whether a share is a single video that the app can try to play. */
export function isPlayable(info: Pick<DirectShareInfo, "kind" | "name">): boolean {
    return info.kind === "file" && VIDEO_NAME.test(info.name);
}
