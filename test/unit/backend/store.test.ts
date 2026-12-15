import { expect } from 'chai';
import { describe, it } from 'mocha';
import ShareDB from 'sharedb';

import { CowMemoryDB } from '../../../src/backend/memory-db';
import { deleteAt, initStore, peek, submitAt } from '../../../src/backend/store';

const wait = (fn: (cb: (err?: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

const deepFreeze = <T>(o: T): T => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
        Object.freeze(o);
        Object.values(o).forEach(deepFreeze);
    }
    return o;
};

const setup = async () => {
    const db = new CowMemoryDB();
    const backend = new ShareDB({ db });
    initStore(backend, db);
    const page = backend.connect().get('scenes', '1');
    await wait((cb) => page.create({ name: 's', entities: { a: { children: ['b'] }, b: { children: [] } } }, cb));
    await wait((cb) => page.subscribe(cb));
    return { db, backend, page };
};

describe('local backend store', () => {
    it('peeks the stored snapshot by reference, and a later edit leaves it as it was', async () => {
        const { page } = await setup();
        const first = peek('scenes', '1');
        expect(first.v).to.equal(1);
        await wait((cb) => page.submitOp([{ p: ['name'], od: 's', oi: 't' }], {}, cb));
        expect((first.data as { name: string }).name).to.equal('s');
        expect((peek('scenes', '1').data as { name: string }).name).to.equal('t');
        expect(peek('scenes', 'missing')).to.equal(null);
    });

    it('transforms a job op computed at an old version past a page edit made since', async () => {
        const { page } = await setup();
        const { v } = peek('scenes', '1');

        // the page inserts at index 0 after the job read, the job then inserts at index 0 of what it read
        await wait((cb) => page.submitOp([{ p: ['entities', 'a', 'children', 0], li: 'p' }], {}, cb));
        await submitAt('scenes', '1', v, [{ p: ['entities', 'a', 'children', 0], li: 'j' }]);

        const children = (peek('scenes', '1').data as { entities: { a: { children: string[] } } }).entities.a.children;
        expect([...children].sort()).to.deep.equal(['b', 'j', 'p']);
        await new Promise((r) => setTimeout(r, 10));
        expect([...page.data.entities.a.children].sort()).to.deep.equal(['b', 'j', 'p']);
    });

    it('builds ops from a frozen snapshot without touching it', async () => {
        const { page } = await setup();
        const snap = peek('scenes', '1');
        deepFreeze(snap.data);

        // what a job does with a peek: read, build ops, submit
        const ops = Object.keys((snap.data as { entities: object }).entities).map((id) => ({
            p: ['entities', id, 'tag'],
            oi: 1
        }));
        await submitAt('scenes', '1', snap.v, ops);

        await new Promise((r) => setTimeout(r, 10));
        expect(page.data.entities.a.tag).to.equal(1);
        expect((snap.data as { entities: { a: { tag?: number } } }).entities.a.tag).to.equal(undefined);
    });

    it('deletes a document at its stored version, after page edits it never fetched', async () => {
        const { page } = await setup();
        await wait((cb) => page.submitOp([{ p: ['name'], od: 's', oi: 't' }], {}, cb));
        await deleteAt('scenes', '1');
        expect(peek('scenes', '1')).to.equal(null);
    });

    it('rejects a submit to a document that does not exist', async () => {
        await setup();
        const err = await submitAt('scenes', 'missing', 0, [{ p: ['name'], oi: 'x' }]).then(
            () => null,
            (e: Error) => e
        );
        expect(err).to.be.instanceOf(Error);
    });
});
