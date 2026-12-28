// The page side of this API takes the File objects the user dropped or picked.
/// <reference lib="dom" />

/** One file of a bundle, by its path inside the bundle ("/" between folders) and its size in bytes. */
export interface DirectShareFile {
    path: string;
    size: number;
}

/**
 * Files on this computer that are shared directly with other people, or that are being downloaded from them. The
 * files of a bundle are read and written as one run of bytes, in order, so that pieces may span files.
 */
export interface DirectShareBundle {
    /** Chosen by the desktop host; stable across restarts. */
    id: string;
    /** Whether this computer shares the files, or downloads them. */
    role: "share" | "download";
    /** The file's name, or the folder's. */
    name: string;
    /** A single file, or a folder of files. */
    kind: "file" | "folder";
    /** The sum of the files' sizes. */
    size: number;
    files: DirectShareFile[];
    /** Where the files are, or will be once downloaded, for showing to the user. */
    location: string;
    /** Whether a download has been checked and moved to its final place. Always true for shared files. */
    complete: boolean;
    /** The page's own state about the bundle, kept by the host so it outlives a restart. */
    state: string | null;
}

/**
 * Why a call failed, as the start of the error's message: "direct-share:<code>".
 * - changed: a shared file was edited, moved or deleted since it was shared.
 * - no_space: the disk does not have room for the download.
 * - unknown: the bundle does not exist (any more).
 * - io: reading or writing failed otherwise.
 */
export type DirectShareErrorCode = "changed" | "no_space" | "unknown" | "io";

/** The desktop host's access to the files people share directly, without going through their homeserver. */
export interface DirectShareApi {
    /**
     * Shares files the user dropped or picked. A dropped folder becomes a folder bundle. The paths are taken from the
     * File objects themselves, so the page can only share what the user gave it. Null for a File with no file on
     * disk behind it, such as one the page made.
     */
    addFiles: (files: File[]) => Promise<Array<DirectShareBundle | null>>;
    /** Whether each File is a folder the user dropped; null when it has no file on disk behind it. */
    classify: (files: File[]) => Promise<Array<"file" | "folder" | null>>;
    /** Asks the user for a folder to share. Null if they cancel. */
    pickFolder: () => Promise<DirectShareBundle | null>;
    /** The SHA-256 of each piece of a shared bundle, one after another. Progress is reported to onHashProgress. */
    hash: (id: string, pieceSize: number) => Promise<Uint8Array>;
    /** Reports how many bytes of a bundle {@link hash} has read so far. */
    onHashProgress: (listener: (id: string, done: number) => void) => () => void;
    /** Reads bytes of a bundle, from its first file's start. */
    read: (id: string, offset: number, length: number) => Promise<Uint8Array>;
    /**
     * Makes room in the Downloads folder for a download: empty files under a temporary name, with the name made unique
     * if it is taken. Fails with no_space when the disk is too full.
     */
    createDownload: (name: string, kind: "file" | "folder", files: DirectShareFile[]) => Promise<DirectShareBundle>;
    write: (id: string, offset: number, data: Uint8Array) => Promise<void>;
    /** Reads a finished download back from disk and returns the pieces whose SHA-256 does not match. */
    verify: (id: string, pieceSize: number, hashes: Uint8Array) => Promise<number[]>;
    /** Moves a verified download to its final name. */
    finish: (id: string) => Promise<DirectShareBundle>;
    setState: (id: string, state: string) => Promise<void>;
    list: () => Promise<DirectShareBundle[]>;
    /** Forgets a bundle; for an unfinished download, also deletes what was downloaded. */
    remove: (id: string) => Promise<void>;
    showInFolder: (id: string) => Promise<void>;
    open: (id: string) => Promise<void>;
    /** Bytes free where downloads go, or null if unknown. */
    freeSpace: () => Promise<number | null>;
    /**
     * Keeps the computer from falling asleep for the next minute or so, while files are moving; the screen may still
     * turn off. Call it again while they still are. Missing in older versions of the desktop app.
     */
    keepAwake?: () => Promise<void>;
    /**
     * Where a video element can play a bundle from, if it is a single video file. One that is still being downloaded
     * plays as it comes where there is {@link onWanted}, and only once it is all here where there is not. Missing in
     * older versions of the desktop app.
     */
    mediaUrl?: (id: string) => string;
    /**
     * Says which pieces of an unfinished download are here, one bit per piece, when it goes on after a restart; those
     * written since are known. Missing in older versions of the desktop app.
     */
    setPieces?: (id: string, pieceSize: number, pieces: Uint8Array) => Promise<void>;
    /**
     * Reports the bytes of an unfinished download that a video is held up at, by where they are in the bundle, the most
     * wanted first. Missing in older versions of the desktop app.
     */
    onWanted?: (listener: (id: string, offsets: number[]) => void) => () => void;
}
