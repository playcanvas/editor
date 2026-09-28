import { MODULE_URL } from './config-base';
import type { FloatImage } from './hdr';

// the wasm-bindgen glue of the `exrs` package hosted decodes with, vendored as `static/module/exrs.mjs`
type Exrs = {
    default: (opts: { module_or_path: string }) => Promise<unknown>;
    readExrRgb: (data: Uint8Array) => { width: number; height: number; data: Float32Array; free: () => void };
};

let loaded: Promise<Exrs>;

/**
 * Decodes an OpenEXR file's rgb channels as the hosted image loader's `decodeExr` does.
 *
 * @param bytes - The file.
 * @returns The float image.
 */
export const decodeExr = async (bytes: Uint8Array): Promise<FloatImage> => {
    // the glue finds its wasm by `import.meta.url` unless told where it is
    loaded ??= import(/* @vite-ignore */ `${MODULE_URL}exrs.mjs`).then(async (m: Exrs) => {
        await m.default({ module_or_path: `${MODULE_URL}exrs.wasm` });
        return m;
    });
    const img = (await loaded).readExrRgb(bytes);
    const out = { width: img.width, height: img.height, data: img.data };
    img.free();
    return out;
};
