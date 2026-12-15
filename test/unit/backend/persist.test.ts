import { expect } from 'chai';
import { after, before, describe, it } from 'mocha';

import type { CowMemoryDB } from '../../../src/backend/memory-db';
import { openSandbox, startSaving, storage } from '../../../src/backend/persist';

type Data = Record<string, Map<string, unknown>>;

type Hooks = Record<'onupgradeneeded' | 'onsuccess' | 'oncomplete' | 'onabort', (() => void) | undefined>;

const SNAP = { v: 1, type: 'json0', data: {} };

const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

// just enough indexeddb for a flush: each transaction applies its writes on completing, or none
// of them if one hits the quota, as a real one aborts whole
const fake = () => {
    const data: Data = { docs: new Map(), files: new Map(), meta: new Map() };
    const quota = { on: false };
    const reqs = <T>(result: T) => {
        const r = { result } as { result: T; onsuccess?: () => void };
        setTimeout(() => r.onsuccess?.());
        return r;
    };
    const db = {
        objectStoreNames: { contains: () => true },
        onversionchange: null,
        close: () => undefined,
        transaction: (names: string | string[]) => {
            const puts: (() => void)[] = [];
            let full = false;
            const tx = {} as Hooks & { objectStore?: unknown; error?: unknown };
            tx.objectStore = (name: string) => ({
                get: (key: string) => reqs(data[name].get(key)),
                getAll: () => reqs([...data[name].values()]),
                getAllKeys: () => reqs([...data[name].keys()].map((k) => (name === 'meta' ? k : JSON.parse(k)))),
                clear: () => puts.push(() => data[name].clear()),
                delete: (key: unknown) => puts.push(() => data[name].delete(JSON.stringify(key))),
                put: (value: unknown, key: unknown) => {
                    full ||= quota.on && name === 'files' && Array.isArray(key) && key[0] < 0;
                    puts.push(() => data[name].set(name === 'meta' ? (key as string) : JSON.stringify(key), value));
                }
            });
            if (Array.isArray(names) || names !== 'meta') {
                setTimeout(() => {
                    if (full) {
                        tx.error = { name: 'QuotaExceededError' };
                        tx.onabort?.();
                    } else {
                        puts.forEach((fn) => fn());
                        tx.oncomplete?.();
                    }
                }, 5);
            }
            return tx;
        }
    };
    const indexedDB = {
        open: () => {
            const r = { result: db } as { result: typeof db } & Hooks;
            setTimeout(() => {
                r.onupgradeneeded?.();
                r.onsuccess?.();
            });
            return r;
        }
    };
    return { data, quota, indexedDB };
};

describe('local persistence', () => {
    // each test plays a worker that would release the sandbox lock on dying, which one node process
    // can't, so the lock is left out as on node 22
    before(() => Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }));
    after(() => delete (navigator as { locks?: unknown }).locks);

    it('stores the rest of a flush when a download zip does not fit, and keeps that build out', async () => {
        const { data, quota, indexedDB } = fake();
        Object.assign(globalThis, { indexedDB });

        // the first visit has no stored Sandbox, so it seeds
        expect(await openSandbox()).to.deep.equal({ seed: undefined });

        const zip = new ArrayBuffer(8);
        const zips = new Map([[-3, { zip }]]);
        const spilled: number[][] = [];
        const mem = { docs: { scenes: { 1: SNAP } } } as unknown as CowMemoryDB;
        startSaving(
            mem,
            () => ({}),
            () => zips,
            (ids) => {
                spilled.push(ids);
                ids.forEach((id) => zips.delete(-id));
            },
            true
        );
        quota.on = true;
        await wait();

        // the zip alone failed the first flush, and the retry stored everything else
        expect(spilled).to.deep.equal([[3]]);
        expect([...data.docs.keys()]).to.deep.equal(['["scenes","1"]']);
        expect(data.files.size).to.equal(0);
        expect(storage().state).to.equal('saved');

        // a later change saves normally
        mem.docs.scenes[2] = SNAP as never;
        (mem as { onWrite?: (c: string, id: string) => void }).onWrite?.('scenes', '2');
        await wait();
        expect(data.docs.size).to.equal(2);
        expect(spilled).to.have.length(1);
    });

    // replacing deletes the old Sandbox first, so a lost seed would leave the blank template instead
    it('keeps a staged seed until a worker stores what it seeded', async () => {
        const { data, indexedDB } = fake();
        Object.assign(globalThis, { indexedDB });
        const seed = { name: 'Imported' };
        data.meta.set('sandbox', { format: 1, seeded: false, changed: false, seed });
        data.docs.set('["scenes","9"]', SNAP);

        // the first worker clears what an earlier seed left, then dies before it stores anything
        expect(await openSandbox()).to.deep.equal({ seed });
        expect(data.docs.size).to.equal(0);

        // so the next one seeds the same project
        expect(await openSandbox()).to.deep.equal({ seed });
    });
});
