import { readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { Schema } from '../../src/editor-api/schema';

type Entity = { name: string; components: Record<string, Record<string, unknown>> };

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

const schema = new Schema(json('src/json/editor-schema.json'));
const project = json('static/project/project.json');
const scenes = json('static/project/scenes.json');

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

    it('keeps the scene settings at the schema defaults', () => {
        for (const scene of Object.values(scenes) as { settings: Record<string, unknown> }[]) {
            expect(scene.settings).to.deep.equal({
                physics: schema.scene.getDefaultPhysicsSettings(),
                render: schema.scene.getDefaultRenderSettings(),
                priority_scripts: null
            });
        }
    });

    it('keeps the starter entities at the schema component defaults', () => {
        const [scene] = Object.values(scenes) as { entities: Record<string, Entity> }[];
        const entities = Object.values(scene.entities);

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
        for (const [key, scene] of Object.entries(scenes) as [string, { id: string; project_id: number }][]) {
            expect(scene.id).to.equal(key);
            expect(scene.project_id).to.equal(project.id);
        }
    });
});
