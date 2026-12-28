import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { type LinkPreview } from "./LinkPreview";

const logger = rootLogger.getChild("LinkPreviewCache");

const STORAGE_KEY = "aether_link_previews";
const VERSION = 1;
/** Previews kept between runs: about 100 KB, read once. */
const MAX_STORED = 200;
/** Previews kept while the app runs. */
const MAX_REMEMBERED = 500;
const SAVE_DELAY_MS = 2000;
/** Homeservers drop a preview's picture after a few days, so an older preview is shown and asked for again. */
const FRESH_MS = 12 * 60 * 60 * 1000;
/** How long a page without a preview is left alone. */
const NONE_MS = 6 * 60 * 60 * 1000;

interface Entry {
    /** Null for a page that has none. */
    preview: LinkPreview | null;
    at: number;
    stored: boolean;
}

/** What the cache knows about a link. */
export interface CachedLinkPreview {
    /** Null for a page that has none. */
    preview: LinkPreview | null;
    /** Whether it is time to ask again, while showing this. */
    stale: boolean;
}

/**
 * The previews seen before, so that a message is as tall as it will stay the first time it is drawn. It answers at
 * once, also right after the app starts, which is why it is in local storage. That is cleared when signing out.
 *
 * Links from encrypted conversations are only remembered while the app runs.
 */
export class LinkPreviewCache {
    private static internalInstance?: LinkPreviewCache;

    public static get instance(): LinkPreviewCache {
        return (this.internalInstance ??= new LinkPreviewCache());
    }

    /**
     * What modules answered, by message and link, as their previews can depend on the message. Only while the app
     * runs.
     */
    public readonly fromModules = new Map<string, LinkPreview | null>();
    /** Oldest first. */
    private entries?: Map<string, Entry>;
    private saveTimer?: ReturnType<typeof setTimeout>;

    public constructor(private readonly storage: Storage = globalThis.localStorage) {}

    public get(url: string): CachedLinkPreview | undefined {
        const entries = this.load();
        const entry = entries.get(url);
        if (!entry) return undefined;
        const age = Date.now() - entry.at;
        if (!entry.preview && age > NONE_MS) {
            entries.delete(url);
            return undefined;
        }
        // Used again, so it is the last to go.
        entries.delete(url);
        entries.set(url, entry);
        return { preview: entry.preview, stale: !!entry.preview && age > FRESH_MS };
    }

    /**
     * @param store - Whether it may be written to disk, which is not for links from encrypted conversations.
     */
    public set(url: string, preview: LinkPreview | null, store: boolean): void {
        const entries = this.load();
        // A picture that was made here is only there while the app runs.
        const stored = store && !preview?.image?.blob;
        entries.delete(url);
        entries.set(url, { preview, at: Date.now(), stored });
        for (const oldest of entries.keys()) {
            if (entries.size <= MAX_REMEMBERED) break;
            entries.delete(oldest);
        }
        if (stored) this.saveTimer ??= setTimeout(this.save, SAVE_DELAY_MS);
    }

    /** Forgets everything, as when signing out. */
    public clear(): void {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
        this.entries = new Map();
        this.fromModules.clear();
        this.storage.removeItem(STORAGE_KEY);
    }

    private load(): Map<string, Entry> {
        if (this.entries) return this.entries;
        this.entries = new Map();
        try {
            const saved = JSON.parse(this.storage.getItem(STORAGE_KEY) ?? "null");
            if (saved?.version === VERSION) {
                for (const [url, at, preview] of saved.previews) this.entries.set(url, { preview, at, stored: true });
            }
        } catch (e) {
            logger.warn("Could not read the saved previews", e);
        }
        return this.entries;
    }

    private save = (): void => {
        this.saveTimer = undefined;
        const previews = [...this.load()]
            .filter(([, entry]) => entry.stored)
            .slice(-MAX_STORED)
            .map(([url, { at, preview }]) => [url, at, preview]);
        try {
            this.storage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, previews }));
        } catch (e) {
            // Full storage only means that they are asked for again next time.
            logger.warn("Could not save the previews", e);
        }
    };
}
