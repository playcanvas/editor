import { readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { readArchive, writeArchive } from '../../src/backend/archive';

type Asset = { id: number; revision?: number; file?: { filename?: string } | null };

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

const scenes = json('static/project/scenes.json');
const assets: Record<string, Asset> = json('static/project/assets.json');

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

describe('project archive', () => {
    // a fork is the project's export staged as an import, so what is written must read back whole
    it('reads back the project, scenes, assets and files it was written with', () => {
        const project = { id: 1, name: 'Copy', description: 'forked', private: false, settings: { engineV2: true } };
        const withFile = Object.values(assets).filter((a) => a.file?.filename);
        const files: [number, Record<string, unknown>][] = withFile.map((a) => [
            Number(a.id),
            { part: { filename: a.file.filename, type: 'application/octet-stream', bytes: bytes(`asset ${a.id}`) } }
        ]);

        const archive = readArchive(writeArchive(project, scenes, assets, files));

        expect(archive.project).to.deep.equal(project);
        expect(archive.scenes).to.deep.equal(scenes);
        expect(archive.assets).to.deep.equal(assets);
        for (const a of withFile) {
            const path = `files/assets/${a.id}/${a.revision ?? 1}/${a.file.filename}`;
            expect(new TextDecoder().decode(archive.files[path])).to.equal(`asset ${a.id}`);
        }
    });

    it('stores only the files of assets that name one', () => {
        const docs = { 1: { file: { filename: 'a.png' }, revision: 2 }, 2: { file: null }, 3: {} };
        const part = { filename: 'x', type: 'image/png', bytes: bytes('x') };
        const files: [number, Record<string, unknown>][] = [
            [1, { part }],
            [2, { part }],
            [3, { part }],
            [4, { part }],
            [5, {}]
        ];

        const archive = readArchive(writeArchive({ id: 1 }, {}, docs, files));

        expect(Object.keys(archive.files).filter((name) => name.startsWith('files/'))).to.deep.equal([
            'files/assets/1/2/a.png'
        ]);
    });
});
