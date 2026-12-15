import { expect } from 'chai';
import { describe, it } from 'mocha';

import { diff } from '../../../src/common/diff';

describe('diff', () => {
    it('returns undefined for equal values', () => {
        expect(diff(1, 1)).to.equal(undefined);
        expect(diff('a', 'a')).to.equal(undefined);
        expect(diff(null, null)).to.equal(undefined);
        expect(diff({}, {})).to.equal(undefined);
        expect(diff([], [])).to.equal(undefined);
        expect(diff({ a: { b: [1, { c: 2 }] } }, { a: { b: [1, { c: 2 }] } })).to.equal(undefined);
    });

    it('reports changed scalars as old/new', () => {
        expect(diff(1, 2)).to.deep.equal({ __old: 1, __new: 2 });
        expect(diff('a', 'b')).to.deep.equal({ __old: 'a', __new: 'b' });
    });

    it('reports type mismatches as old/new', () => {
        expect(diff(1, '1')).to.deep.equal({ __old: 1, __new: '1' });
        expect(diff(null, { a: 1 })).to.deep.equal({ __old: null, __new: { a: 1 } });
        expect(diff({ a: 1 }, [1])).to.deep.equal({ __old: { a: 1 }, __new: [1] });
    });

    it('marks added and deleted keys', () => {
        expect(diff({ a: 1, b: 2 }, { b: 2, c: 3 })).to.deep.equal({ a__deleted: 1, c__added: 3 });
    });

    it('keeps the full value of an added key', () => {
        const state = { name: 'Idle', loop: true, speed: 1 };
        expect(diff({ states: {} }, { states: { 1: state } })).to.deep.equal({ states: { '1__added': state } });
    });

    it('nests diffs of shared keys and omits unchanged ones', () => {
        const old = { a: 1, b: { c: 1, d: 2 } };
        const cur = { a: 1, b: { c: 5, d: 2 } };
        expect(diff(old, cur)).to.deep.equal({ b: { c: { __old: 1, __new: 5 } } });
    });

    describe('arrays', () => {
        it('marks unchanged positions with a blank op', () => {
            expect(diff([1, 2], [1, 3])).to.deep.equal([[' '], ['-', 2], ['+', 3]]);
        });

        it('appends extra old items as deleted and extra new items as added', () => {
            expect(diff([1, 2, 3], [1])).to.deep.equal([[' '], ['-', 2], ['-', 3]]);
            expect(diff([1], [1, 2])).to.deep.equal([[' '], ['+', 2]]);
        });

        // index based, so a reorder is reported as replacements
        it('compares by index, not by content', () => {
            expect(diff([1, 2], [2, 1])).to.deep.equal([
                ['-', 1],
                ['+', 2],
                ['-', 2],
                ['+', 1]
            ]);
        });

        it('replaces changed objects whole', () => {
            expect(diff([{ a: 1 }], [{ a: 2 }])).to.deep.equal([
                ['-', { a: 1 }],
                ['+', { a: 2 }]
            ]);
        });
    });

    describe('keysOnly', () => {
        const opts = { keysOnly: true };

        it('ignores scalar and type changes', () => {
            expect(diff(1, 2, opts)).to.equal(undefined);
            expect(diff({ a: 1 }, { a: 2 }, opts)).to.equal(undefined);
            expect(diff({ a: 1 }, { a: [1] }, opts)).to.equal(undefined);
        });

        it('still reports added and deleted keys, nested', () => {
            expect(diff({ a: { b: 1 } }, { a: { c: 1 } }, opts)).to.deep.equal({ a: { b__deleted: 1, c__added: 1 } });
        });

        it('marks structurally changed array items with ~', () => {
            expect(diff([{ a: 1 }, 1], [{ b: 1 }, 2], opts)).to.deep.equal([
                ['~', { a__deleted: 1, b__added: 1 }],
                [' ']
            ]);
        });

        it('still reports array length changes', () => {
            expect(diff([1], [1, 2], opts)).to.deep.equal([[' '], ['+', 2]]);
        });
    });
});
