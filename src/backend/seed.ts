import type { Schema } from '@/editor-api/schema';

import ASSETS from '../../static/project/assets.json';

import {
    BRANCH_ID,
    PROJECT_ID,
    PROJECT_PRIVATE_SETTINGS_ID,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    PROJECT_USER_SETTINGS_ID,
    SCENES,
    SCENE_UNIQUE_ID,
    USER_DATA_ID,
    USER_ID,
    USER_SETTINGS_ID
} from './config-base';

export type SeedDoc = { collection: string; id: string; data: Record<string, unknown> };

export type SeedAsset = { id: number; data: Record<string, unknown>; file?: string };

// fields an archive document carries that are sharedb's or the export's, not the document's
const ENVELOPE = ['id', '_id', '_type', '_v', '_m', '_o'];

const strip = (doc: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(doc).filter(([key]) => !ENVELOPE.includes(key)));

/**
 * The sharedb documents the editor expects to already exist: the scenes and project settings from
 * the seeded project, mapped the way the project import job maps an archive, then the settings and
 * per-scene camera state the collab server creates from schema defaults on a user's first load.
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
        ...Object.values(SCENES).map(({ id, settings, ...scene }) => ({
            collection: 'scenes',
            id,
            data: {
                ...strip(scene),
                item_id: id,
                branch_id: BRANCH_ID,
                checkpoint_id: 0,
                scene: Number(id),
                project_id: PROJECT_ID,
                settings: {
                    ...settings,
                    physics: { ...schema.scene.getDefaultPhysicsSettings(), ...settings.physics },
                    render: { ...schema.scene.getDefaultRenderSettings(), ...settings.render }
                }
            }
        })),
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

/**
 * The seeded project's assets, mapped the way the project import job maps an archive's, each with
 * the path of its file under the archive's `files/assets`.
 *
 * @returns The assets to create in the in-page backend.
 */
export const createSeedAssets = (): SeedAsset[] =>
    Object.values(ASSETS as Record<string, Record<string, unknown>>).map((asset) => {
        const id = Number(asset.id);
        const file = asset.file as { filename?: string } | null;

        // only what would end or corrupt the path; the static server leaves other escapes undecoded
        const name = file?.filename?.replace(/[%#?]/g, encodeURIComponent);
        return {
            id,
            data: {
                ...strip(asset),
                item_id: `${id}`,
                branch_id: BRANCH_ID,
                checkpoint_id: 0,
                region: null,
                scope: { type: 'project', id: PROJECT_ID }
            },
            file: name ? `files/assets/${id}/${asset.revision ?? 1}/${name}` : undefined
        };
    });
