import { expect } from 'chai';
import { describe, it } from 'mocha';

import { componentEntityFields, isScriptAttr, isWhole } from '../../../../src/backend/templates/schema';

import { schema } from './helpers';

const path = (s: string) => ['entities', 'e', ...s.split('.')];

describe('template schema', () => {
    it('compares fields the schema marks whole as a whole', () => {
        expect(isWhole(schema, path('position'))).to.equal(true);
        expect(isWhole(schema, path('components.light.color'))).to.equal(true);
        expect(isWhole(schema, path('name'))).to.equal(false);
        expect(isWhole(schema, path('children'))).to.equal(false);
    });

    it('treats every path under a script attribute as the attribute’s', () => {
        expect(isScriptAttr(schema, path('components.script.scripts.s.attributes.a'))).to.equal(true);
        expect(isScriptAttr(schema, path('components.script.scripts.s.attributes.a.0.b'))).to.equal(true);
        expect(isScriptAttr(schema, path('components.script.scripts.s.attributes'))).to.equal(false);
    });

    it('takes any array key but an operator or an array method as an index', () => {
        expect(isWhole(schema, path('position.x'))).to.equal(false);
        expect(isWhole(schema, path('components.light.color.0'))).to.equal(false);
    });

    it('finds nothing through a missing or empty key', () => {
        expect(isWhole(schema, path('components.nope.color'))).to.equal(false);
        expect(isWhole(schema, ['entities', '', 'position'])).to.equal(false);
        expect(isWhole(schema, [])).to.equal(false);
    });

    it('lists the component fields that reference an entity', () => {
        expect(componentEntityFields(schema, 'render')).to.deep.equal(['rootBone']);
        expect(componentEntityFields(schema, 'button')).to.deep.equal(['imageEntity']);
        expect(componentEntityFields(schema, 'joint')).to.deep.equal(['entityA', 'entityB']);
        expect(componentEntityFields(schema, 'light')).to.deep.equal([]);
        expect(componentEntityFields(schema, 'nope')).to.deep.equal([]);
    });
});
