/**
 * Saves IndexedDB databases to JSON and loads them back, so a test can open a store that an older library version
 * wrote. Values keep their types: byte arrays and other non-JSON values are written as tagged objects.
 */

/** One object store of a dumped database. */
interface StoreDump {
    name: string;
    keyPath: string | string[] | null;
    autoIncrement: boolean;
    indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[];
    /** `[key, value]` pairs, both encoded with {@link encodeValue}. */
    records: [unknown, unknown][];
}

/** One dumped database. */
interface DatabaseDump {
    name: string;
    version: number;
    stores: StoreDump[];
}

/** The databases written by {@link dumpIndexedDb}. */
export interface IndexedDbDump {
    databases: DatabaseDump[];
}

function toBase64(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64");
}

function fromBase64(text: string): Uint8Array {
    return new Uint8Array(Buffer.from(text, "base64"));
}

function encodeValue(value: unknown): unknown {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : { $number: String(value) };
    if (value === undefined) return { $undefined: true };
    if (typeof value === "bigint") return { $bigint: value.toString() };
    if (value instanceof Uint8Array) return { $bytes: toBase64(value) };
    if (value instanceof ArrayBuffer) return { $buffer: toBase64(new Uint8Array(value)) };
    if (Array.isArray(value)) return value.map(encodeValue);
    if (value instanceof Map) return { $map: [...value].map(([k, v]) => [encodeValue(k), encodeValue(v)]) };
    if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            // Tagged values start with `$`, so a real key starting with `$` could not be told apart from one.
            if (key.startsWith("$")) throw new Error(`Cannot dump an object key starting with $: ${key}`);
            out[key] = encodeValue(entry);
        }
        return out;
    }
    throw new Error(`Cannot dump a value of type ${Object.prototype.toString.call(value)}`);
}

function decodeValue(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(decodeValue);
    const tagged = value as Record<string, unknown>;
    if ("$number" in tagged) return Number(tagged.$number);
    if ("$undefined" in tagged) return undefined;
    if ("$bigint" in tagged) return BigInt(tagged.$bigint as string);
    if ("$bytes" in tagged) return fromBase64(tagged.$bytes as string);
    if ("$buffer" in tagged) return fromBase64(tagged.$buffer as string).buffer;
    if ("$map" in tagged) {
        return new Map((tagged.$map as [unknown, unknown][]).map(([k, v]) => [decodeValue(k), decodeValue(v)]));
    }
    return Object.fromEntries(Object.entries(tagged).map(([key, entry]) => [key, decodeValue(entry)]));
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = (): void => resolve(request.result);
        request.onerror = (): void => reject(request.error);
    });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = (): void => resolve();
        transaction.onerror = (): void => reject(transaction.error);
        transaction.onabort = (): void => reject(transaction.error);
    });
}

async function dumpStore(db: IDBDatabase, name: string): Promise<StoreDump> {
    const transaction = db.transaction(name, "readonly");
    const store = transaction.objectStore(name);
    const indexes = [...store.indexNames].map((indexName) => {
        const index = store.index(indexName);
        return { name: index.name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
    });
    const records: [unknown, unknown][] = [];
    await new Promise<void>((resolve, reject) => {
        const cursorRequest = store.openCursor();
        cursorRequest.onerror = (): void => reject(cursorRequest.error);
        cursorRequest.onsuccess = (): void => {
            const cursor = cursorRequest.result;
            if (!cursor) return resolve();
            records.push([encodeValue(cursor.primaryKey), encodeValue(cursor.value)]);
            cursor.continue();
        };
    });
    await transactionDone(transaction);
    return { name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, records };
}

/**
 * Dumps every database whose name starts with `prefix`.
 */
export async function dumpIndexedDb(prefix: string): Promise<IndexedDbDump> {
    const databases: DatabaseDump[] = [];
    const names = (await indexedDB.databases()).map((info) => info.name).filter((name) => name?.startsWith(prefix));
    for (const name of (names as string[]).sort()) {
        const db = await requestResult(indexedDB.open(name));
        const stores: StoreDump[] = [];
        for (const storeName of [...db.objectStoreNames].sort()) stores.push(await dumpStore(db, storeName));
        databases.push({ name, version: db.version, stores });
        db.close();
    }
    return { databases };
}

/**
 * Recreates the databases in `dump`, replacing any database of the same name.
 */
export async function restoreIndexedDb(dump: IndexedDbDump): Promise<void> {
    for (const database of dump.databases) {
        await requestResult(indexedDB.deleteDatabase(database.name));
        const request = indexedDB.open(database.name, database.version);
        request.onupgradeneeded = (): void => {
            for (const store of database.stores) {
                const created = request.result.createObjectStore(store.name, {
                    keyPath: store.keyPath,
                    autoIncrement: store.autoIncrement,
                });
                for (const index of store.indexes) {
                    created.createIndex(index.name, index.keyPath, {
                        unique: index.unique,
                        multiEntry: index.multiEntry,
                    });
                }
            }
        };
        const db = await requestResult(request);
        const storeNames = database.stores.map((store) => store.name);
        if (storeNames.length > 0) {
            const transaction = db.transaction(storeNames, "readwrite");
            for (const store of database.stores) {
                const objectStore = transaction.objectStore(store.name);
                for (const [key, value] of store.records) {
                    // A store with a key path reads the key from the value; passing it as well is an error.
                    if (store.keyPath === null) objectStore.put(decodeValue(value), decodeValue(key) as IDBValidKey);
                    else objectStore.put(decodeValue(value));
                }
            }
            await transactionDone(transaction);
        }
        db.close();
    }
}
