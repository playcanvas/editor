import ShareDB from 'sharedb';

type Path = (string | number)[];

type Json0 = { apply: (data: unknown, op: { p: Path }[]) => unknown };

type Stored = { v: number; type: string | null; data: unknown; m: Record<string, unknown> | null };

const json0 = ShareDB.types.defaultType as unknown as Json0;

// the stock apply, which edits the document it is handed
const applyInPlace = json0.apply;

/**
 * Copies the objects and arrays from the root down to the parent of a path's last key, which is
 * everything json0 changes when it applies a component there. Everything off the path stays shared.
 *
 * @param data - The document.
 * @param path - The component's path.
 * @returns The document, with its path copied.
 */
const copyPath = (data: unknown, path: Path) => {
    if (data === null || typeof data !== 'object' || !path.length) {
        return data;
    }
    const root: any = Array.isArray(data) ? [...data] : { ...data };
    let node = root;
    for (let i = 0; i < path.length - 1; i++) {
        const child = node[path[i]];
        if (child === null || typeof child !== 'object') {
            break;
        }
        node = node[path[i]] = Array.isArray(child) ? [...child] : { ...child };
    }
    return root;
};

// one component at a time, so each path is copied as the components before it left the document,
// since a list insert shifts the indices the next one walks. patched in place: sharedb compares
// types with `defaultType` by identity
json0.apply = (data, op) => op.reduce((doc, c) => applyInPlace(copyPath(doc, c.p), [c]), data);

/**
 * ShareDB's MemoryDB without its two whole-document clones per op. With json0 copying on write,
 * no stored version is ever edited, so snapshots are kept and handed out by reference. Ops are
 * still cloned as MemoryDB does, since they are small.
 */
export class CowMemoryDB extends ShareDB.MemoryDB {
    declare docs: Record<string, Record<string, Stored>>;

    declare _getVersionSync: (collection: string, id: string) => number;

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
            return;
        }
        docs[id] = { v: snapshot.v, type: snapshot.type, data: snapshot.data, m: snapshot.m ? { ...snapshot.m } : null };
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
