import { expect } from 'chai';
import { describe, it } from 'mocha';

import { createTimelineAssets } from '../../../src/backend/timeline-assets';

type Store = Parameters<typeof createTimelineAssets>[0];
type Entry = ReturnType<Store['assets']['get']>;
const base = JSON.stringify({ schemaType: 'timeline', schemaVersion: 1, ownerGuid: 'owner', instances: [] });
const binding = { components: { script: { scripts: { timelineGroup: { attributes: { timeline: 7 } } } } } };

function file(text: string, filename = 'timeline.json') {
    return { filename, type: 'text/plain', bytes: new TextEncoder().encode(text).buffer };
}

function fixture() {
    const entry = { doc: { data: { type: 'json' } }, part: file(base) };
    const assets = new Map<number, NonNullable<Entry>>([[7, entry]]);
    const scenes: ReturnType<Store['fetchScenes']> = [{ data: { entities: {} } }];
    const store: Store = {
        assets,
        fetchScenes: () => scenes,
        textOf: (part) => new TextDecoder().decode(part?.bytes),
        assetDelete: async ([id]) => {
            assets.delete(id);
            return { status: 200, body: {} };
        },
        insert: async (id, data, part) => {
            assets.set(id, { doc: { data }, part });
        }
    };
    return { assets, entry, scenes, store };
}

describe('Timeline asset lifecycle', () => {
    it('keeps unrelated JSON and unsupported versions even when the owner matches', async () => {
        const { assets, entry, store } = fixture();
        const { sync } = createTimelineAssets(store);
        for (const fields of [
            {},
            { schemaType: 'other', schemaVersion: 1 },
            { schemaType: 'timeline', schemaVersion: 2 }
        ]) {
            entry.part = file(JSON.stringify({ ...fields, ownerGuid: 'owner', instances: [] }));
            await sync({ ids: [7], owner: 'owner' });
            expect(assets.get(7)).to.equal(entry);
        }
    });

    it('ignores malformed messages before looking up or deleting assets', async () => {
        const { store, assets, entry } = fixture();
        const { sync } = createTimelineAssets({
            ...store,
            fetchScenes: () => {
                throw Error('unexpected scene lookup');
            }
        });
        for (const message of [
            null,
            {},
            { ids: [7] },
            { ids: [7], owner: ' ' },
            { ids: [7], owner: 1 },
            ...[undefined, 7, [], [7, 8], ['7'], [7.5]].map((ids) => ({ ids, owner: 'owner' }))
        ]) {
            await sync(message);
        }
        expect(assets.get(7)).to.equal(entry);
    });

    it('checks stale JSON and runtime script revisions without blocking unrelated writes', () => {
        const { store, entry } = fixture();
        const { checkUpdate } = createTimelineAssets(store);
        expect(checkUpdate(7, entry, base)).to.equal(undefined);
        expect(checkUpdate(7, entry, '{}')?.status).to.equal(409);
        entry.part = file('{');
        expect(checkUpdate(7, entry, base)?.status).to.equal(409);
        expect(checkUpdate(7, entry, undefined)).to.equal(undefined);
        entry.doc.data.type = 'script';
        entry.part = file('a\nb', 'timeline-group.mjs');
        expect(checkUpdate(7, entry, 'a\r\nb')).to.equal(undefined);
        expect(checkUpdate(7, entry, 'old')?.status).to.equal(409);
        entry.part.filename = 'other.mjs';
        expect(checkUpdate(7, entry, 'a\nb')?.status).to.equal(409);
    });

    it('protects shared JSON across scenes, templates and nested script references', async () => {
        const { assets, entry, scenes, store } = fixture();
        const { sync, checkUpdate } = createTimelineAssets(store);
        scenes[0].data.entities.owner = binding;
        scenes.push({ data: { entities: { copy: binding } } });
        expect(checkUpdate(7, entry, base)?.status).to.equal(412);
        delete scenes[0].data.entities.owner;
        await sync({ ids: [7], owner: 'owner' });
        expect(assets.get(7)).to.equal(entry);
        scenes.pop();
        assets.set(8, { doc: { data: { type: 'template', data: { entities: { copy: binding } } } } });
        expect(checkUpdate(7, entry, base)?.status).to.equal(412);
        await sync({ ids: [7], owner: 'owner' });
        expect(assets.get(7)).to.equal(entry);
        assets.delete(8);
        scenes[0].data.entities.other = {
            components: { script: { scripts: { other: { attributes: { ids: [7] } } } } }
        };
        await sync({ ids: [7], owner: 'owner' });
        expect(assets.get(7)).to.equal(entry);
    });

    it('serializes Undo behind a pending deletion and restores the original bytes and ID', async () => {
        const { assets, entry, scenes, store } = fixture();
        const remove = store.assetDelete;
        let undo: Promise<void>;
        const { sync } = createTimelineAssets({
            ...store,
            assetDelete: async (ids) => {
                scenes[0].data.entities.owner = binding;
                undo = sync({ ids: [7], owner: 'owner' });
                return remove(ids);
            }
        });
        await sync({ ids: [7], owner: 'owner' });
        await undo;
        expect(assets.get(7)).to.deep.equal(entry);
        expect(assets.get(7).part).to.equal(entry.part);
    });

    it('ignores mismatched owners and incomplete scenes, and recovers after a delete failure', async () => {
        const { assets, entry, scenes, store } = fixture();
        let calls = 0;
        const { sync } = createTimelineAssets({
            ...store,
            assetDelete: async (ids) => {
                if (++calls === 1) throw Error('delete failed');
                return store.assetDelete(ids);
            }
        });
        await sync({ ids: [7], owner: 'other' });
        const scene = scenes.pop();
        await sync({ ids: [7], owner: 'owner' });
        expect(calls).to.equal(0);
        scenes.push(scene);
        await sync({ ids: [7], owner: 'owner' }).then(
            () => expect.fail('expected rejection'),
            (e) => expect(e.message).to.equal('delete failed')
        );
        expect(assets.get(7)).to.equal(entry);
        await sync({ ids: [7], owner: 'owner' });
        expect(assets.has(7)).to.equal(false);
        scene.data.entities.other = binding;
        await sync({ ids: [7], owner: 'other' });
        expect(assets.has(7)).to.equal(false);
    });
});
