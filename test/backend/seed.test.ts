import { existsSync, readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { Schema } from '../../src/editor-api/schema';

type Entity = { name: string; template_id?: number; components: Record<string, Record<string, unknown>> };
type Scene = { id: string; name: string; project_id: number; entities: Record<string, Entity>; settings: Record<string, any> };
type Asset = { id: number; type: string; path: number[]; revision?: number; file?: { filename: string } | null; data: Record<string, any> | null };

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

const schema = new Schema(json('src/json/editor-schema.json'));
const project = json('static/project/project.json');
const scenes: Record<string, Scene> = json('static/project/scenes.json');
const assets: Record<string, Asset> = json('static/project/assets.json');

const starter = Object.values(scenes).find((s) => s.name === 'Untitled');
const showcase = scenes['1'];

// asset ids a seeded document points at
const MAP = /Map$|^cubeMap$|^containerAsset$/;
const entityRefs = (e: Entity) => [
    e.template_id,
    e.components.render?.asset,
    ...((e.components.render?.materialAssets as number[]) ?? [])
];
const assetRefs = (a: Asset) => [
    ...a.path,
    ...Object.entries(a.data ?? {}).flatMap(([k, v]) => (MAP.test(k) ? [v] : k === 'textures' ? v : []))
];

// where the starter project deliberately differs from the schema defaults, as the backend's
// new-project values do
const PROJECT_OVERRIDES = { engineV2: true, powerPreference: 'high-performance', useGamepads: false };

const COMPONENT_OVERRIDES: Record<string, Record<string, Record<string, unknown>>> = {
    Root: {},
    Camera: { camera: {} },
    Light: { light: { castShadows: true } },
    Box: { render: { type: 'box', materialAssets: [null] } },
    Plane: { render: { type: 'plane', materialAssets: [null] } }
};

describe('seeded project', () => {
    it('keeps the project settings at the schema defaults', () => {
        expect(project.settings).to.deep.equal({ ...schema.settings.getDefaultProjectSettings(), ...PROJECT_OVERRIDES });
    });

    it('keeps the starter scene settings at the schema defaults', () => {
        expect(starter.settings).to.deep.equal({
            physics: schema.scene.getDefaultPhysicsSettings(),
            render: schema.scene.getDefaultRenderSettings(),
            priority_scripts: null
        });
    });

    it('keeps the starter entities at the schema component defaults', () => {
        const entities = Object.values(starter.entities);

        expect(entities.map((e) => e.name)).to.have.members(Object.keys(COMPONENT_OVERRIDES));
        for (const { name, components } of entities) {
            const expected = Object.fromEntries(
                Object.entries(COMPONENT_OVERRIDES[name]).map(([type, extra]) => [
                    type,
                    { ...schema.components.getDefaultData(type), ...extra }
                ])
            );
            expect(components, name).to.deep.equal(expected);
        }
    });

    it('keys each scene by its id and places it in the project', () => {
        for (const [key, scene] of Object.entries(scenes)) {
            expect(scene.id).to.equal(key);
            expect(scene.project_id).to.equal(project.id);
        }
    });

    it('opens on the showcase scene, with the starter beside it', () => {
        expect(showcase.name).to.equal('Workshop');
        expect(starter.id).to.not.equal('1');
    });

    it('seeds every asset the showcase and its assets point at', () => {
        const refs = [
            showcase.settings.render.skybox,
            ...Object.values(showcase.entities).flatMap(entityRefs),
            ...Object.values(assets).flatMap(assetRefs)
        ].filter((id) => id !== null && id !== undefined);
        const missing = refs.filter((id) => !assets[String(id)]);
        expect(missing).to.deep.equal([]);
    });

    it('ships the file of every seeded asset that has one', () => {
        const missing = Object.values(assets)
            .filter((a) => a.file?.filename)
            .map((a) => `static/project/files/assets/${a.id}/${a.revision ?? 1}/${a.file.filename}`)
            .filter((path) => !existsSync(path));
        expect(missing).to.deep.equal([]);
    });
});
