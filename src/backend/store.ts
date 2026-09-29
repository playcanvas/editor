import type ShareDB from 'sharedb';

import type { CowMemoryDB } from './memory-db';

// the backend's own submit, which the typings leave out
type Submit = (
    agent: unknown,
    collection: string,
    id: string,
    op: unknown,
    options: null,
    cb: (err?: { message?: string }) => void
) => void;

let backend: ShareDB;

let db: CowMemoryDB;

let agent: unknown;

/**
 * Gives the jobs the backend and its db. Jobs read stored snapshots by reference and submit on the
 * server, as hosted pipeline jobs submit to ShareDB, instead of going through a connection that
 * serializes every snapshot and op.
 *
 * @param b - The ShareDB backend.
 * @param d - Its db.
 */
export const initStore = (b: ShareDB, d: CowMemoryDB) => {
    backend = b;
    db = d;
    agent = b.connect().agent;
};

/**
 * The stored snapshot of a document, by reference: read it, never edit it.
 *
 * @param collection - The collection.
 * @param id - The document id.
 * @returns The version and data, or null.
 */
export const peek = (collection: string, id: string) => db.peek(collection, id);

const send = (collection: string, id: string, op: object) =>
    new Promise<void>((resolve, reject) => {
        (backend as unknown as { submit: Submit }).submit(agent, collection, id, op, null, (err) => {
            if (err) {
                reject(new Error(err.message || String(err)));
            } else {
                resolve();
            }
        });
    });

/**
 * Submits ops a job built from the snapshot at `v`. ShareDB transforms them past anything
 * committed since.
 *
 * @param collection - The collection.
 * @param id - The document id.
 * @param v - The version the ops were built against.
 * @param ops - The json0 components.
 * @returns Settles once committed.
 */
export const submitAt = (collection: string, id: string, v: number, ops: object[]) =>
    send(collection, id, { v, op: ops });

/**
 * Deletes a document at its stored version, without fetching it.
 *
 * @param collection - The collection.
 * @param id - The document id.
 * @returns Settles once deleted.
 */
export const deleteAt = (collection: string, id: string) =>
    send(collection, id, { v: peek(collection, id)?.v, del: true });
