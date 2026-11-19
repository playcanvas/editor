import type { Zippable } from 'fflate';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import type { Part } from './assets';

type Doc = { file?: { filename?: string } | null; revision?: number; [key: string]: unknown };

// the project image sizes hosted serves, each a `thumbnails/project/<size>.jpg` in the archive
export const PROJECT_IMAGE_SIZES = ['s', 'm', 'l', 'xl'] as const;

export const imagePath = (size: string) => `thumbnails/project/${size}.jpg`;

// the asset thumbnail sizes hosted's export and import carry
const THUMB_SIZES = ['small', 'medium', 'large', 'xlarge'];

const SHAREDB_TYPE = 'http://sharejs.org/types/JSONv0';

/**
 * Zips a project in the project export archive's layout, so hosted's project import reads it too.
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

    // hosted's import keeps each document's sharedb fields from the archive, as its export writes them
    const now = Date.now();
    const docs = (all: Record<string, unknown>) =>
        Object.fromEntries(
            Object.entries(all).map(([id, doc]) => [
                id,
                { ...(doc as object), _type: SHAREDB_TYPE, _v: 1, _m: { ctime: now, mtime: now } }
            ])
        );
    const zip: Zippable = {
        'archive.json': json({ project_id: project.id, created: new Date(), version: 3 }),
        'project.json': json(project),
        'scenes.json': json(docs(scenes)),

        // hosted's import requires it in a version 3 archive; the local backend has no posts
        'devlog.json': json({})
    };
    const thumbed = new Set<string>();
    for (const [id, { part, thumbs }] of files) {
        const asset = assets[id];
        if (part && asset?.file?.filename) {
            // already compressed, mostly, so stored as is
            zip[`files/assets/${id}/${asset.revision ?? 1}/${asset.file.filename}`] = [
                new Uint8Array((part as Part).bytes),
                { level: 0 }
            ];
        }

        // hosted's import reads every size of an asset flagged `has_thumbnail`
        const sizes = thumbs as Record<string, ArrayBuffer> | undefined;
        if (asset && THUMB_SIZES.every((size) => sizes?.[size])) {
            for (const size of THUMB_SIZES) {
                zip[`thumbnails/assets/${id}/${asset.revision ?? 1}/${size}.jpg`] = [
                    new Uint8Array(sizes[size]),
                    { level: 0 }
                ];
            }
            thumbed.add(String(id));
        }
    }

    // a flag without its thumbnails would fail hosted's import
    zip['assets.json'] = json(
        docs(
            Object.fromEntries(
                Object.entries(assets).map(([id, a]) => [
                    id,
                    a.has_thumbnail && !thumbed.has(id) ? { ...a, has_thumbnail: false } : a
                ])
            )
        )
    );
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
