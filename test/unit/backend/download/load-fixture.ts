import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { loadStatics } from '../../../../src/backend/download/statics';
import type { ExportInput, Files } from '../../../../src/backend/download/types';

export const FIXTURES = resolve('test/unit/backend/download/fixtures');

const dec = new TextDecoder();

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

/**
 * Reads a tar's regular files, skipping directory and pax entries.
 *
 * @param tar - The archive.
 * @returns Each member's bytes, keyed by its path.
 */
export const members = (tar: Uint8Array) => {
    const out: Files = {};
    for (let at = 0; at + 512 <= tar.length;) {
        const head = tar.subarray(at, at + 512);
        if (head.every((b) => b === 0)) {
            break;
        }
        const str = (from: number, len: number) =>
            dec.decode(head.subarray(from, from + len)).replace(/\0[\s\S]*$/, '');
        const size = parseInt(str(124, 12).trim(), 8);
        const prefix = str(345, 155);
        at += 512;
        if (['0', ''].includes(str(156, 1))) {
            out[prefix ? `${prefix.replace(/\/$/, '')}/${str(0, 100)}` : str(0, 100)] = tar.slice(at, at + size);
        }
        at += Math.ceil(size / 512) * 512;
    }
    return out;
};
