import { expect } from 'chai';
import { afterEach, describe, it } from 'mocha';

import type { Conflict } from '../../../../src/backend/templates/types';
import {
    addToChildren,
    ancestorRoots,
    byKind,
    descendants,
    isEqual,
    isReorder,
    newNulls,
    remapAt,
    remapKeys,
    removeFromChildren,
    shortPath,
    syncReorder,
    toOps
} from '../../../../src/backend/templates/util';

import { countIds, ent, entities, randomIds } from './helpers';

afterEach(randomIds);

describe('template util', () => {
    describe('isEqual', () => {
        it('compares primitives loosely and NaN as equal', () => {
            expect(isEqual(1, '1')).to.equal(true);
            expect(isEqual(NaN, NaN)).to.equal(true);
            expect(isEqual(null, undefined)).to.equal(true);
            expect(isEqual(0, null)).to.equal(false);
        });

        it('compares objects by own keys and arrays by element', () => {
            expect(isEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).to.equal(true);
            expect(isEqual({ a: 1 }, { a: 1, b: undefined })).to.equal(false);
            expect(isEqual([1, 2], [2, 1])).to.equal(false);
            expect(isEqual([], {})).to.equal(false);
            expect(isEqual({ a: null }, {})).to.equal(false);
        });

        it('compares dates by time and regexps by source and flags', () => {
            expect(isEqual(new Date(5), new Date(5))).to.equal(true);
            expect(isEqual(/a/g, /a/g)).to.equal(true);
            expect(isEqual(/a/g, /a/i)).to.equal(false);
        });
    });

    describe('toOps', () => {
        it('replaces a value, inserting null for a missing template field', () => {
            const ops = toOps(
                [
                    { id: 'e', path: 'position', src: [1, 2, 3], dst: [0, 0, 0] },
                    { id: 'e', path: 'template_id', dst: 5 },
                    { id: 'e', path: 'name', dst: 'gone' }
                ],
                []
            );
            expect(ops).to.deep.equal([
                { p: ['entities', 'e', 'position'], oi: [1, 2, 3], od: [0, 0, 0] },
                { p: ['entities', 'e', 'template_id'], oi: null, od: 5 },
                { p: ['entities', 'e', 'name'], od: 'gone' }
            ]);
        });

        it('adds and deletes whole entities under the start path', () => {
            const e = ent('e', 'p');
            expect(toOps([{ id: 'e', src: e, kind: 'add' }], ['data'])).to.deep.equal([
                { p: ['data', 'entities', 'e'], oi: e }
            ]);
            expect(toOps([{ id: 'e', dst: e, kind: 'delete' }], [])).to.deep.equal([{ p: ['entities', 'e'], od: e }]);
        });

        it('turns a list change into deletes, then inserts and moves', () => {
            const ops = toOps(
                [{ id: 'p', path: 'children', serialize: true, src: ['c', 'a', 'd'], dst: ['a', 'b', 'c'] }],
                []
            );
            expect(ops).to.deep.equal([
                { p: ['entities', 'p', 'children', 1], ld: 'b' },
                { p: ['entities', 'p', 'children', 1], lm: 0 },
                { p: ['entities', 'p', 'children', 2], li: 'd' }
            ]);
        });

        it('replaces a list of objects element by element', () => {
            const ops = toOps(
                [{ id: 'p', path: 'x', serialize: true, src: [{ a: 1 }], dst: [{ a: 0 }, { a: 2 }] }],
                []
            );
            expect(ops).to.deep.equal([
                { p: ['entities', 'p', 'x', 1], ld: { a: 2 } },
                { p: ['entities', 'p', 'x', 0], ld: { a: 0 } },
                { p: ['entities', 'p', 'x', 0], li: { a: 1 } }
            ]);
        });

        it('moves every list delete before the other ops', () => {
            const ops = toOps(
                [
                    { id: 'a', path: 'name', src: 'x', dst: 'y' },
                    { id: 'p', path: 'children', serialize: true, src: [], dst: ['c'] }
                ],
                []
            );
            expect(ops.map((op) => Object.keys(op)[1])).to.deep.equal(['ld', 'oi']);
        });

        it('merges the elements of one json array attribute into a single list change', () => {
            countIds();
            const path = 'components.script.scripts.cfg.attributes.list';
            const full = { src: [{ n: 1 }, { n: 2 }, { n: 3 }], dst: [{ n: 0 }, { n: 2 }, { n: 3 }] };
            const list: Conflict[] = [
                { key: 'k1', id: 'e', path: `${path}.0`, src: { n: 1 }, dst: { n: 0 }, full },
                { key: 'k2', id: 'e', path: `${path}.2`, missingSrc: true, dst: { n: 3 }, full }
            ];
            const ops = toOps(list, []);
            expect(ops).to.deep.equal([
                { p: ['entities', 'e', ...path.split('.'), 2], ld: { n: 3 } },
                { p: ['entities', 'e', ...path.split('.'), 1], ld: { n: 2 } },
                { p: ['entities', 'e', ...path.split('.'), 0], ld: { n: 0 } },
                { p: ['entities', 'e', ...path.split('.'), 0], li: { n: 1 } },
                { p: ['entities', 'e', ...path.split('.'), 1], li: { n: 2 } }
            ]);
        });
    });

    describe('id maps', () => {
        it('nulls references a map has no id for', () => {
            const e = { a: 'x', b: ['x', 'y'], c: '' } as Record<string, unknown>;
            remapAt(e, [['a'], ['b'], ['c']], { x: 'X' });
            expect(e).to.deep.equal({ a: 'X', b: ['X', null], c: '' });
        });

        it('gives unmapped keys fresh ids, the same ones each time for one map', () => {
            countIds();
            const map = { a: 'A' };
            expect(remapKeys({ a: 't1', b: 't2' }, map)).to.deep.equal({ A: 't1', 'id-1': 't2' });
            expect(remapKeys({ b: 't3' }, map)).to.deep.equal({ 'id-1': 't3' });
            expect(remapKeys({ b: 't4' }, { a: 'A' })).to.deep.equal({ 'id-2': 't4' });
        });
    });

    describe('hierarchy', () => {
        it('lists an entity and everything under it once, skipping missing children', () => {
            const byId = entities(
                ent('r', null, ['a', 'b', 'gone']),
                ent('a', 'r', ['c']),
                ent('b', 'r', ['c']),
                ent('c', 'a')
            );
            expect(descendants(byId.r, byId).list.map((e) => e.resource_id)).to.deep.equal(['r', 'a', 'c', 'b']);
            expect(descendants(undefined, byId).list).to.deep.equal([]);
        });

        it('finds the instance roots above an entity, nearest first', () => {
            const byId = entities(
                ent('big', null, ['small'], { template_ent_ids: {} }),
                ent('small', 'big', ['e'], { template_ent_ids: {} }),
                ent('e', 'small')
            );
            expect(ancestorRoots(byId, 'e').map((e) => e.resource_id)).to.deep.equal(['small', 'big']);
        });

        it('puts adds first and deletes last', () => {
            const list: Conflict[] = [{ id: 'd', kind: 'delete' }, { id: 'r' }, { id: 'a', kind: 'add' }];
            expect(byKind(list).map((c) => c.id)).to.deep.equal(['a', 'r', 'd']);
        });

        it('inserts an id where src had it, or drops it, starting from dst', () => {
            const add: Conflict = { src: ['a', 'x', 'b'], dst: ['a', 'b', 'c'] };
            addToChildren(add, 'x');
            expect(add.src).to.deep.equal(['a', 'x', 'b', 'c']);
            const rm: Conflict = { src: [], dst: ['a', 'x'] };
            removeFromChildren(rm, 'x');
            expect(rm.src).to.deep.equal(['a']);
        });

        it('takes src’s order for shared elements and keeps dst’s own at their indexes', () => {
            expect(syncReorder(['c', 'b', 'a'], ['a', 'x', 'b', 'c'])).to.deep.equal(['c', 'x', 'b', 'a']);
            expect(isReorder(['a', 'b'], ['b', 'a'])).to.equal(true);
            expect(isReorder(['a', 'b'], ['a', 'c'])).to.equal(false);
        });
    });

    it('flags a reference a remap turned into null', () => {
        expect(newNulls('a', null)).to.equal(true);
        expect(newNulls(null, null)).to.equal(false);
        expect(newNulls(['a', 'b'], ['a', null])).to.equal(true);
    });

    it('names the element of a json array attribute a property path is in', () => {
        expect(shortPath('components.script.scripts.s.attributes.list.2.ent')).to.equal(
            'components.script.scripts.s.attributes.list.2'
        );
        expect(shortPath('components.script.scripts.s.attributes.point.ent')).to.equal(false);
    });
});
