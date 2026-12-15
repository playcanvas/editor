import { expect } from 'chai';
import { afterEach, describe, it } from 'mocha';

import { standIn, UPDATE_SCENE } from '../../../../src/backend/templates/update';
import { TemplateError } from '../../../../src/backend/templates/util';

import { countIds, ctx, ent, entities, randomIds } from './helpers';

// the current template: Root > A (scripted), B
const current = () =>
    entities(
        ent('tr', null, ['ta', 'tb'], { name: 'Root' }),
        ent('ta', 'tr', [], {
            name: 'A',
            components: { light: { enabled: true }, script: { order: [], scripts: {} } }
        }),
        ent('tb', 'tr', [], { name: 'B' })
    );

afterEach(randomIds);

describe('template update', () => {
    it('keeps the current ids of entities matched by name under matched parents', () => {
        countIds();
        const updated = entities(
            ent('ur', null, ['ua', 'un'], { name: 'Root' }),
            ent('ua', 'ur', [], { name: 'A' }),
            ent('un', 'ur', [], { name: 'New' })
        );
        const res = standIn(current(), updated, 10, ctx());

        // the new entity gets a fresh id and B, dropped without scripts, is gone; the stand-in
        // instance copies the rest under new ids
        const root = res.scene.entities[res.rootId];
        expect(res.scene.id).to.equal(UPDATE_SCENE);
        expect(root.template_id).to.equal(10);
        expect(Object.values(root.template_ent_ids).sort()).to.deep.equal(['id-1', 'ta', 'tr']);
    });

    it('keeps components the update drops', () => {
        const updated = entities(
            ent('ur', null, ['ua'], { name: 'Root' }),
            ent('ua', 'ur', [], { name: 'A', components: { render: { enabled: true } } })
        );
        const res = standIn(current(), updated, 10, ctx());
        const a = Object.values(res.scene.entities).find((e) => e.name === 'A');
        expect(Object.keys(a.components)).to.deep.equal(['render', 'light', 'script']);
    });

    it('keeps a dropped entity with scripts, under the root', () => {
        const orig = current();
        orig.tr.children = ['tb'];
        orig.tb.children = ['ta'];
        orig.ta.parent = 'tb';
        const updated = entities(ent('ur', null, [], { name: 'Root' }));
        const res = standIn(orig, updated, 10, ctx());
        const names = Object.values(res.scene.entities).map((e) => e.name);
        expect(names).to.deep.equal(['Root', 'A']);
        const a = Object.values(res.scene.entities).find((e) => e.name === 'A');
        expect(a.parent).to.equal(res.rootId);
    });

    it('refuses an update without a root', () => {
        expect(() => standIn(current(), entities(ent('x', 'y')), 10, ctx())).to.throw(
            TemplateError,
            'No root entity found'
        );
    });
});
