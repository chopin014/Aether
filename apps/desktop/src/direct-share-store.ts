import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { DirectShareBundle, DirectShareErrorCode, DirectShareFile } from "shared-types";

import { ByteRanges } from "./byte-ranges.js";

/** Bytes a single read or write may move; a piece is at most this big. */
export const MAX_IO_LENGTH = 16 * 1024 * 1024;
/** Files a shared folder may hold, so a mistaken pick of a home folder fails quickly instead of walking it all. */
export const MAX_FOLDER_FILES = 100_000;
/** Room left free on the disk after a download, so that it never fills the disk completely. */
export const FREE_SPACE_MARGIN = 64 * 1024 * 1024;
/** The suffix of a download's files until they are complete and checked. */
export const PARTIAL_SUFFIX = ".aetherpart";

const MAX_OPEN_FILES = 32;
/** How long a shared file's size and modification time are trusted before they are checked again. */
const STAT_TTL_MS = 2_000;

/** A failure the page understands; see {@link DirectShareErrorCode}. */
export class DirectShareError extends Error {
    public constructor(
        public readonly code: DirectShareErrorCode,
        detail?: string,
    ) {
        super(`direct-share:${code}${detail ? ` ${detail}` : ""}`);
    }
}

/** A file of a bundle as stored: where it is in the bundle's bytes, and for shared files, how it was when shared. */
interface StoredFile extends DirectShareFile {
    /** Where the file starts in the bundle's bytes. */
    start: number;
    /** For shared files: the modification time when it was shared, to notice edits. */
    mtimeMs?: number;
}

interface StoredBundle {
    id: string;
    role: "share" | "download";
    name: string;
    kind: "file" | "folder";
    size: number;
    files: StoredFile[];
    /**
     * For shared files, the shared file or folder. For downloads, the folder the download is saved in; its files are
     * under `<root>/<target><PARTIAL_SUFFIX>` until finished, then under `<root>/<target>`.
     */
    root: string;
    /** For downloads, the name it is saved as, which may differ from `name` when that was taken. */
    target?: string;
    complete: boolean;
    state: string | null;
}

/** Someone reading an unfinished download, held up at a byte that is not here yet. */
interface Reader {
    offset: number;
    /** Looks again whether it can go on. */
    look: () => void;
}

interface Registry {
    version: 1;
    bundles: StoredBundle[];
}

/** Windows refuses these as file names, with any extension. */
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * A name another person chose, made safe to create on any desktop system: no folder separators, characters Windows
 * refuses, control characters, trailing dots or spaces, or names with a special meaning.
 * @returns The safe name, or null when nothing usable is left.
 */
export function safeFileName(name: string): string | null {
    // eslint-disable-next-line no-control-regex -- control characters are exactly what has to be removed
    let safe = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "");
    if (safe === "" || safe === "." || safe === "..") return null;
    if (RESERVED_WINDOWS_NAMES.test(safe)) safe = `_${safe}`;
    if (safe.length > 200) {
        const ext = path.extname(safe).slice(0, 20);
        safe = safe.slice(0, 200 - ext.length) + ext;
    }
    return safe;
}

/**
 * A path inside a bundle that another person chose, made safe: each folder name is made safe, and a path that tries
 * to leave the bundle (such as "../x") is refused.
 * @returns The path with "/" between names, or null if it is not usable.
 */
export function safeRelativePath(relative: string): string | null {
    if (relative.length > 4096) return null;
    const parts = relative.split("/");
    const safe: string[] = [];
    for (const part of parts) {
        if (part === "" || part === "." || part === "..") return null;
        const name = safeFileName(part);
        if (name === null) return null;
        safe.push(name);
    }
    return safe.join("/");
}

/** Adds where each file starts in the bundle's bytes. */
function withStarts<T extends DirectShareFile>(files: T[]): Array<T & { start: number }> {
    let start = 0;
    return files.map((file) => {
        const placed = { ...file, start };
        start += file.size;
        return placed;
    });
}

/**
 * The files on this computer that the user shares directly with other people, and the downloads of files others
 * share: reading and writing them as one run of bytes per bundle, checking pieces, and remembering them across
 * restarts in a registry file.
 */
export class DirectShareStore {
    private bundles = new Map<string, StoredBundle>();
    private loaded: Promise<void> | undefined;
    private saving: Promise<void> = Promise.resolve();
    private saveQueued = false;
    /** Open files, most recently used last. */
    private readonly handles = new Map<string, Promise<fs.FileHandle>>();
    /** When each shared file was last found unchanged. */
    private readonly checkedAt = new Map<string, number>();
    /** Which bytes of each unfinished download are here, as far as known since the app started. */
    private readonly arrived = new Map<string, ByteRanges>();
    /** Who waits for bytes of each unfinished download, the last to start waiting first. */
    private readonly readers = new Map<string, Reader[]>();

    /**
     * @param registryPath - The file the registry is kept in.
     * @param downloadsDir - The folder downloads are saved in.
     * @param onWanted - Called with the bytes of an unfinished download that are waited for, the most wanted first.
     */
    public constructor(
        private readonly registryPath: string,
        private readonly downloadsDir: () => string,
        private readonly onWanted?: (id: string, offsets: number[]) => void,
    ) {}

    private load(): Promise<void> {
        this.loaded ??= (async (): Promise<void> => {
            try {
                const registry = JSON.parse(await fs.readFile(this.registryPath, "utf8")) as Registry;
                if (registry.version !== 1 || !Array.isArray(registry.bundles)) return;
                for (const bundle of registry.bundles) this.bundles.set(bundle.id, bundle);
            } catch {
                // No registry yet, or an unreadable one: start empty rather than refuse to share at all.
            }
        })();
        return this.loaded;
    }

    /** Writes the registry, replacing the file in one step so a crash never leaves half of it. */
    private save(): Promise<void> {
        if (this.saveQueued) return this.saving;
        this.saveQueued = true;
        this.saving = this.saving.then(async () => {
            this.saveQueued = false;
            const registry: Registry = { version: 1, bundles: [...this.bundles.values()] };
            const temporary = `${this.registryPath}.${process.pid}.tmp`;
            try {
                await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
                await fs.writeFile(temporary, JSON.stringify(registry));
                await fs.rename(temporary, this.registryPath);
            } catch (error) {
                console.warn("Could not save the direct share registry", error);
            }
        });
        return this.saving;
    }

    private async get(id: unknown): Promise<StoredBundle> {
        await this.load();
        const bundle = typeof id === "string" ? this.bundles.get(id) : undefined;
        if (!bundle) throw new DirectShareError("unknown");
        return bundle;
    }

    private static toPublic(bundle: StoredBundle): DirectShareBundle {
        const location =
            bundle.role === "share"
                ? bundle.root
                : path.join(bundle.root, bundle.complete ? bundle.target! : bundle.target! + PARTIAL_SUFFIX);
        return {
            id: bundle.id,
            role: bundle.role,
            name: bundle.name,
            kind: bundle.kind,
            size: bundle.size,
            files: bundle.files.map(({ path, size }) => ({ path, size })),
            location,
            complete: bundle.complete,
            state: bundle.state,
        };
    }

    public async list(): Promise<DirectShareBundle[]> {
        await this.load();
        return [...this.bundles.values()].map(DirectShareStore.toPublic);
    }

    /**
     * Shares a file or folder on this computer.
     * @param absolute - Its path, which the user chose.
     * @returns The bundle, or null if the path is neither a file nor a folder.
     */
    public async addPath(absolute: string): Promise<DirectShareBundle | null> {
        await this.load();
        const stat = await fs.stat(absolute).catch(() => null);
        if (!stat) return null;
        let files: StoredFile[];
        let kind: "file" | "folder";
        if (stat.isFile()) {
            kind = "file";
            files = withStarts([{ path: path.basename(absolute), size: stat.size, mtimeMs: stat.mtimeMs }]);
        } else if (stat.isDirectory()) {
            kind = "folder";
            files = withStarts(await DirectShareStore.walk(absolute));
        } else {
            return null;
        }
        // The same file shared twice is two shares, each with its own message, so it gets a new bundle each time.
        const bundle: StoredBundle = {
            id: randomUUID(),
            role: "share",
            name: path.basename(absolute),
            kind,
            size: files.reduce((total, file) => total + file.size, 0),
            files,
            root: absolute,
            complete: true,
            state: null,
        };
        this.bundles.set(bundle.id, bundle);
        await this.save();
        return DirectShareStore.toPublic(bundle);
    }

    /** Whether a path is a folder, a file, or neither. */
    public static async classify(absolute: string): Promise<"file" | "folder" | null> {
        const stat = await fs.stat(absolute).catch(() => null);
        if (stat?.isDirectory()) return "folder";
        if (stat?.isFile()) return "file";
        return null;
    }

    /**
     * Every regular file in a folder and the folders inside it, in a fixed order. Links are left out: one could lead
     * outside the folder the user chose.
     */
    private static async walk(root: string): Promise<Array<DirectShareFile & { mtimeMs: number }>> {
        const found: Array<DirectShareFile & { mtimeMs: number }> = [];
        const visit = async (relative: string): Promise<void> => {
            const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true });
            entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            for (const entry of entries) {
                const child = relative ? `${relative}/${entry.name}` : entry.name;
                if (entry.isDirectory()) {
                    await visit(child);
                } else if (entry.isFile()) {
                    if (found.length >= MAX_FOLDER_FILES) throw new DirectShareError("io", "too many files");
                    const stat = await fs.stat(path.join(root, child));
                    found.push({ path: child, size: stat.size, mtimeMs: stat.mtimeMs });
                }
            }
        };
        await visit("");
        return found;
    }

    /** Where a file of a bundle is on disk. */
    private static filePath(bundle: StoredBundle, file: StoredFile): string {
        if (bundle.role === "share") return bundle.kind === "file" ? bundle.root : path.join(bundle.root, file.path);
        const top = path.join(bundle.root, bundle.complete ? bundle.target! : bundle.target! + PARTIAL_SUFFIX);
        return bundle.kind === "file" ? top : path.join(top, file.path);
    }

    private handle(file: string, flags: "r" | "r+"): Promise<fs.FileHandle> {
        const key = `${flags}|${file}`;
        let handle = this.handles.get(key);
        if (handle) {
            this.handles.delete(key);
        } else {
            handle = fs.open(file, flags);
            // A failed open is not kept, so the next read tries again.
            handle.catch(() => this.handles.delete(key));
        }
        this.handles.set(key, handle);
        while (this.handles.size > MAX_OPEN_FILES) {
            const [oldest, closing] = this.handles.entries().next().value!;
            this.handles.delete(oldest);
            void closing.then((h) => h.close()).catch(() => {});
        }
        return handle;
    }

    /** Closes the open files of a bundle, before it is moved or deleted. */
    private async closeFiles(bundle: StoredBundle): Promise<void> {
        const paths = new Set(bundle.files.map((file) => DirectShareStore.filePath(bundle, file)));
        const closing: Promise<void>[] = [];
        for (const [key, handle] of this.handles) {
            if (paths.has(key.slice(key.indexOf("|") + 1))) {
                this.handles.delete(key);
                closing.push(handle.then((h) => h.close()).catch(() => {}));
            }
        }
        await Promise.all(closing);
    }

    /** Fails with "changed" if a shared file is no longer as it was when shared. */
    private async checkUnchanged(bundle: StoredBundle, file: StoredFile, now = Date.now()): Promise<void> {
        if (bundle.role !== "share") return;
        const at = DirectShareStore.filePath(bundle, file);
        if (now - (this.checkedAt.get(at) ?? 0) < STAT_TTL_MS) return;
        const stat = await fs.stat(at).catch(() => null);
        if (!stat || stat.size !== file.size || (file.mtimeMs !== undefined && stat.mtimeMs !== file.mtimeMs)) {
            throw new DirectShareError("changed");
        }
        this.checkedAt.set(at, now);
    }

    /** The files a range of the bundle's bytes covers, with the part of each it covers. */
    private static spans(
        bundle: StoredBundle,
        offset: number,
        length: number,
    ): Array<{ file: StoredFile; from: number; length: number; at: number }> {
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
            throw new DirectShareError("io", "bad range");
        }
        if (length > MAX_IO_LENGTH || offset + length > bundle.size) throw new DirectShareError("io", "bad range");
        const spans: Array<{ file: StoredFile; from: number; length: number; at: number }> = [];
        // Binary search for the first file that ends after the offset.
        let low = 0;
        let high = bundle.files.length - 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            const file = bundle.files[middle];
            if (file.start + file.size <= offset) low = middle + 1;
            else high = middle;
        }
        let at = 0;
        for (let i = low; i < bundle.files.length && at < length; i++) {
            const file = bundle.files[i];
            const from = Math.max(0, offset + at - file.start);
            const take = Math.min(file.size - from, length - at);
            if (take <= 0) continue;
            spans.push({ file, from, length: take, at });
            at += take;
        }
        return spans;
    }

    public async read(id: unknown, offset: number, length: number): Promise<Uint8Array> {
        const bundle = await this.get(id);
        const out = new Uint8Array(length);
        for (const span of DirectShareStore.spans(bundle, offset, length)) {
            await this.checkUnchanged(bundle, span.file);
            const file = DirectShareStore.filePath(bundle, span.file);
            try {
                const handle = await this.handle(file, "r");
                let done = 0;
                while (done < span.length) {
                    const { bytesRead } = await handle.read(out, span.at + done, span.length - done, span.from + done);
                    if (bytesRead === 0) throw new DirectShareError("changed");
                    done += bytesRead;
                }
            } catch (error) {
                if (error instanceof DirectShareError) throw error;
                throw new DirectShareError(bundle.role === "share" ? "changed" : "io", String(error));
            }
        }
        return out;
    }

    /**
     * The SHA-256 of each piece, read from disk.
     * @param onProgress - Called with the bytes read so far.
     */
    private async pieceHashes(
        bundle: StoredBundle,
        pieceSize: number,
        onPiece: (index: number, digest: Buffer) => void,
        onProgress?: (done: number) => void,
    ): Promise<void> {
        if (!Number.isSafeInteger(pieceSize) || pieceSize <= 0 || pieceSize > MAX_IO_LENGTH) {
            throw new DirectShareError("io", "bad piece size");
        }
        const count = Math.ceil(bundle.size / pieceSize);
        for (let index = 0; index < count; index++) {
            const offset = index * pieceSize;
            const piece = await this.read(bundle.id, offset, Math.min(pieceSize, bundle.size - offset));
            onPiece(index, createHash("sha256").update(piece).digest());
            onProgress?.(offset + piece.length);
        }
    }

    /** The SHA-256 of each piece of a shared bundle, one after another. */
    public async hash(id: unknown, pieceSize: number, onProgress?: (done: number) => void): Promise<Uint8Array> {
        const bundle = await this.get(id);
        if (bundle.role !== "share") throw new DirectShareError("unknown");
        // The files are checked against how they were when shared before every read, so a file edited while being
        // hashed fails with "changed" rather than giving hashes that match neither version.
        this.checkedAt.clear();
        const hashes = new Uint8Array(Math.ceil(bundle.size / pieceSize) * 32);
        await this.pieceHashes(bundle, pieceSize, (index, digest) => hashes.set(digest, index * 32), onProgress);
        return hashes;
    }

    /**
     * The name in `dir` closest to `name` that is free, adding " (2)", " (3)"… before the extension.
     * @param own - The download choosing a name again, whose own name and temporary files do not count as taken.
     */
    private async freeName(dir: string, name: string, kind: "file" | "folder", own?: StoredBundle): Promise<string> {
        const taken = new Set(
            [...this.bundles.values()]
                .filter((b) => b.role === "download" && b !== own && b.root === dir)
                .map((b) => b.target!.toLowerCase()),
        );
        const ext = kind === "file" ? path.extname(name) : "";
        const stem = name.slice(0, name.length - ext.length);
        // Like browsers: "name", then "name (1)", "name (2)" and so on.
        for (let n = 0; ; n++) {
            const candidate = n === 0 ? name : `${stem} (${n})${ext}`;
            if (taken.has(candidate.toLowerCase())) continue;
            const exists = await Promise.all([
                fs.stat(path.join(dir, candidate)).then(
                    () => true,
                    () => false,
                ),
                candidate === own?.target
                    ? false
                    : fs.stat(path.join(dir, candidate + PARTIAL_SUFFIX)).then(
                          () => true,
                          () => false,
                      ),
            ]);
            if (!exists[0] && !exists[1]) return candidate;
        }
    }

    /** Bytes free on the disk downloads go to; the Downloads folder itself may not exist yet. */
    public async freeSpace(): Promise<number | null> {
        let at = this.downloadsDir();
        for (;;) {
            try {
                const stats = await fs.statfs(at);
                return stats.bavail * stats.bsize;
            } catch {
                const parent = path.dirname(at);
                if (parent === at) return null;
                at = parent;
            }
        }
    }

    /**
     * Makes room for a download in the Downloads folder: every file, empty and at its full size, under a temporary
     * name until the download is finished.
     */
    public async createDownload(
        name: string,
        kind: "file" | "folder",
        files: DirectShareFile[],
    ): Promise<DirectShareBundle> {
        await this.load();
        const safeName = safeFileName(typeof name === "string" ? name : "");
        if (!safeName || (kind !== "file" && kind !== "folder") || !Array.isArray(files) || files.length === 0) {
            throw new DirectShareError("io", "bad download");
        }
        if (kind === "file" && files.length !== 1) throw new DirectShareError("io", "bad download");
        const seen = new Set<string>();
        const safeFiles: DirectShareFile[] = [];
        for (const file of files) {
            const relative = kind === "file" ? safeName : safeRelativePath(String(file?.path));
            if (!relative || !Number.isSafeInteger(file.size) || file.size < 0) {
                throw new DirectShareError("io", "bad file");
            }
            // Two paths that differ only by case would be one file on Windows and macOS.
            const key = relative.toLowerCase();
            if (seen.has(key)) throw new DirectShareError("io", "duplicate file");
            seen.add(key);
            safeFiles.push({ path: relative, size: file.size });
        }
        // A folder's path must not also be a file's: "a" and "a/b".
        for (const key of seen) {
            const parts = key.split("/");
            for (let i = 1; i < parts.length; i++) {
                if (seen.has(parts.slice(0, i).join("/"))) throw new DirectShareError("io", "duplicate file");
            }
        }
        const size = safeFiles.reduce((total, file) => total + file.size, 0);
        const free = await this.freeSpace();
        if (free !== null && size + FREE_SPACE_MARGIN > free) throw new DirectShareError("no_space");

        const root = this.downloadsDir();
        await fs.mkdir(root, { recursive: true });
        const bundle: StoredBundle = {
            id: randomUUID(),
            role: "download",
            name: safeName,
            kind,
            size,
            files: withStarts(safeFiles),
            root,
            target: await this.freeName(root, safeName, kind),
            complete: false,
            state: null,
        };
        // Reserved before anything is created, so a second download of the same name picks another one.
        this.bundles.set(bundle.id, bundle);
        try {
            for (const file of bundle.files) {
                const at = DirectShareStore.filePath(bundle, file);
                await fs.mkdir(path.dirname(at), { recursive: true });
                const handle = await fs.open(at, "w");
                try {
                    // Sized up front, without writing anything yet: on most disks this takes no space until written.
                    await handle.truncate(file.size);
                } finally {
                    await handle.close();
                }
            }
        } catch (error) {
            this.bundles.delete(bundle.id);
            await this.deletePartial(bundle);
            throw new DirectShareError(
                (error as NodeJS.ErrnoException).code === "ENOSPC" ? "no_space" : "io",
                String(error),
            );
        }
        await this.save();
        return DirectShareStore.toPublic(bundle);
    }

    public async write(id: unknown, offset: number, data: Uint8Array): Promise<void> {
        const bundle = await this.get(id);
        if (bundle.role !== "download" || bundle.complete) throw new DirectShareError("unknown");
        if (!(data instanceof Uint8Array)) throw new DirectShareError("io", "bad data");
        for (const span of DirectShareStore.spans(bundle, offset, data.length)) {
            try {
                const handle = await this.handle(DirectShareStore.filePath(bundle, span.file), "r+");
                let done = 0;
                while (done < span.length) {
                    const { bytesWritten } = await handle.write(
                        data,
                        span.at + done,
                        span.length - done,
                        span.from + done,
                    );
                    done += bytesWritten;
                }
            } catch (error) {
                throw new DirectShareError(
                    (error as NodeJS.ErrnoException).code === "ENOSPC" ? "no_space" : "io",
                    String(error),
                );
            }
        }
        this.arrivedOf(bundle).add(offset, offset + data.length);
        this.wakeReaders(bundle.id);
    }

    private arrivedOf(bundle: StoredBundle): ByteRanges {
        let arrived = this.arrived.get(bundle.id);
        if (!arrived) this.arrived.set(bundle.id, (arrived = new ByteRanges()));
        return arrived;
    }

    private wakeReaders(id: string): void {
        for (const reader of Array.from(this.readers.get(id) ?? [])) reader.look();
    }

    /**
     * Says which pieces of an unfinished download are here, for one that goes on after a restart.
     * @param pieces - One bit per piece, the first one highest.
     */
    public async setPieces(id: unknown, pieceSize: number, pieces: Uint8Array): Promise<void> {
        const bundle = await this.get(id);
        if (bundle.role !== "download" || bundle.complete) throw new DirectShareError("unknown");
        if (!Number.isSafeInteger(pieceSize) || pieceSize <= 0 || !(pieces instanceof Uint8Array)) {
            throw new DirectShareError("io", "bad pieces");
        }
        const arrived = this.arrivedOf(bundle);
        const count = Math.min(Math.ceil(bundle.size / pieceSize), pieces.length * 8);
        const has = (index: number): boolean => index < count && (pieces[index >> 3] & (0x80 >> (index & 7))) !== 0;
        for (let index = 0; index < count; index++) {
            if (!has(index)) continue;
            const first = index;
            while (has(index + 1)) index++;
            arrived.add(first * pieceSize, Math.min(bundle.size, (index + 1) * pieceSize));
        }
        this.wakeReaders(bundle.id);
    }

    /**
     * Waits until a byte of a bundle is here.
     * @returns How many bytes can be read from there on without waiting.
     * @throws When the wait is given up, or the bundle is forgotten meanwhile.
     */
    public async waitForBytes(id: string, offset: number, signal: AbortSignal): Promise<number> {
        const bundle = await this.get(id);
        const here = (): number =>
            bundle.complete ? bundle.size - offset : (this.arrived.get(id)?.lengthFrom(offset) ?? 0);
        if (here() > 0) return here();
        return new Promise((resolve, reject) => {
            const leave = (): void => {
                const others = (this.readers.get(id) ?? []).filter((other) => other !== reader);
                if (others.length > 0) this.readers.set(id, others);
                else this.readers.delete(id);
                signal.removeEventListener("abort", reader.look);
            };
            const reader: Reader = {
                offset,
                look: () => {
                    const length = here();
                    const over = signal.aborted || !this.bundles.has(id);
                    if (length === 0 && !over) return;
                    leave();
                    if (over) reject(new DirectShareError("unknown"));
                    else resolve(length);
                },
            };
            const readers = [reader, ...(this.readers.get(id) ?? [])];
            this.readers.set(id, readers);
            signal.addEventListener("abort", reader.look);
            if (signal.aborted) reader.look();
            else this.onWanted?.(id, [...new Set(readers.map((each) => each.offset))]);
        });
    }

    /** The pieces of a download whose bytes on disk do not match their SHA-256. */
    public async verify(id: unknown, pieceSize: number, hashes: Uint8Array): Promise<number[]> {
        const bundle = await this.get(id);
        if (bundle.role !== "download") throw new DirectShareError("unknown");
        if (!(hashes instanceof Uint8Array) || hashes.length !== Math.ceil(bundle.size / pieceSize) * 32) {
            throw new DirectShareError("io", "bad hashes");
        }
        const bad: number[] = [];
        await this.pieceHashes(bundle, pieceSize, (index, digest) => {
            if (!digest.equals(hashes.subarray(index * 32, index * 32 + 32))) bad.push(index);
        });
        for (const index of bad) this.arrived.get(bundle.id)?.remove(index * pieceSize, (index + 1) * pieceSize);
        return bad;
    }

    /** Gives a finished download its final name. */
    public async finish(id: unknown): Promise<DirectShareBundle> {
        const bundle = await this.get(id);
        if (bundle.role !== "download") throw new DirectShareError("unknown");
        if (bundle.complete) return DirectShareStore.toPublic(bundle);
        await this.closeFiles(bundle);
        const partial = path.join(bundle.root, bundle.target! + PARTIAL_SUFFIX);
        // Something may have taken the name while downloading.
        const target = await this.freeName(bundle.root, bundle.name, bundle.kind, bundle);
        try {
            await fs.rename(partial, path.join(bundle.root, target));
        } catch (error) {
            throw new DirectShareError("io", String(error));
        }
        bundle.target = target;
        bundle.complete = true;
        this.arrived.delete(bundle.id);
        this.wakeReaders(bundle.id);
        await this.save();
        return DirectShareStore.toPublic(bundle);
    }

    public async setState(id: unknown, state: string): Promise<void> {
        const bundle = await this.get(id);
        if (typeof state !== "string" || state.length > 1024 * 1024) throw new DirectShareError("io", "bad state");
        bundle.state = state;
        await this.save();
    }

    private async deletePartial(bundle: StoredBundle): Promise<void> {
        if (bundle.role !== "download" || bundle.complete) return;
        await fs.rm(path.join(bundle.root, bundle.target! + PARTIAL_SUFFIX), { recursive: true, force: true });
    }

    public async remove(id: unknown): Promise<void> {
        const bundle = await this.get(id);
        this.bundles.delete(bundle.id);
        this.arrived.delete(bundle.id);
        this.wakeReaders(bundle.id);
        await this.closeFiles(bundle);
        await this.deletePartial(bundle).catch(() => {});
        await this.save();
    }

    /**
     * A single file, to play it in the app; one still being downloaded can be read as it comes, see
     * {@link waitForBytes}. Fails for folders, and for a shared file that changed since.
     */
    public async playable(id: unknown): Promise<{ name: string; size: number }> {
        const bundle = await this.get(id);
        if (bundle.kind !== "file") throw new DirectShareError("unknown");
        await this.checkUnchanged(bundle, bundle.files[0]);
        return { name: bundle.files[0].path, size: bundle.size };
    }

    /** The path to reveal in the file manager, or to open, for a bundle. */
    public async pathOf(id: unknown): Promise<string> {
        return DirectShareStore.toPublic(await this.get(id)).location;
    }
}
