import { expect } from 'chai';
import { describe, it } from 'mocha';
import { type as text } from 'ot-text';
import ShareDB from 'sharedb';

import { CowMemoryDB } from '../../../src/backend/memory-db';

type Conn = ReturnType<ShareDB['connect']>;

type Stored = { v: number; data: any };

const wait = (fn: (cb: (err?: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

// a small scene: nested objects, lists of scalars, a list of objects, a number and strings
const start = () => ({
    name: 'scene',
    count: 1,
    layers: [
        { name: 'l0', ids: [1] },
        { name: 'l1', ids: [2] }
    ],
    entities: {
        a: { name: 'a', children: ['b', 'c'], position: [0, 0, 0], components: { script: { order: ['x', 'y'] } } },
        b: { name: 'b', children: [], position: [1, 2, 3], components: {} },
        c: { name: 'c', children: [], position: [4, 5, 6], components: {} }
    }
});

// one op per json0 instruction, then multi-component ops whose later components walk through
// indices the earlier ones shifted
const OPS = [
    [{ p: ['entities', 'b', 'position', 0], ld: 1, li: 9 }],
    [{ p: ['entities', 'a', 'children', 0], li: 'd' }],
    [{ p: ['entities', 'a', 'children', 1], ld: 'b' }],
    [{ p: ['entities', 'a', 'components', 'script', 'order', 0], lm: 1 }],
    [{ p: ['count'], na: 2 }],
    [{ p: ['entities', 'c', 'name', 1], si: 'x' }],
    [{ p: ['entities', 'd'], oi: { name: 'd', children: [], position: [0, 0, 0] } }],
    [
        { p: ['layers', 0], li: { name: 'new', ids: [] } },
        { p: ['layers', 1, 'ids', 0], li: 5 }
    ],
    [
        { p: ['entities', 'd', 'children', 0], li: 'e' },
        { p: ['entities', 'd', 'position', 0], ld: 0, li: 7 }
    ],
    [{ p: ['entities', 'c'], od: {} }]
];

// `start()` after every op in `OPS`, worked out by hand
const END = {
    name: 'scene',
    count: 3,
    layers: [
        { name: 'new', ids: [] },
        { name: 'l0', ids: [5, 1] },
        { name: 'l1', ids: [2] }
    ],
    entities: {
        a: { name: 'a', children: ['d', 'c'], position: [0, 0, 0], components: { script: { order: ['y', 'x'] } } },
        b: { name: 'b', children: [], position: [9, 2, 3], components: {} },
        d: { name: 'd', children: ['e'], position: [7, 0, 0] }
    }
};

const docsOf = (db: object) => (db as { docs: Record<string, Record<string, Stored>> }).docs;

const fetched = async (conn: Conn, collection: string, id: string) => {
    const doc = conn.get(collection, id);
    await wait((cb) => doc.fetch(cb));
    return { v: doc.version, data: doc.data };
};

/**
 * Creates `scenes/1` from `start()` on a backend over `db` and submits every op in `OPS` through a
 * client, as a page does.
 */
const replay = async (db: InstanceType<typeof ShareDB.MemoryDB>, each?: (stored: Stored) => void) => {
    const backend = new ShareDB({ db });
    const conn = backend.connect();
    const doc = conn.get('scenes', '1');
    await wait((cb) => doc.create(start(), cb));
    for (const op of OPS) {
        each?.(docsOf(db).scenes['1']);
        await wait((cb) => doc.submitOp(op, {}, cb));
    }
    return fetched(backend.connect(), 'scenes', '1');
};

describe('local backend memory db', () => {
    it('applies every json0 instruction as json0 does', async () => {
        const cow = await replay(new CowMemoryDB());
        expect(cow).to.deep.equal({ v: 11, data: END });

        // the stock db runs the same (patched) apply, so this pins the db, END pins the apply
        expect(await replay(new ShareDB.MemoryDB())).to.deep.equal(cow);
    });

    it('never edits a stored version in place', async () => {
        const db = new CowMemoryDB();
        const kept: [Stored['data'], string][] = [];

        // hold every version's data by reference, with a serialized copy to compare against later
        await replay(db, (stored) => kept.push([stored.data, JSON.stringify(stored.data)]));
        for (const [data, json] of kept) {
            expect(JSON.stringify(data)).to.equal(json);
        }
    });

    it('shares everything off the edited path with the previous version', async () => {
        const db = new CowMemoryDB();
        const backend = new ShareDB({ db });
        const doc = backend.connect().get('scenes', '1');
        await wait((cb) => doc.create(start(), cb));
        const before = docsOf(db).scenes['1'].data;

        await wait((cb) => doc.submitOp([{ p: ['entities', 'a', 'position', 0], ld: 0, li: 1 }], {}, cb));
        const after = docsOf(db).scenes['1'].data;

        expect(after).to.not.equal(before);
        expect(after.entities.a).to.not.equal(before.entities.a);
        expect(after.entities.b).to.equal(before.entities.b);
        expect(after.layers).to.equal(before.layers);
    });

    it('leaves the stored document as it was when an op fails partway', async () => {
        const db = new CowMemoryDB();
        const backend = new ShareDB({ db });
        const conn = backend.connect();
        const doc = conn.get('scenes', '1');
        await wait((cb) => doc.create(start(), cb));
        const json = JSON.stringify(docsOf(db).scenes['1'].data);

        // submitted server side, since a client would reject it before sending: the second
        // component adds a number to a string
        const op = {
            v: 1,
            src: 'test',
            seq: 1,
            op: [
                { p: ['count'], na: 1 },
                { p: ['name'], na: 1 }
            ]
        };
        // `submit` is public but missing from sharedb's types
        const { submit } = backend as unknown as { submit: (...args: unknown[]) => void };
        const err = await new Promise((resolve) => submit.call(backend, conn.agent, 'scenes', '1', op, {}, resolve));

        expect(err).to.exist;
        expect(JSON.stringify(docsOf(db).scenes['1'].data)).to.equal(json);
        expect(docsOf(db).scenes['1'].v).to.equal(1);
    });

    it('applies an op once when its commit loses a race and retries', async () => {
        const backend = new ShareDB({ db: new CowMemoryDB() });
        let retries = 0;
        backend.on('timing', (type: string) => {
            if (type === 'submit.retry') {
                retries++;
            }
        });

        // hold the first commit back until the second has landed, so the first fails and retries
        let held = false;
        backend.use('commit', (_ctx, next) => {
            if (held) {
                next();
                return;
            }
            held = true;
            setTimeout(next, 30);
        });

        const one = backend.connect().get('scenes', '1');
        await wait((cb) => one.create(start(), cb));
        await wait((cb) => one.subscribe(cb));
        const two = backend.connect().get('scenes', '1');
        await wait((cb) => two.subscribe(cb));

        await Promise.all([
            wait((cb) => one.submitOp([{ p: ['entities', 'a', 'children', 0], li: 'p' }], {}, cb)),
            wait((cb) => two.submitOp([{ p: ['entities', 'a', 'children', 0], li: 'q' }], {}, cb))
        ]);
        const { data } = await fetched(backend.connect(), 'scenes', '1');

        expect(retries).to.equal(1);
        expect([...data.entities.a.children].sort()).to.deep.equal(['b', 'c', 'p', 'q']);
    });

    it('serves a subscriber the version it reports, even when edited right after', async () => {
        const backend = new ShareDB({ db: new CowMemoryDB() });
        const writer = backend.connect().get('scenes', '1');
        await wait((cb) => writer.create(start(), cb));
        const v1 = JSON.stringify(start());

        const reader = backend.connect().get('scenes', '1');
        const read = wait((cb) => reader.fetch(cb));
        writer.submitOp([{ p: ['count'], na: 10 }]);
        await read;

        // either version is fine, as long as data and version agree
        if (reader.version === 1) {
            expect(JSON.stringify(reader.data)).to.equal(v1);
        } else {
            expect(reader.data.count).to.equal(11);
        }
    });

    it('applies a 4,000-component op to a 20,000-entity document in under a second', () => {
        const entities = Object.fromEntries(
            Array.from({ length: 20000 }, (_, i) => [`e${i}`, { name: `e${i}`, children: [] }])
        );
        const doc = { name: 'scene', entities };
        const op = Array.from({ length: 4000 }, (_, i) => ({
            p: ['entities', `n${i}`],
            oi: { name: `n${i}`, children: [] }
        }));

        // what one template instance submits: every new entity under the same `entities`
        const t0 = performance.now();
        const out = (ShareDB.types.defaultType as unknown as { apply: (d: unknown, o: unknown) => typeof doc }).apply(
            doc,
            op
        );
        const ms = performance.now() - t0;

        expect(Object.keys(out.entities).length).to.equal(24000);
        expect(Object.keys(doc.entities).length).to.equal(20000);
        expect(ms).to.be.below(1000);
    });

    it('keeps an own __proto__ key when an edit copies its object', () => {
        const doc = JSON.parse('{"attrs":{"__proto__":{"type":"number"},"speed":1}}');
        const out = (ShareDB.types.defaultType as unknown as { apply: (d: unknown, o: unknown) => any }).apply(doc, [
            { p: ['attrs', 'speed'], od: 1, oi: 2 }
        ]);
        expect(JSON.stringify(out)).to.equal('{"attrs":{"__proto__":{"type":"number"},"speed":2}}');
    });

    it('keeps text documents working', async () => {
        ShareDB.types.register(text);
        const backend = new ShareDB({ db: new CowMemoryDB() });
        const doc = backend.connect().get('documents', '1');
        await wait((cb) => doc.create('abc', text.uri, cb));
        await wait((cb) => doc.submitOp([2, 'x'], {}, cb));

        expect((await fetched(backend.connect(), 'documents', '1')).data).to.equal('abxc');
    });
    it('accepts ops on a restored document at its stored version', async () => {
        const first = new CowMemoryDB();
        const writer = new ShareDB({ db: first }).connect().get('scenes', '1');
        await wait((cb) => writer.create(start(), cb));
        await wait((cb) => writer.submitOp([{ p: ['count'], na: 1 }], {}, cb));

        // a new worker starts from the stored snapshots alone, with no op log
        const db = new CowMemoryDB();
        db.restore('scenes', '1', first.docs.scenes['1']);
        const backend = new ShareDB({ db });
        const doc = backend.connect().get('scenes', '1');
        await wait((cb) => doc.fetch(cb));
        expect(doc.version).to.equal(2);

        await wait((cb) => doc.submitOp([{ p: ['count'], na: 1 }], {}, cb));
        const read = await fetched(backend.connect(), 'scenes', '1');
        expect(read.v).to.equal(3);
        expect((read.data as { count: number }).count).to.equal(3);
    });

    it('recreates a restored document after deleting it', async () => {
        const first = new CowMemoryDB();
        const writer = new ShareDB({ db: first }).connect().get('scenes', '1');
        await wait((cb) => writer.create(start(), cb));

        const db = new CowMemoryDB();
        db.restore('scenes', '1', first.docs.scenes['1']);
        const doc = new ShareDB({ db }).connect().get('scenes', '1');
        await wait((cb) => doc.fetch(cb));
        await wait((cb) => doc.del({}, cb));
        await wait((cb) => doc.create({ name: 'again' }, cb));

        expect(db.peek('scenes', '1').data).to.deep.equal({ name: 'again' });
    });

    it('reports each written and deleted document, and not restored ones', async () => {
        const db = new CowMemoryDB();
        const writes: string[] = [];
        db.restore('scenes', '9', { v: 1, type: 'http://sharejs.org/types/JSONv0', data: {}, m: null });
        db.onWrite = (collection, id) => writes.push(`${collection}/${id}`);

        const doc = new ShareDB({ db }).connect().get('scenes', '1');
        await wait((cb) => doc.create(start(), cb));
        await wait((cb) => doc.del({}, cb));

        expect(writes).to.deep.equal(['scenes/1', 'scenes/1']);
    });
});
