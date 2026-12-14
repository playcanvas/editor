import type { Schema } from '@/editor-api/schema';

import ASSETS from '../../static/project/assets.json';
import { migrateAsset, migrateScene } from '../common/migrate';

import {
    BRANCH_ID,
    PROJECT_ID,
    PROJECT_PRIVATE_SETTINGS_ID,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    PROJECT_USER_SETTINGS_ID,
    SCENES,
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
 * The seeded project's scenes, mapped the way the project import job maps an archive's.
 *
 * @param schema - The editor schema.
 * @param scenes - The archive's `scenes.json`.
 * @returns The scene documents, by id.
 */
export const createSeedScenes = (schema: Schema, scenes: typeof SCENES = SCENES) =>
    Object.values(scenes)
        .map((scene) => migrateScene(scene).doc as (typeof scenes)[keyof typeof scenes])
        .map(({ id, settings, ...scene }) => ({
            id: Number(id),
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
        }));

/**
 * The project and user settings documents the editor expects to already exist: the project
 * settings from the seeded project, then the settings hosted's realtime server creates from schema
 * defaults on a user's first load.
 *
 * @param schema - The editor schema.
 * @param settings - The project settings.
 * @returns The documents to create in the in-page backend.
 */
export const createSeed = (schema: Schema, settings: Record<string, unknown> = PROJECT_SETTINGS): SeedDoc[] => {
    return [
        {
            collection: 'settings',
            id: PROJECT_SETTINGS_ID,
            data: {
                name: 'project',
                project: PROJECT_ID,
                item_id: PROJECT_SETTINGS_ID,
                branch_id: BRANCH_ID,
                checkpoint_id: 0,
                ...settings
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
        }
    ];
};

/**
 * The seeded project's assets, mapped the way the project import job maps an archive's, each with
 * the path of its file under the archive's `files/assets`.
 *
 * @param assets - The archive's `assets.json`.
 * @returns The assets to create in the in-page backend.
 */
export const createSeedAssets = (assets: Record<string, Record<string, unknown>> = ASSETS): SeedAsset[] =>
    Object.values(assets).map((raw) => {
        const asset = migrateAsset(raw).doc;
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
