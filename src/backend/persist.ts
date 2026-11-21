import type { CowMemoryDB, Stored } from './memory-db';

/**
 * Where the Sandbox is kept: saved in this browser, in memory only because storage won't open, or
 * in memory because the last write failed, for lack of space (`full`) or otherwise.
 */
export type StorageState = 'saved' | 'memory' | 'full' | 'failed';

/**
 * What a staged project seeds from: an archive, nothing (`empty`), else the blank template.
 */
export type SeedOptions = {
    name?: string;
    description?: string;
    private?: boolean;
    empty?: boolean;
    archive?: ArrayBuffer;
};

/**
 * What the worker keeps beside the documents and files: its counters, timestamps and project.
 */
export type AppState = Record<string, unknown>;

/**
 * Each asset's file fields (`part`, `thumbs`, `variants`), by asset id.
 */
export type Files = Map<number, Record<string, unknown>>;

/**
 * A stored Sandbox, as read back on start.
 */
export type Loaded = { docs: [string, string, Stored][]; files: Files; app: AppState };

type Meta = { format: number; seeded: boolean; changed: boolean; seed?: SeedOptions; app?: AppState };

// a Set-aside Sandbox is a copy under this prefix, named by when it was set aside
const NAME = 'local-backend';
const ASIDE = `${NAME}-aside-`;

// the database layout, which a new store or key bumps; the stored format inside it is FORMAT
const VERSION = 1;
const STORES = ['docs', 'files', 'meta'];

// the shape of what the stores hold. a stored Sandbox of another format is set aside, never read
const FORMAT = 1;

const META = 'sandbox';

// the documents a user edits, as opposed to the per-user state a page writes as it loads
const WORK = new Set(['scenes', 'assets', 'documents']);

// held for the worker's life, so a second worker can't open the store until this one is gone
const LOCK = NAME;

let idb: IDBDatabase | null = null;
let mem: CowMemoryDB;
let app: () => AppState;
let files: () => Iterable<[number, Record<string, unknown>]>;
let spill: (ids: number[]) => void;

let state: StorageState = 'memory';
let aside = false;
let changed = false;
let ready = false;

// something kept in memory only for lack of space, though every other change is stored
let held = false;

let busy = false;
let again = false;

// documents written since the last flush, by `<collection>/<id>`
const dirty = new Map<string, [string, string]>();

// the file field values last stored, by `<id>/<field>`, compared by reference
const written = new Map<string, { key: [number, string]; value: unknown }>();

// the meta last stored, so a flush with nothing new skips its write
let stored = '';

const listeners: (() => void)[] = [];

const notify = () => listeners.forEach((fn) => fn());

const setState = (next: StorageState) => {
    if (next !== state) {
        state = next;
        notify();
    }
};

const req = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });

const done = (tx: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
    });

/**
 * Opens a database, creating any of its stores it lacks.
 *
 * @param name - The database.
 * @param version - Its version, or none to open whatever version is stored.
 * @param stores - The stores to create on an upgrade.
 * @returns The database.
 */
const open = (name: string, version?: number, stores = STORES) =>
    new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(name, version);
        r.onupgradeneeded = () => {
            for (const store of stores) {
                if (!r.result.objectStoreNames.contains(store)) {
                    r.result.createObjectStore(store);
                }
            }
        };
        r.onsuccess = () => {
            // a delete elsewhere waits on this connection, so give it up
            r.result.onversionchange = () => r.result.close();
            resolve(r.result);
        };
        r.onerror = () => reject(r.error);
    });

const remove = (name: string) =>
    new Promise<void>((resolve, reject) => {
        const r = indexedDB.deleteDatabase(name);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
    });

const names = async () => {
    const all: IDBDatabaseInfo[] = (await indexedDB.databases?.().catch(() => undefined)) ?? [];
    return all.map((d) => d.name ?? '');
};

const lock = () =>
    new Promise<void>((resolve) => {
        if (!navigator.locks) {
            resolve();
            return;
        }
        navigator.locks
            .request(LOCK, () => {
                resolve();
                return new Promise<void>(() => undefined);
            })
            .catch(() => resolve());
    });

/**
 * Copies the stored Sandbox, whatever its format or version, into a new Set-aside Sandbox, then
 * deletes it. Nothing is deleted unless the copy completed.
 */
const setAside = async () => {
    const src = await open(NAME);
    const stores = Array.from(src.objectStoreNames);
    const dst = await open(`${ASIDE}${Date.now()}`, 1, stores);
    for (const store of stores) {
        const from = src.transaction(store).objectStore(store);
        const [keys, values] = await Promise.all([req(from.getAllKeys()), req(from.getAll())]);
        const tx = dst.transaction(store, 'readwrite');
        const to = tx.objectStore(store);
        keys.forEach((key, i) => to.put(values[i], key));
        await done(tx);
    }
    src.close();
    dst.close();
    await remove(NAME);
    aside = true;
};

// the meta stays, holding the seed until the first flush stores what it made, so a seed that fails
// or is cut off is tried again rather than lost
const clear = (db: IDBDatabase) => {
    const tx = db.transaction(['docs', 'files'], 'readwrite');
    ['docs', 'files'].forEach((store) => tx.objectStore(store).clear());
    return done(tx);
};

const read = async (db: IDBDatabase, meta: Meta) => {
    const tx = db.transaction(['docs', 'files']);
    const [docKeys, docs, fileKeys, fileValues] = await Promise.all([
        req(tx.objectStore('docs').getAllKeys()),
        req(tx.objectStore('docs').getAll()),
        req(tx.objectStore('files').getAllKeys()),
        req(tx.objectStore('files').getAll())
    ]);

    const out: Files = new Map();
    fileKeys.forEach((key, i) => {
        const [id, field] = key as [number, string];
        written.set(`${id}/${field}`, { key: [id, field], value: fileValues[i] });
        out.set(id, { ...out.get(id), [field]: fileValues[i] });
    });
    return {
        docs: docKeys.map((key, i) => [...(key as [string, string]), docs[i] as Stored]),
        files: out,
        app: meta.app ?? {}
    } as Loaded;
};

/**
 * Whether a stored Sandbox has the shape this format promises, checked before anything is restored
 * so a bad one is set aside instead of half loaded.
 *
 * @param loaded - The stored Sandbox.
 * @returns Whether it can be restored.
 */
const valid = (loaded: Loaded) =>
    loaded.docs.every(
        ([c, id, s]) =>
            typeof c === 'string' && typeof id === 'string' && Number.isInteger(s?.v) && typeof s.type === 'string'
    ) &&
    [...loaded.files.keys()].every(Number.isInteger) &&
    ['project', 'scenes', 'assets'].every((key) => typeof loaded.app[key] === 'object' && loaded.app[key] !== null);

/**
 * Reads the stored Sandbox, setting it aside first if this editor can't read it.
 *
 * @returns The open database, with the Sandbox to restore or the options to seed one with.
 */
const load = async () => {
    let db = await open(NAME, VERSION).catch((err: DOMException) => err);

    // a newer layout, which this editor can't read
    if (db instanceof DOMException && db.name === 'VersionError') {
        await setAside();
        db = await open(NAME, VERSION);
    }
    if (db instanceof DOMException) {
        throw db;
    }

    const meta = (await req(db.transaction('meta').objectStore('meta').get(META))) as Meta | undefined;

    // a first visit, a New Project, or a seed the worker didn't live to finish
    if (!meta?.seeded) {
        await clear(db);
        return { db, seed: meta?.seed };
    }

    const loaded = meta.format === FORMAT ? await read(db, meta) : null;
    if (loaded && valid(loaded)) {
        changed = meta.changed;
        return { db, loaded };
    }

    written.clear();
    db.close();
    await setAside();
    return { db: await open(NAME, VERSION) };
};

/**
 * Opens this browser's Sandbox, waiting for any earlier worker to let go of it first. Never
 * rejects: storage that won't open leaves the Sandbox in memory.
 *
 * @returns The stored Sandbox to restore, or the options to seed a new one with.
 */
export const openSandbox = async () => {
    if (typeof indexedDB === 'undefined') {
        return {};
    }
    await lock();

    const result = await load().catch((err: unknown) => {
        console.error('local storage unavailable', err);
        return null;
    });

    aside ||= (await names()).some((name) => name.startsWith(ASIDE));
    if (!result) {
        return {};
    }
    idb = result.db;
    state = 'saved';
    return result.loaded ? { loaded: result.loaded } : { seed: result.seed };
};

/**
 * Starts keeping the Sandbox: every document written from now on, and the worker's file fields and
 * app state, are stored at the next flush.
 *
 * @param db - The documents.
 * @param getApp - Reads the app state.
 * @param getFiles - Reads every asset's file fields, and the download zips' under negative ids.
 * @param keepOut - Called with the download builds whose zips storage had no room for, to keep them in
 * memory only so the rest of a flush can be stored.
 * @param seeded - Whether the Sandbox was just seeded, so everything in it is new to storage.
 */
export const startSaving = (
    db: CowMemoryDB,
    getApp: () => AppState,
    getFiles: () => Iterable<[number, Record<string, unknown>]>,
    keepOut: (ids: number[]) => void,
    seeded: boolean
) => {
    mem = db;
    app = getApp;
    files = getFiles;
    spill = keepOut;

    db.onWrite = (collection, id) => {
        dirty.set(`${collection}/${id}`, [collection, id]);
        if (!changed && WORK.has(collection)) {
            changed = true;
            notify();
        }
        schedule();
    };

    if (seeded) {
        for (const [collection, docs] of Object.entries(db.docs)) {
            for (const id of Object.keys(docs)) {
                dirty.set(`${collection}/${id}`, [collection, id]);
            }
        }
    }
    ready = true;
    schedule();
};

// the file fields that differ from what was last stored, with `undefined` for one now gone
const fileChanges = () => {
    const out: { k: string; key: [number, string]; value: unknown }[] = [];
    const seen = new Set<string>();
    for (const [id, fields] of files()) {
        for (const [field, value] of Object.entries(fields)) {
            if (value === undefined) {
                continue;
            }
            const k = `${id}/${field}`;
            seen.add(k);
            if (written.get(k)?.value !== value) {
                out.push({ k, key: [id, field], value });
            }
        }
    }
    for (const [k, { key }] of written) {
        if (!seen.has(k)) {
            out.push({ k, key, value: undefined });
        }
    }
    return out;
};

const flush = async () => {
    const db = idb;
    if (!db) {
        busy = false;
        return;
    }
    const docs = [...dirty.values()];
    dirty.clear();
    const changes = fileChanges();
    const meta = { format: FORMAT, seeded: true, changed, app: app() } satisfies Meta;
    const json = JSON.stringify(meta);

    // every REST reply schedules a flush, and most change nothing
    if (!docs.length && !changes.length && json === stored) {
        again = false;
        busy = false;
        return;
    }

    let zips: number[] = [];

    // snapshots go in by reference: none is ever edited in place
    const err = await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORES, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));

        const store = tx.objectStore('docs');
        for (const [collection, id] of docs) {
            const snapshot = mem.docs[collection]?.[id];
            if (snapshot) {
                store.put(snapshot, [collection, id]);
            } else {
                store.delete([collection, id]);
            }
        }
        const fileStore = tx.objectStore('files');
        for (const { key, value } of changes) {
            if (value === undefined) {
                fileStore.delete(key);
            } else {
                fileStore.put(value, key);
            }
        }
        tx.objectStore('meta').put(meta, META);
    }).then(
        () => null,
        (e: DOMException) => e
    );

    if (err) {
        // kept dirty, so a later flush retries them, e.g. once a delete frees space
        for (const [collection, id] of docs) {
            dirty.set(`${collection}/${id}`, [collection, id]);
        }
        console.error('local save failed', err);

        // the flush is atomic, so a zip that never fits would fail every save and lose the user's work with it
        const quota = err.name === 'QuotaExceededError';
        zips = quota ? changes.filter((c) => c.key[0] < 0 && c.value).map((c) => -c.key[0]) : [];
        if (zips.length) {
            spill(zips);
        } else {
            setState(quota ? 'full' : 'failed');
        }
    } else {
        for (const { k, key, value } of changes) {
            if (value === undefined) {
                written.delete(k);
            } else {
                written.set(k, { key, value });
            }
        }
        stored = json;
        setState('saved');
    }

    const retry = zips.length > 0 || (again && !err);
    again = false;
    busy = false;
    if (retry) {
        schedule();
    }
};

/**
 * Stops storing, leaving what is stored as it was, for a Sandbox the worker couldn't restore or
 * seed. The next worker tries it again.
 */
export const stopSaving = () => {
    ready = false;
    idb?.close();
    idb = null;
    setState('failed');
};

/**
 * Stores what changed since the last flush, in one transaction, after the current task. While one
 * is in flight, the next waits for it, so a burst of ops is written together.
 */
export const schedule = () => {
    if (!idb || !ready) {
        return;
    }
    if (busy) {
        again = true;
        return;
    }
    busy = true;
    setTimeout(flush);
};

/**
 * @returns How the Sandbox is kept, whether a Set-aside Sandbox exists, and whether it differs
 * from its Seed.
 */
export const storage = () => ({ state: held && state === 'saved' ? 'full' : state, aside, changed });

/**
 * Reports the Sandbox as full while something in it is kept in memory only, as it didn't fit in
 * storage. Uploads still check the space itself.
 *
 * @param on - Whether anything is.
 */
export const hold = (on: boolean) => {
    if (on !== held) {
        held = on;
        notify();
    }
};

/**
 * @param fn - Called whenever `storage()` changes.
 */
export const onStorage = (fn: () => void) => {
    listeners.push(fn);
};

/**
 * Whether storing this many more bytes fits, so an upload past the quota is refused up front
 * rather than accepted and then lost.
 *
 * @param bytes - The bytes to add.
 * @returns Whether they fit.
 */
export const room = async (bytes: number) => {
    if (state === 'memory') {
        return true;
    }
    if (state === 'full') {
        return false;
    }
    const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
    return !estimate?.quota || (estimate.usage ?? 0) + bytes <= estimate.quota;
};

const replace = async (seed: SeedOptions) => {
    const stale = (await names()).filter((name) => name.startsWith(ASIDE));
    await Promise.all([NAME, ...stale].map(remove));

    const fresh = await open(NAME, VERSION);
    const tx = fresh.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ format: FORMAT, seeded: false, changed: false, seed } satisfies Meta, META);
    await done(tx);
    fresh.close();
};

/**
 * Deletes the Sandbox and every Set-aside Sandbox, and leaves the options for the next worker to
 * seed a new one with. Nothing is stored after this, since the caller ends the worker.
 *
 * @param seed - The new project's fields.
 */
export const replaceSandbox = async (seed: SeedOptions) => {
    ready = false;
    const db = idb;
    idb = null;
    if (typeof indexedDB === 'undefined') {
        return;
    }
    db?.close();

    const err = await replace(seed).then(
        () => null,
        (e: unknown) => e
    );

    // storage that never opened held nothing to lose, so the new Seed starts in memory regardless
    if (err && db) {
        // the open project keeps running, its storage gone, so it is stored again from scratch
        const back = mem && (await open(NAME, VERSION).catch(() => null));
        if (back) {
            idb = back;
            written.clear();
            startSaving(mem, app, files, spill, true);
        } else {
            setState('failed');
        }
        throw err;
    }
};
