import ShareDB from 'sharedb';

type Path = (string | number)[];

type Json0 = { apply: (data: unknown, op: { p: Path }[]) => unknown };

export type Stored = { v: number; type: string | null; data: unknown; m: Record<string, unknown> | null };

const json0 = ShareDB.types.defaultType as unknown as Json0;

// the stock apply, which edits the document it is handed
const applyInPlace = json0.apply;

// a plain loop copies a large object about twice as fast as spread
const shallow = (o: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(o);

    // assigning `__proto__` sets the prototype, so an own key of that name is defined in its place
    const define = Object.hasOwn(o, '__proto__');
    for (let i = 0; i < keys.length; i++) {
        if (define && keys[i] === '__proto__') {
            Object.defineProperty(out, keys[i], {
                value: o[keys[i]],
                enumerable: true,
                writable: true,
                configurable: true
            });
        } else {
            out[keys[i]] = o[keys[i]];
        }
    }
    return out;
};

/**
 * A copy of an object or array this op may edit: the one made earlier in the op, or a new one.
 *
 * @param o - The object or array.
 * @param fresh - The copies this op has made.
 * @returns The op's own copy.
 */
const own = (o: any, fresh: WeakSet<object>) => {
    if (fresh.has(o)) {
        return o;
    }
    const copy = Array.isArray(o) ? [...o] : shallow(o);
    fresh.add(copy);
    return copy;
};

/**
 * Copies the objects and arrays from the root down to the parent of a path's last key, which is
 * everything json0 changes when it applies a component there. Everything off the path stays shared.
 *
 * @param data - The document.
 * @param path - The component's path.
 * @param fresh - The copies this op has made, which later components edit rather than copy again.
 * @returns The document, with its path copied.
 */
const copyPath = (data: unknown, path: Path, fresh: WeakSet<object>) => {
    if (data === null || typeof data !== 'object' || !path.length) {
        return data;
    }
    const root: any = own(data, fresh);
    let node = root;
    for (let i = 0; i < path.length - 1; i++) {
        const child = node[path[i]];
        if (child === null || typeof child !== 'object') {
            break;
        }
        node = node[path[i]] = own(child, fresh);
    }
    return root;
};

// one component at a time, so each path is copied as the components before it left the document,
// since a list insert shifts the indices the next one walks. each object is copied at most once per
// op, since nothing outside the op holds its copies yet. patched in place: sharedb compares types
// with `defaultType` by identity
json0.apply = (data, op) => {
    const fresh = new WeakSet<object>();
    return op.reduce((doc, c) => applyInPlace(copyPath(doc, c.p, fresh), [c]), data);
};

// MemoryDB's version is the length of the op log, which a restored document doesn't have
const opsVersion = (ShareDB.MemoryDB.prototype as unknown as { _getVersionSync: (c: string, id: string) => number })
    ._getVersionSync;

/**
 * ShareDB's MemoryDB without its two whole-document clones per op. With json0 copying on write,
 * no stored version is ever edited, so snapshots are kept and handed out by reference. Ops are
 * still cloned as MemoryDB does, since they are small.
 */
export class CowMemoryDB extends ShareDB.MemoryDB {
    declare docs: Record<string, Record<string, Stored>>;

    /**
     * Called after each document is written or deleted.
     */
    onWrite?: (collection: string, id: string) => void;

    _getVersionSync(collection: string, id: string) {
        return Math.max(opsVersion.call(this, collection, id), this.docs[collection]?.[id]?.v ?? 0);
    }

    _getSnapshotSync(collection: string, id: string, includeMetadata: boolean) {
        const doc = this.docs[collection]?.[id];
        if (!doc) {
            return { id, v: this._getVersionSync(collection, id), type: null, data: undefined, m: null };
        }
        return { id, v: doc.v, type: doc.type, data: doc.data, m: includeMetadata && doc.m ? { ...doc.m } : null };
    }

    _writeSnapshotSync(collection: string, id: string, snapshot: Stored) {
        const docs = (this.docs[collection] ??= {});
        if (!snapshot.type) {
            delete docs[id];
        } else {
            docs[id] = {
                v: snapshot.v,
                type: snapshot.type,
                data: snapshot.data,
                m: snapshot.m ? { ...snapshot.m } : null
            };
        }
        this.onWrite?.(collection, id);
    }

    /**
     * Puts back a stored snapshot without an op log, as a new worker does on start. Later ops
     * continue from its version.
     *
     * @param collection - The collection.
     * @param id - The document id.
     * @param snapshot - The stored snapshot.
     */
    restore(collection: string, id: string, snapshot: Stored) {
        (this.docs[collection] ??= {})[id] = snapshot;
    }

    /**
     * The stored snapshot, by reference. Safe to read and never to edit, since no stored version is
     * edited in place.
     *
     * @param collection - The collection.
     * @param id - The document id.
     * @returns The version and data, or null for a document that doesn't exist.
     */
    peek(collection: string, id: string) {
        const doc = this.docs[collection]?.[id];
        return doc ? { v: doc.v, data: doc.data } : null;
    }
}
