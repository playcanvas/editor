import { expect } from 'chai';
import { describe, it } from 'mocha';

import { collectFolderTargets, planFlagChanges } from '../../../src/editor/assets/folder-flags';

type Data = { id: number; type?: string; path?: unknown; exclude?: boolean; preload?: boolean };

const asset = (data: Data) => ({
    data,
    get: (path: string) => (data as Record<string, unknown>)[path]
});

type TestAsset = ReturnType<typeof asset>;

const ids = (assets: TestAsset[]) => assets.map((a) => a.data.id);

// root folder 1 holds folder 2, which holds folder 3; folder 4 is a sibling of 1
const tree = () => {
    const folders = {
        a: asset({ id: 1, type: 'folder', path: [] }),
        b: asset({ id: 2, type: 'folder', path: [1] }),
        c: asset({ id: 3, type: 'folder', path: [1, 2] }),
        d: asset({ id: 4, type: 'folder', path: [] })
    };
    const files = [
        asset({ id: 10, type: 'texture', path: [1] }),
        asset({ id: 11, type: 'material', path: [1, 2] }),
        asset({ id: 12, type: 'model', path: [1, 2, 3] }),
        asset({ id: 13, type: 'texture', path: [4] }),
        asset({ id: 14, type: 'texture', path: [] })
    ];
    return { folders, all: [...Object.values(folders), ...files] };
};

describe('collectFolderTargets', () => {
    it('collects everything inside a folder, subfolders included', () => {
        const { folders, all } = tree();
        expect(ids(collectFolderTargets([folders.a], all, () => true))).to.deep.equal([2, 3, 10, 11, 12]);
    });

    it('collects only what is inside a subfolder', () => {
        const { folders, all } = tree();
        expect(ids(collectFolderTargets([folders.b], all, () => true))).to.deep.equal([3, 11, 12]);
    });

    it('collects an asset under two selected folders once', () => {
        const { folders, all } = tree();
        expect(ids(collectFolderTargets([folders.a, folders.b], all, () => true))).to.deep.equal([2, 3, 10, 11, 12]);
    });

    it('collects from unrelated folders together', () => {
        const { folders, all } = tree();
        expect(ids(collectFolderTargets([folders.c, folders.d], all, () => true))).to.deep.equal([12, 13]);
    });

    it('leaves out what the filter rejects', () => {
        const { folders, all } = tree();
        const targets = collectFolderTargets([folders.a], all, (a) => a.get('type') !== 'folder');
        expect(ids(targets)).to.deep.equal([10, 11, 12]);
    });

    it('matches folder ids whether a path holds them as numbers or strings', () => {
        const folder = asset({ id: 1, type: 'folder', path: [] });
        const inside = asset({ id: 2, type: 'texture', path: ['1'] });
        expect(ids(collectFolderTargets([folder], [folder, inside], () => true))).to.deep.equal([2]);
    });

    it('skips assets without a path and collects nothing for no folders', () => {
        const { folders, all } = tree();
        const loose = asset({ id: 20, type: 'texture' });
        expect(ids(collectFolderTargets([folders.a], [loose], () => true))).to.deep.equal([]);
        expect(ids(collectFolderTargets([], all, () => true))).to.deep.equal([]);
    });
});

describe('planFlagChanges', () => {
    it('plans only the assets whose flag differs, keeping what each had', () => {
        const targets = [asset({ id: 1, exclude: true }), asset({ id: 2, exclude: false }), asset({ id: 3 })];
        expect(planFlagChanges(targets, 'exclude', true)).to.deep.equal([
            { id: 2, previous: false },
            { id: 3, previous: undefined }
        ]);
        expect(planFlagChanges(targets, 'exclude', false)).to.deep.equal([{ id: 1, previous: true }]);
    });

    it('plans nothing when every asset already has the value', () => {
        const targets = [asset({ id: 1, preload: true }), asset({ id: 2, preload: true })];
        expect(planFlagChanges(targets, 'preload', true)).to.deep.equal([]);
    });

    it('reads only the flag it writes', () => {
        const targets = [asset({ id: 1, exclude: true, preload: false })];
        expect(planFlagChanges(targets, 'preload', true)).to.deep.equal([{ id: 1, previous: false }]);
    });
});
