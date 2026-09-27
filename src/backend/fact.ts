import { MODULE_URL } from './config-base';

// the emscripten module `static/module/fact.mjs` builds, as much of it as a conversion uses
type FactModule = {
    FS: {
        mkdir: (path: string) => void;
        chdir: (path: string) => void;
        writeFile: (path: string, data: Uint8Array) => void;
        readFile: (path: string) => Uint8Array<ArrayBuffer>;
        readdir: (path: string) => string[];
        isDir: (mode: number) => boolean;
        stat: (path: string) => { mode: number };
    };
    callMain: (args: string[]) => number;
};

type CreateFact = (opts: {
    wasmBinary: ArrayBuffer;
    print: (line: string) => void;
    printErr: (line: string) => void;
}) => Promise<FactModule>;

let loaded: Promise<[CreateFact, ArrayBuffer]>;

/**
 * Runs FACT, the hosted `scene-meta` job's model converter, built to wasm with its glb/gltf reader and
 * the ufbx reader for fbx and obj in place of the fbx sdk (`pipeline/fact/build-wasm.sh` in the
 * monorepo). Each run gets a fresh instance, since fact
 * leaks per scene.
 *
 * @param filename - The source file's name, which fact picks its reader by.
 * @param bytes - The source file.
 * @param args - The arguments after `-i <filename>`, with outputs relative to the source.
 * @returns The files fact wrote, by path relative to the source, or the error it printed.
 */
export const runFact = async (filename: string, bytes: ArrayBuffer, args: string[]) => {
    loaded ??= Promise.all([
        import(/* @vite-ignore */ `${MODULE_URL}fact.mjs`).then((m) => m.default as CreateFact),
        fetch(`${MODULE_URL}fact.wasm`).then((res) => res.arrayBuffer())
    ]);
    const [createFact, wasmBinary] = await loaded;

    // readers report a failed load on stdout, so both streams make up the error
    let log = '';
    const append = (line: string) => (log += `${line}\n`);
    const fact = await createFact({ wasmBinary, print: append, printErr: append });
    const { FS } = fact;
    FS.mkdir('/w');
    FS.chdir('/w');
    FS.writeFile(filename, new Uint8Array(bytes));

    if (fact.callMain(['-i', filename, ...args]) !== 0) {
        return { error: log.trim().split('\n').slice(-5).join('\n') || 'model conversion failed' };
    }

    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const walk = (dir: string) => {
        for (const name of FS.readdir(dir || '.')) {
            const path = dir ? `${dir}/${name}` : name;
            if (name === '.' || name === '..' || path === filename) {
                continue;
            }
            if (FS.isDir(FS.stat(path).mode)) {
                walk(path);
            } else {
                files.set(path, FS.readFile(path));
            }
        }
    };
    walk('');
    return { files };
};
