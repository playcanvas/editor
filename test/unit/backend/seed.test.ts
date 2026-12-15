import { existsSync, readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

type Entity = { components: Record<string, Record<string, any>> };
type Scene = { id: string; project_id: number; entities: Record<string, Entity>; settings: Record<string, any> };
type Asset = {
    id: number;
    path: number[];
    revision?: number;
    file?: { filename: string } | null;
    data: Record<string, any> | null;
};

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

const project = json('static/project/project.json');
const scenes: Record<string, Scene> = json('static/project/scenes.json');
const assets: Record<string, Asset> = json('static/project/assets.json');

// asset ids a seeded document points at
const entityRefs = (e: Entity) => [e.components.render?.asset, ...(e.components.render?.materialAssets ?? [])];
const assetRefs = (a: Asset) => [...a.path, ...(a.data?.textures ?? [])];

describe('seeded project', () => {
    it('keys each scene by its id and places it in the project', () => {
        for (const [key, scene] of Object.entries(scenes)) {
            expect(scene.id).to.equal(key);
            expect(scene.project_id).to.equal(project.id);
        }
    });

    it('keys each asset by its id', () => {
        for (const [key, asset] of Object.entries(assets)) {
            expect(String(asset.id)).to.equal(key);
        }
    });

    it('seeds every asset the scenes and assets point at', () => {
        const refs = [
            ...Object.values(scenes).flatMap((s) => [
                s.settings.render.skybox,
                ...Object.values(s.entities).flatMap(entityRefs)
            ]),
            ...Object.values(assets).flatMap(assetRefs)
        ].filter((id) => id !== null && id !== undefined);
        expect(refs.filter((id) => !assets[String(id)])).to.deep.equal([]);
    });

    it('ships the file of every seeded asset that has one', () => {
        const missing = Object.values(assets)
            .filter((a) => a.file?.filename)
            .map((a) => `static/project/files/assets/${a.id}/${a.revision ?? 1}/${a.file.filename}`)
            .filter((path) => !existsSync(path));
        expect(missing).to.deep.equal([]);
    });
});
