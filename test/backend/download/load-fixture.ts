import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { loadStatics } from '../../../src/backend/download/statics';
import type { ExportInput, Files } from '../../../src/backend/download/types';

export const FIXTURES = resolve('test/backend/download/fixtures');

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)).map((p) => `${e.name}/${p}`) : [e.name]
    );

/**
 * Reads every file under a directory.
 *
 * @param dir - The directory.
 * @param prefix - Prepended to each key.
 * @returns The bytes, keyed by `/`-separated path relative to `dir`.
 */
export const readTree = (dir: string, prefix = ''): Files =>
    Object.fromEntries(walk(dir).map((p) => [`${prefix}${p}`, new Uint8Array(readFileSync(join(dir, p)))]));

/**
 * Loads a fixture's export input: its docs, file bytes, thumbnails and the vendored statics.
 *
 * @param name - The fixture directory name.
 * @returns The input.
 */
export const loadFixture = async (name: string): Promise<ExportInput> => {
    const dir = join(FIXTURES, name);
    const { project, scenes, assets, options } = JSON.parse(readFileSync(join(dir, 'input.json'), 'utf8'));
    const files = join(dir, 'files');
    const thumbs = join(dir, 'thumbs');
    return {
        project,
        scenes,
        assets,
        options,
        files: existsSync(files) ? readTree(files, 'files/') : {},
        statics: await loadStatics(async (p) => new Uint8Array(await readFile(resolve('static/export', p)))),
        thumbs: existsSync(thumbs) ? readTree(thumbs) : null
    };
};
