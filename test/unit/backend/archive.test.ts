import { readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { readArchive, writeArchive } from '../../../src/backend/archive';

type Asset = { id: number; revision?: number; file?: { filename?: string } | null };

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

const scenes = json('static/project/scenes.json');
const assets: Record<string, Asset> = json('static/project/assets.json');

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

// each document without its sharedb fields
const unwrap = (docs: Record<string, object>) =>
    Object.fromEntries(
        Object.entries(docs).map(([id, { _type, _v, _m, ...doc }]: [string, Record<string, unknown>]) => [id, doc])
    );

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
        expect(unwrap(archive.scenes)).to.deep.equal(unwrap(scenes));
        // none were given thumbnails, so none keep the flag
        expect(unwrap(archive.assets)).to.deep.equal(
            unwrap(
                Object.fromEntries(
                    Object.entries(assets).map(([id, a]) => [
                        id,
                        'has_thumbnail' in a ? { ...a, has_thumbnail: false } : a
                    ])
                )
            )
        );
        for (const a of withFile) {
            const path = `files/assets/${a.id}/${a.revision ?? 1}/${a.file.filename}`;
            expect(new TextDecoder().decode(archive.files[path])).to.equal(`asset ${a.id}`);
        }
    });

    // hosted's import copies these from the archive, and sharedb can't load a document without them
    it('gives every scene and asset the sharedb fields hosted import keeps', () => {
        const archive = readArchive(writeArchive({ id: 1 }, { 5: { name: 'Main' } }, { 7: { name: 'a' } }, []));

        for (const doc of [archive.scenes[5], archive.assets[7]]) {
            expect(doc).to.include({ _type: 'http://sharejs.org/types/JSONv0', _v: 1 });
            expect(doc._m.ctime).to.be.a('number');
        }
    });

    // hosted's import fails a version 3 archive without its devlog
    it('carries the files hosted import requires of a version 3 archive', () => {
        const archive = readArchive(writeArchive({ id: 1 }, {}, {}, []));

        expect(Object.keys(archive.files)).to.include.members([
            'archive.json',
            'project.json',
            'scenes.json',
            'assets.json',
            'devlog.json'
        ]);
        expect(JSON.parse(new TextDecoder().decode(archive.files['devlog.json']))).to.deep.equal({});
    });

    // hosted's import reads all four sizes of every asset flagged `has_thumbnail`
    it('carries asset thumbnails where hosted import reads them, and clears the flag of any without', () => {
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
        const thumbs = { small: jpeg, medium: jpeg, large: jpeg, xlarge: jpeg };
        const docs = {
            1: { file: { filename: 'a.png' }, revision: 2, has_thumbnail: true },
            2: { file: { filename: 'b.png' }, has_thumbnail: true },
            3: { file: { filename: 'c.png' }, has_thumbnail: true }
        };
        const part = { filename: 'x', type: 'image/png', bytes: bytes('x') };

        const archive = readArchive(
            writeArchive({ id: 1 }, {}, docs, [
                [1, { part, thumbs }],
                [2, { part }],
                [3, { part, thumbs: { small: jpeg } }]
            ])
        );

        expect(Object.keys(archive.files).filter((name) => name.startsWith('thumbnails/assets/'))).to.have.members([
            'thumbnails/assets/1/2/small.jpg',
            'thumbnails/assets/1/2/medium.jpg',
            'thumbnails/assets/1/2/large.jpg',
            'thumbnails/assets/1/2/xlarge.jpg'
        ]);
        expect([
            archive.assets[1].has_thumbnail,
            archive.assets[2].has_thumbnail,
            archive.assets[3].has_thumbnail
        ]).to.deep.equal([true, false, false]);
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

    // hosted's export writes the project image at each size, and its import reads it from there
    it('keeps the project image at the paths a hosted archive carries it', () => {
        const image = new Uint8Array([0xff, 0xd8, 0xff]);

        const archive = readArchive(writeArchive({ id: 1 }, {}, {}, [], { s: image, xl: image }));

        expect(Object.keys(archive.files).filter((name) => name.startsWith('thumbnails/'))).to.have.members([
            'thumbnails/project/s.jpg',
            'thumbnails/project/xl.jpg'
        ]);
        expect(Object.keys(archive.images)).to.deep.equal(['s', 'xl']);
        expect([...archive.images.xl]).to.deep.equal([...image]);
        expect(readArchive(writeArchive({ id: 1 }, {}, {}, [])).images).to.deep.equal({});
    });
});
