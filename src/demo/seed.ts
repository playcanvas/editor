import { Guid } from '@/editor-api/guid';
import type { Schema } from '@/editor-api/schema';

import {
    BRANCH_ID,
    PROJECT_ID,
    PROJECT_PRIVATE_SETTINGS_ID,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    PROJECT_USER_SETTINGS_ID,
    SCENE_ID,
    SCENE_NAME,
    SCENE_UNIQUE_ID,
    SCENE_VERSION,
    USER_DATA_ID,
    USER_ID,
    USER_SETTINGS_ID
} from './config-base';

export type SeedDoc = { collection: string; id: string; data: Record<string, unknown> };

/**
 * A starter entity, matching the shape `Entity` builds in editor-api.
 *
 * @param name - The entity name.
 * @param id - The entity resource id.
 * @param parent - The parent resource id, or null for the root.
 * @param extra - Fields that deviate from a blank entity.
 * @returns The entity data.
 */
const entity = (name: string, id: string, parent: string | null, extra: Record<string, unknown> = {}) => ({
    name,
    resource_id: id,
    parent,
    children: [],
    enabled: true,
    tags: [],
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    components: {},
    template: null,
    template_id: null,
    template_ent_ids: null,
    ...extra
});

/**
 * Builds the Root/Camera/Light/Box/Plane hierarchy the backend gives a new project. Component data
 * is read from the schema so it cannot drift; only the starter scene's deliberate deviations from
 * the schema defaults are spelled out here.
 *
 * @param schema - The editor schema.
 * @returns The scene document's `entities` map.
 */
const hierarchy = (schema: Schema) => {
    const root = Guid.create();
    const camera = Guid.create();
    const light = Guid.create();
    const box = Guid.create();
    const plane = Guid.create();

    const render = (type: string) => ({
        ...schema.components.getDefaultData('render'),
        type,
        materialAssets: [null]
    });

    return {
        [root]: entity('Root', root, null, { children: [camera, light, box, plane] }),
        [camera]: entity('Camera', camera, root, {
            position: [4, 3.5, 4],
            rotation: [-30, 45, 0],
            components: { camera: schema.components.getDefaultData('camera') }
        }),
        [light]: entity('Light', light, root, {
            position: [2, 2, -2],
            rotation: [45, 135, 0],
            components: { light: { ...schema.components.getDefaultData('light'), castShadows: true } }
        }),
        [box]: entity('Box', box, root, { position: [0, 0.5, 0], components: { render: render('box') } }),
        [plane]: entity('Plane', plane, root, { scale: [8, 1, 8], components: { render: render('plane') } })
    };
};

/**
 * The sharedb documents the editor expects to already exist: the scene, the four settings scopes
 * and this user's per-scene camera state. Envelope fields mirror what the backend stores.
 *
 * @param schema - The editor schema.
 * @returns The documents to create in the in-page backend.
 */
export const createSeed = (schema: Schema): SeedDoc[] => {
    const created = new Date().toISOString();

    // the Schema API only exposes asset/scene/settings, so read user_data's default off the catalog
    const documents = schema.schema.documents as { user_data: { properties: { cameras: { default: unknown } } } };
    const cameras = documents.user_data.properties.cameras.default;

    return [
        {
            collection: 'scenes',
            id: SCENE_UNIQUE_ID,
            data: {
                name: SCENE_NAME,
                item_id: SCENE_ID,
                branch_id: BRANCH_ID,
                checkpoint_id: 0,
                created,
                scene: Number(SCENE_UNIQUE_ID),
                project_id: PROJECT_ID,
                owner_id: USER_ID,
                version: SCENE_VERSION,
                entities: hierarchy(schema),
                settings: {
                    physics: schema.scene.getDefaultPhysicsSettings(),
                    render: schema.scene.getDefaultRenderSettings(),
                    priority_scripts: null
                }
            }
        },
        {
            collection: 'settings',
            id: PROJECT_SETTINGS_ID,
            data: {
                name: 'project',
                project: PROJECT_ID,
                item_id: PROJECT_SETTINGS_ID,
                branch_id: BRANCH_ID,
                checkpoint_id: 0,
                ...PROJECT_SETTINGS
            }
        },
        {
            collection: 'settings',
            id: USER_SETTINGS_ID,
            data: {
                name: 'user',
                user: USER_ID,
                ...schema.settings.getDefaultUserSettings()
            }
        },
        {
            collection: 'settings',
            id: PROJECT_USER_SETTINGS_ID,
            data: {
                name: 'project-user',
                user: USER_ID,
                project: PROJECT_ID,
                branch: BRANCH_ID,
                favoriteBranches: [BRANCH_ID],
                ...schema.settings.getDefaultProjectUserSettings()
            }
        },
        {
            collection: 'settings',
            id: PROJECT_PRIVATE_SETTINGS_ID,
            data: { name: 'project-private', project: PROJECT_ID }
        },
        {
            collection: 'user_data',
            id: USER_DATA_ID,
            data: { user: USER_ID, scene: Number(SCENE_UNIQUE_ID), accessed_at: created, cameras }
        }
    ];
};
