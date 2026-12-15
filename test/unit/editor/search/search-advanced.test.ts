import { expect } from 'chai';
import { describe, it } from 'mocha';

import {
    getMap,
    searchCharsContains,
    searchItems,
    searchStringEditDistance,
    searchStringTokenize
} from '../../../../src/editor/search/search-advanced';

const entity = (data: object) => ({ entity: { _data: data } });

describe('searchStringEditDistance', () => {
    it('returns the levenshtein distance', () => {
        expect(searchStringEditDistance('kitten', 'sitting')).to.equal(3);
        expect(searchStringEditDistance('camera', 'camra')).to.equal(1);
        expect(searchStringEditDistance('abc', 'abc')).to.equal(0);
    });

    it('returns the other length when one string is empty', () => {
        expect(searchStringEditDistance('', 'abc')).to.equal(3);
        expect(searchStringEditDistance('abcd', '')).to.equal(4);
    });
});

describe('searchCharsContains', () => {
    it('counts characters of a that appear in b', () => {
        expect(searchCharsContains('abc', 'cxa')).to.equal(2);
        expect(searchCharsContains('aab', 'a')).to.equal(2);
        expect(searchCharsContains('xyz', 'abc')).to.equal(0);
    });

    it('returns the full length for equal strings', () => {
        expect(searchCharsContains('box', 'box')).to.equal(3);
    });
});

describe('searchStringTokenize', () => {
    it('splits camelCase and acronyms', () => {
        expect(searchStringTokenize('mainCameraEntity')).to.deep.equal(['main', 'camera', 'entity']);
        expect(searchStringTokenize('upperCASE123')).to.deep.equal(['upper', 'case123']);
    });

    it('splits on spaces, dashes and underscores', () => {
        expect(searchStringTokenize('Main Camera-left_eye')).to.deep.equal(['main', 'camera', 'left', 'eye']);
    });

    it('returns no tokens for separators only', () => {
        expect(searchStringTokenize('')).to.deep.equal([]);
        expect(searchStringTokenize(' - _ ')).to.deep.equal([]);
    });
});

describe('getMap', () => {
    const a = entity({
        tags: ['Player', 'hero'],
        components: { _keys: ['Camera', 'script'], _data: { script: { _data: { order: ['PlayerMove'] } } } }
    });
    const b = entity({ tags: [], components: { _keys: ['light'], _data: {} } });
    const items: [string, unknown][] = [
        ['A', a],
        ['B', b]
    ];

    it('returns items unchanged for Name', () => {
        expect(getMap(items, 'Name')).to.equal(items);
    });

    it('maps each component, script and tag to its lowercased name', () => {
        expect(getMap(items, 'Component Type')).to.deep.equal([
            ['camera', a],
            ['script', a],
            ['light', b]
        ]);
        expect(getMap(items, 'Script Name')).to.deep.equal([['playermove', a]]);
        expect(getMap(items, 'Tags')).to.deep.equal([
            ['player', a],
            ['hero', a]
        ]);
    });

    it('returns undefined for an unknown key', () => {
        expect(getMap(items, 'Other')).to.equal(undefined);
    });
});

describe('searchItems', () => {
    const items: [string, string][] = [
        ['Main Camera', 'main'],
        ['Camera', 'cam'],
        ['Light', 'light'],
        ['CameraRig', 'rig']
    ];

    it('returns nothing for an empty or blank search', () => {
        expect(searchItems(items, '', {})).to.deep.equal([]);
        expect(searchItems(items, '   ', {})).to.deep.equal([]);
        expect(searchItems(items, null as unknown as string, {})).to.deep.equal([]);
        expect(searchItems(items, '-_', {})).to.deep.equal([]);
    });

    it('matches substrings case-insensitively, earliest match first then shortest name', () => {
        expect(searchItems(items, 'CAMERA', {})).to.deep.equal(['cam', 'rig', 'main']);
    });

    it('requires every search token to match when not fuzzy', () => {
        expect(searchItems(items, 'main camera', {})).to.deep.equal(['main']);
        expect(searchItems(items, 'camra', {})).to.deep.equal([]);
    });

    it('limits the number of results', () => {
        expect(searchItems(items, 'camera', { limitResults: 2 })).to.deep.equal(['cam', 'rig']);
    });

    it('works without args', () => {
        expect(searchItems(items, 'light', undefined)).to.deep.equal(['light']);
    });

    describe('fuzzy', () => {
        it('tolerates typos within the edit distance tolerance', () => {
            expect(searchItems(items, 'camra', { fuzzy: true })).to.have.members(['cam', 'rig', 'main']);
            expect(searchItems(items, 'xyz', { fuzzy: true })).to.deep.equal([]);
        });

        it('ranks direct substring hits before typo matches', () => {
            const list: [string, string][] = [
                ['Camra', 'typo'],
                ['Camera', 'exact']
            ];
            expect(searchItems(list, 'camera', { fuzzy: true })).to.deep.equal(['exact', 'typo']);
        });

        it('matches tokens in any order and ranks by token position', () => {
            const list: [string, string][] = [
                ['leftEyeCamera', 'left'],
                ['cameraLeftEye', 'camera'],
                ['Light', 'light']
            ];
            expect(searchItems(list, 'camera left', { fuzzy: true })).to.deep.equal(['camera', 'left']);
        });

        it('matches a token prefix', () => {
            const list: [string, string][] = [
                ['playerController', 'player'],
                ['enemy', 'enemy']
            ];
            expect(searchItems(list, 'contr play', { fuzzy: true })).to.deep.equal(['player']);
        });
    });
});
