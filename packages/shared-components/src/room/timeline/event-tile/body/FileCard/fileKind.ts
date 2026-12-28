/** What a file is, as far as its icon tells. */
export type FileKind = "table" | "text" | "code" | "video" | "audio" | "image" | "document" | "archive" | "other";

const EXTENSIONS: Record<Exclude<FileKind, "other">, string> = {
    table: "csv tsv xls xlsx xlsm ods numbers parquet",
    text: "txt md rtf log nfo srt vtt tex epub",
    code: "ts tsx js jsx mjs cjs json jsonc json5 yaml yml toml xml html htm css scss pcss py rb go rs java kt c h cc cpp hpp cs php swift lua sh bash zsh fish ps1 bat sql graphql ini cfg conf env diff patch vue svelte ipynb",
    video: "mp4 mov mkv webm avi m4v mpg mpeg wmv flv 3gp",
    audio: "mp3 wav flac ogg opus m4a aac aiff aif wma mid midi",
    image: "png jpg jpeg gif webp avif heic heif bmp tif tiff svg ico psd ai xcf raw dng cr2 nef fig sketch",
    document: "pdf doc docx odt pages ppt pptx odp key",
    archive: "zip rar 7z tar gz tgz xz bz2 zst mrpack jar iso dmg apk aab deb rpm cab pak",
};

const KINDS = new Map<string, FileKind>(
    Object.entries(EXTENSIONS).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind as FileKind])),
);

/** A file name's extension in lower case, or an empty string when it has none that reads as one. */
export function fileExtension(name: string): string {
    return /[^.]\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "";
}

/**
 * What a file is, by its extension, or by its type when the extension says nothing.
 * @param name - The file's name.
 * @param mimetype - Its MIME type, if known.
 */
export function fileKind(name: string, mimetype?: string): FileKind {
    const kind = KINDS.get(fileExtension(name));
    if (kind) return kind;
    const major = mimetype?.split("/")[0];
    if (major === "video" || major === "audio" || major === "image" || major === "text") return major;
    return "other";
}
