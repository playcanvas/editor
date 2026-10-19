import type { Zippable } from 'fflate';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import type { Part } from './assets';

type Doc = { file?: { filename?: string } | null; revision?: number; [key: string]: unknown };

// the project image sizes hosted serves, each a `thumbnails/project/<size>.jpg` in the archive
export const PROJECT_IMAGE_SIZES = ['s', 'm', 'l', 'xl'] as const;

export const imagePath = (size: string) => `thumbnails/project/${size}.jpg`;

/**
 * Zips a project in the project export archive's layout. The archive is unsigned, so only the
 * local backend imports it.
 *
 * @param project - The archive's `project.json`.
 * @param scenes - Its `scenes.json`, by id.
 * @param assets - Its `assets.json`, by id.
 * @param files - Each asset's file fields, by asset id.
 * @param images - The project image, by size.
 * @returns The zip bytes.
 */
export const writeArchive = (
    project: { id: number } & Record<string, unknown>,
    scenes: Record<string, unknown>,
    assets: Record<string, Doc>,
    files: Iterable<[number, Record<string, unknown>]>,
    images: Partial<Record<string, Uint8Array>> = {}
) => {
    const json = (data: unknown) => strToU8(JSON.stringify(data));
    const zip: Zippable = {
        'archive.json': json({ project_id: project.id, created: new Date(), version: 3 }),
        'project.json': json(project),
        'scenes.json': json(scenes),
        'assets.json': json(assets)
    };
    for (const [id, { part }] of files) {
        const asset = assets[id];
        if (part && asset?.file?.filename) {
            // already compressed, mostly, so stored as is
            zip[`files/assets/${id}/${asset.revision ?? 1}/${asset.file.filename}`] = [
                new Uint8Array((part as Part).bytes),
                { level: 0 }
            ];
        }
    }
    for (const [size, bytes] of Object.entries(images)) {
        if (bytes) {
            zip[imagePath(size)] = [bytes, { level: 0 }];
        }
    }
    return zipSync(zip).buffer as ArrayBuffer;
};

/**
 * Reads a project export archive.
 *
 * @param zip - The zip bytes.
 * @returns Its json files, the project image by size, and every file, by path.
 */
export const readArchive = (zip: ArrayBuffer) => {
    const files = unzipSync(new Uint8Array(zip));
    const json = (name: string) => JSON.parse(strFromU8(files[name]));
    const images = Object.fromEntries(
        PROJECT_IMAGE_SIZES.filter((size) => files[imagePath(size)]).map((size) => [size, files[imagePath(size)]])
    );
    return {
        files,
        images,
        project: json('project.json'),
        scenes: json('scenes.json'),
        assets: json('assets.json')
    };
};
