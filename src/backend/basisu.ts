import { MODULE_URL } from './config-base';

// the emscripten module `static/module/basisu.mjs` builds, as much of it as a compression uses
type BasisuModule = {
    FS: {
        mkdir: (path: string) => void;
        chdir: (path: string) => void;
        writeFile: (path: string, data: Uint8Array) => void;
        readFile: (path: string) => Uint8Array<ArrayBuffer>;
        readdir: (path: string) => string[];
    };
    callMain: (args: string[]) => number;
};

type CreateBasisu = (opts: {
    wasmBinary: ArrayBuffer;
    print: (line: string) => void;
    printErr: (line: string) => void;
}) => Promise<BasisuModule>;

/**
 * The compress options the hosted `texture-compress-basis` job reads.
 */
export type BasisOptions = {
    alpha?: boolean;
    mipmaps?: boolean;
    normals?: boolean;
    quality: number;
    compressionMode?: string;
};

let loaded: Promise<[CreateBasisu, ArrayBuffer]>;

/**
 * The basisu arguments the hosted `texture-compress-basis` job passes after its input and output.
 * Uastc levels map 0..255 onto 0..3, since basisu calls level 4 impractically slow.
 *
 * @param opts - The compress options.
 * @returns The arguments.
 */
export const basisArgs = ({ compressionMode, quality, mipmaps, normals }: BasisOptions) => [
    ...(compressionMode === 'astc'
        ? ['-uastc', '-uastc_level', `${Math.floor(Math.max(0, Math.min(3, quality / 64)))}`]
        : ['-q', `${Math.floor(Math.max(0, Math.min(255, quality)))}`]),
    ...(mipmaps ? ['-mipmap'] : []),
    ...(normals ? ['-normal_map', '-swizzle', 'gggr', '-renorm'] : [])
];

/**
 * The `opt` bits hosted stores on a variant, which the editor's dirty check reads back: 1 alpha, 4
 * no mipmaps, 8 normals.
 *
 * @param opts - The compress options.
 * @returns The bits.
 */
export const variantOpt = ({ alpha, mipmaps, normals }: Omit<BasisOptions, 'quality'>) =>
    (alpha ? 1 : 0) | (mipmaps ? 0 : 4) | (normals ? 8 : 0);

/**
 * Runs basisu, the hosted `texture-compress-basis` job's encoder, built to wasm. Each run gets a
 * fresh instance, and one thread, since a worker can't spawn basisu's pool.
 *
 * @param png - The png to compress.
 * @param opts - The compress options.
 * @returns The .basis bytes, or the error basisu printed.
 */
export const runBasisu = async (png: Uint8Array, opts: BasisOptions) => {
    loaded ??= Promise.all([
        import(/* @vite-ignore */ `${MODULE_URL}basisu.mjs`).then((m) => m.default as CreateBasisu),
        fetch(`${MODULE_URL}basisu.wasm`).then((res) => res.arrayBuffer())
    ]);
    const [createBasisu, wasmBinary] = await loaded;

    let log = '';
    const append = (line: string) => (log += `${line}\n`);
    const basisu = await createBasisu({ wasmBinary, print: append, printErr: append });
    const { FS } = basisu;
    FS.mkdir('/w');
    FS.chdir('/w');
    FS.writeFile('in.png', png);

    const args = ['-file', 'in.png', '-output_file', 'out.basis', ...basisArgs(opts), '-no_multithreading'];
    if (basisu.callMain(args) !== 0 || !FS.readdir('.').includes('out.basis')) {
        return { error: log.trim().split('\n').slice(-5).join('\n') || 'basis compression failed' };
    }
    return { bytes: FS.readFile('out.basis') };
};
