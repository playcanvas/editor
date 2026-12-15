import { readdirSync, readFileSync } from 'fs';

import { expect } from 'chai';
import { after, describe, it } from 'mocha';
import ShareDB from 'sharedb';

import { CowMemoryDB } from '../../../src/backend/memory-db';
import { initStore } from '../../../src/backend/store';
import type { TemplateApplyData } from '../../../src/backend/template-jobs';
import { initTemplateJobs, templateApply, templateUpdate } from '../../../src/backend/template-jobs';
import { setIdGenerator } from '../../../src/backend/templates/util';
import { Schema } from '../../../src/editor-api/schema';

type Doc = Record<string, unknown>;

// what hosted's template apply and reimport do to each project, recorded from hosted's own run with
// the same ids
type Fixture = {
    input: { scenes: Record<string, Doc>; assets: Record<string, Doc> };
    message?: ['template-apply' | 'template-apply-override', TemplateApplyData];
    update?: { entities: Record<string, object> };
    uuids: number;
    expected: { scenes: Record<string, Doc>; assets: Record<string, Doc> };
    messages: { name: string; data: Record<string, unknown> }[];
    error: string | null;
};

const DIR = 'test/unit/backend/templates/fixtures';

const schema = new Schema(JSON.parse(readFileSync('src/json/editor-schema.json', 'utf8')));

const wait = (fn: (cb: (err?: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

/**
 * Runs a fixture's job on a fresh ShareDB backend holding its project, as the worker does.
 *
 * @param fx - The fixture.
 * @param hook - Sets up the backend before the job runs.
 * @returns The documents afterwards, the messages sent and how many ids were made.
 */
const run = async (fx: Fixture, hook?: (backend: ShareDB) => void) => {
    // the worker's own store, which the jobs read snapshots from
    const db = new CowMemoryDB();
    const backend = new ShareDB({ db });
    initStore(backend, db);
    const conn = backend.connect();

    const docs: Record<string, ReturnType<typeof conn.get>> = {};
    for (const [collection, items] of Object.entries(fx.input)) {
        for (const [id, data] of Object.entries(items)) {
            const doc = conn.get(collection, id);
            await wait((cb) => doc.create(structuredClone(data), cb));
            await wait((cb) => doc.subscribe(cb));
            docs[`${collection}/${id}`] = doc;
        }
    }

    hook?.(backend);

    const messages: { name: string; data: unknown }[] = [];
    initTemplateJobs(conn, (name, data) => messages.push({ name, data: JSON.parse(JSON.stringify(data)) }), {
        schema,
        projectId: 7,
        branchId: 'branch-1',
        assets: () => Object.keys(fx.input.assets).map((id) => [Number(id), docs[`assets/${id}`].data]),
        sceneIds: () => Object.keys(fx.input.scenes).map(Number)
    });

    let uuids = 0;
    setIdGenerator(() => `id-${++uuids}`);

    let error: string | null = null;
    if (fx.update) {
        await templateUpdate(10, structuredClone(fx.update)).catch((err: Error) => {
            error = err.message;
        });
    } else {
        await templateApply(fx.message[0], structuredClone(fx.message[1]));
        error = (messages.at(-1)?.data as { message?: string })?.message ?? null;
    }

    // a fresh connection reads what was committed
    const reader = backend.connect();
    const after = { scenes: {}, assets: {} } as Fixture['expected'];
    for (const [collection, items] of Object.entries(fx.input)) {
        for (const id of Object.keys(items)) {
            const doc = reader.get(collection, id);
            await wait((cb) => doc.fetch(cb));
            after[collection as 'scenes' | 'assets'][id] = doc.data;
        }
    }

    // stacks name local files
    messages.forEach((m) => delete (m.data as { stack?: unknown }).stack);
    return { after, messages, uuids, error };
};

after(() => setIdGenerator(() => crypto.randomUUID()));

describe('template jobs', () => {
    for (const file of readdirSync(DIR).sort()) {
        const fx = JSON.parse(readFileSync(`${DIR}/${file}`, 'utf8')) as Fixture;

        it(`${file.replace('.json', '')} ends with hosted's documents and reply`, async () => {
            const res = await run(fx);

            // key order too, which pages see in the documents
            expect(JSON.stringify(res.after)).to.equal(JSON.stringify(fx.expected));
            expect(res.messages).to.deep.equal(fx.messages.map(({ name, data }) => ({ name, data })));
            expect(res.error).to.equal(fx.error);
            expect(res.uuids).to.equal(fx.uuids);
        });
    }

    it("transforms its scene ops against a page's edit that lands first", async () => {
        const fx = JSON.parse(readFileSync(`${DIR}/override-delete-entity.json`, 'utf8')) as Fixture;

        // a page adds a child ahead of the B the job deletes, just before the job's op commits
        const hook = (backend: ShareDB) => {
            const page = backend.connect();
            let done = false;
            backend.use('submit', (req, next) => {
                if (done || req.collection !== 'scenes' || req.id !== '2') {
                    next();
                    return;
                }
                done = true;
                const doc = page.get('scenes', '2');
                doc.fetch(() => {
                    doc.submitOp(
                        [
                            {
                                p: ['entities', 'p-x'],
                                oi: { resource_id: 'p-x', name: 'X', parent: 'i3-root', children: [] }
                            },
                            { p: ['entities', 'i3-root', 'children', 0], li: 'p-x' }
                        ],
                        {},
                        () => next()
                    );
                });
            });
        };
        const { after } = await run(fx, hook);

        const ents = after.scenes['2'].entities as Record<string, { children: string[] }>;
        expect(ents['i3-root'].children).to.deep.equal(['p-x', 'i3-a']);
        expect(Object.keys(ents).sort()).to.deep.equal(['i3-a', 'i3-root', 'p-x', 's2-root']);
    });
});
