import { expect } from 'chai';
import { afterEach, describe, it } from 'mocha';

import { EntityStore, sceneTemplate, templateScene } from '../../../../src/backend/templates/store';

import { countIds, ctx, ent, entities, instanceOf, randomIds } from './helpers';

const TEMPLATE = entities(ent('tr', null, ['ta']), ent('ta', 'tr'));

// template 11 holds an instance of template 10
const holder = () => {
    const root = ent('hr', null, []);
    const nested = instanceOf('h', 10, TEMPLATE, 'hr');
    root.children.push('h-tr');
    return entities(root, ...Object.values(nested));
};

const build = () => {
    const scene = entities(
        ent('s', null, ['i1-tr', 'i2-tr']),
        ...Object.values(instanceOf('i1', 10, TEMPLATE, 's')),
        ...Object.values(instanceOf('i2', 10, TEMPLATE, 's'))
    );
    return new EntityStore(
        [{ id: '1', entities: scene }],
        10,
        [
            { id: '10', data: { entities: structuredClone(TEMPLATE) } },
            { id: '11', data: { entities: holder() } }
        ],
        ctx()
    ).populate();
};

afterEach(randomIds);

describe('template entity store', () => {
    it('names the scene a template’s entities stand in for', () => {
        expect(templateScene('11')).to.equal('template:11');
        expect(sceneTemplate('template:11')).to.equal('11');
        expect(sceneTemplate('11')).to.equal(null);
    });

    it('finds the template’s instances in scenes and in other templates', () => {
        const store = build();
        expect(store.mainRoots.map((r) => r.resource_id)).to.deep.equal(['i1-tr', 'i2-tr', 'h-tr']);
        expect(store.sceneOf['h-tr']).to.equal('template:11');
        expect(store.sceneOf['i1-tr']).to.equal('1');
        expect(store.sceneOf.tr).to.equal('template');
        expect(store.origMaps['i1-tr']).to.deep.equal({ 'i1-tr': 'tr', 'i1-ta': 'ta' });
    });

    it('maps each instance entity to its template entity, and the template’s to themselves', () => {
        const store = build();
        expect(store.templateOf).to.deep.include({ tr: 'tr', ta: 'ta', 'i1-ta': 'ta', 'i2-ta': 'ta' });
        expect(store.roots['i1-tr'].idByTemplate).to.deep.equal({ tr: 'i1-tr', ta: 'i1-ta' });
        expect(store.inTemplate('ta').resource_id).to.equal('ta');
    });

    it('gives an entity added as an override a fresh template id', () => {
        countIds();
        const store = build();
        const added = ent('extra', 'i1-tr');
        store.addToRoot(store.roots['i1-tr'], added, undefined);
        expect(store.templateOf.extra).to.equal('id-1');
        expect(store.roots['i1-tr'].byTemplate['id-1']).to.equal(added);
    });

    it('tracks what changes in instances nested in other templates', () => {
        const store = build();
        const added = ent('new', 'h-ta');
        store.addedToInstance(added, 'h-tr', 'ta');
        expect(store.addedIn).to.deep.equal({ 11: { new: 'h-tr' } });
        expect(store.templateOf.new).to.equal('ta');

        store.deletedFromInstance(store.byId['h-ta'], 'h-tr');
        expect(store.deletedIn).to.deep.equal({ 11: { 'h-ta': 'h-tr' } });
        expect(store.byId['h-ta']).to.equal(undefined);

        // the map keeps it, so the deletion can be reverted
        expect(store.templateOf['h-ta']).to.equal('ta');
    });

    it('adds to and deletes from the template itself', () => {
        const store = build();
        store.addedToTemplate(ent('tn', 'tr'));
        expect(store.inTemplate('tn').resource_id).to.equal('tn');
        store.deletedFromTemplate(store.byId.ta);
        expect(store.inTemplate('ta')).to.equal(undefined);
        expect(store.template.entities.map((e) => e.resource_id)).to.deep.equal(['tr', 'tn']);
    });
});
