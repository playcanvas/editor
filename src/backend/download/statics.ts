/** Export static files, relative to `static/export/`. */
export const STATIC_FILES: readonly string[] = [
    'settings.js',
    'start.js',
    'modules.js',
    'loading.js',
    'style.css',
    'serviceworker.js',
    'esm/settings.mjs',
    'esm/start.mjs',
    'esm/modules.mjs',
    'esm/loading.mjs',
    'data/area-lights-lut.json',
    'webgpu/glslang.js',
    'webgpu/glslang.wasm',
    'webgpu/twgsl.js',
    'webgpu/twgsl.wasm',
    'pc-bootstrap.mjs',
    'logo.png',
    '../js/pc-bootstrap.js',
    '../module/ammo.js'
];

/**
 * Loads every export static file.
 *
 * @param get - Reads a path relative to `static/export/`.
 * @returns The file bytes, keyed by `STATIC_FILES` path.
 */
export const loadStatics = async (get: (path: string) => Promise<Uint8Array>) =>
    Object.fromEntries(await Promise.all(STATIC_FILES.map(async (p) => [p, await get(p)] as const)));
