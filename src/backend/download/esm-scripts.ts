import type { AssetDoc, Files } from './types';
import { ExportError } from './types';

/** An import map, as `validateImportMap` leaves it. */
export type ImportMap = { imports?: Record<string, string> };

// the slice of a typescript node the import walk reads
type AstNode = {
    end: number;
    text?: string;
    escapedText?: string;
    name?: unknown;
    expression?: AstNode;
    arguments?: AstNode[];
    moduleSpecifier?: AstNode;
    forEachChild: (visit: (n: AstNode) => void) => void;
};

// the parser's environment wants the core global types, though a syntax check never reads them, and
// the init only takes a `.d.ts` url
const PARSER_LIB = `data:,${encodeURIComponent(
    ['Array<T>', 'Boolean', 'Function', 'IArguments', 'Number', 'Object', 'RegExp', 'String']
        .map((t) => `interface ${t} {}`)
        .join('\n')
)}//.d.ts`;

// the parser requires the engine's types file, which a syntax check doesn't read
const ENGINE_TYPES: [string, string] = ['/playcanvas.d.ts', 'export {};'];

// where hosted's bundle aliases `playcanvas`, in the export directory rollup resolves against
const ENGINE = '/playcanvas-stable.min.js';

// rollup's extension fallbacks
const EXTENSIONS = ['', '.mjs', '.js'];

// node's builtins, which hosted's bundle leaves external
const NODE_BUILTINS = new Set([
    'assert',
    'async_hooks',
    'buffer',
    'child_process',
    'cluster',
    'console',
    'constants',
    'crypto',
    'dgram',
    'diagnostics_channel',
    'dns',
    'domain',
    'events',
    'fs',
    'http',
    'http2',
    'https',
    'inspector',
    'module',
    'net',
    'os',
    'path',
    'perf_hooks',
    'process',
    'punycode',
    'querystring',
    'readline',
    'repl',
    'stream',
    'string_decoder',
    'sys',
    'timers',
    'tls',
    'trace_events',
    'tty',
    'url',
    'util',
    'v8',
    'vm',
    'wasi',
    'worker_threads',
    'zlib'
]);

const dec = new TextDecoder();

/**
 * Normalizes an absolute `/`-separated path, as node's posix `path.normalize` does.
 *
 * @param p - The path.
 * @returns The path with `.`, `..` and empty segments resolved.
 */
const normalize = (p: string) => {
    const out: string[] = [];
    for (const s of p.split('/')) {
        if (s === '..') {
            out.pop();
        } else if (s && s !== '.') {
            out.push(s);
        }
    }
    return `/${out.join('/')}`;
};

/**
 * Points each esm script at its path in the asset folders under `baseDir`, as hosted's
 * `updateAssetUrlsToSemanticPaths` does: `file.url` becomes the path and `file.filename` the name.
 *
 * @param scripts - The esm scripts, mutated.
 * @param folders - Every folder asset.
 * @param baseDir - Prepended to each path.
 */
export const updateAssetUrlsToSemanticPaths = (scripts: AssetDoc[], folders: AssetDoc[], baseDir: string) => {
    const names = new Map(folders.map((f) => [parseInt(f.item_id, 10), f.name]));
    const taken = new Map<string, string>();
    for (const a of scripts) {
        const p = normalize(`/${a.path.map((id) => names.get(id)).join('/')}/${a.name}`);
        if (taken.has(p)) {
            throw new ExportError(
                `Cannot create path for Asset (${a.item_id}). Asset (${taken.get(p)}) already exists with path ${p}.`
            );
        }
        taken.set(p, a.item_id);
        a.file!.url = baseDir + p;
        a.file!.filename = a.name;
    }
};

/**
 * Fails an esm export as hosted's bundle step does, without bundling: an invalid import mapping, a
 * syntax error in an esm script (the attribute parser's, which hosted's rollup plugin runs), and an
 * import rollup can't resolve against the export.
 *
 * @param out - The export so far, with the scripts at `js/esm-scripts/`.
 * @param scripts - The esm scripts, at their semantic paths, in config order.
 * @param importMap - The validated import map and its external imports.
 */
export const checkEsmScripts = async (
    out: Files,
    scripts: AssetDoc[],
    [map, external]: [ImportMap, Record<string, string>]
) => {
    const fail = (message: string) => new ExportError(`Script Error. ${message}`);

    const entries: Record<string, string> = {};
    for (const key in map.imports) {
        const value = map.imports[key];
        if (!value.startsWith('./')) {
            throw fail(`Invalid import mapping: ${key} -> ${value}. Paths must start with ./`);
        }
        entries[key] = normalize(`/esm-scripts/${value.slice(2)}`);
    }
    delete external.playcanvas;
    const aliases = Object.entries({ playcanvas: ENGINE, ...entries });

    // the job directory rollup reads: the export before rollup's js/, with the raw scripts at esm-scripts/
    const disk = new Set([ENGINE]);
    for (const p in out) {
        if (p.startsWith('js/esm-scripts/') || !p.startsWith('js/')) {
            disk.add(`/${p.startsWith('js/') ? p.slice(3) : p}`);
        }
    }
    const find = (p: string) => EXTENSIONS.some((ext) => disk.has(normalize(p) + ext));

    const modules = scripts.map((a) => {
        const at = a.file!.url!.replace(/^(\.\/)?js\/esm-scripts/, '');
        return [at, dec.decode(out[`js/esm-scripts${at}`])] as [string, string];
    });

    const { JSDocParser } = await import('@playcanvas/attribute-parser');
    const parser = await new JSDocParser().init(PARSER_LIB);
    const [err] = parser.updateProgram([...modules, ENGINE_TYPES]);
    if (err) {
        throw fail(`In script '${err.file}' ${err.line}:${err.column}. ${err.message}`);
    }

    for (const [at] of modules) {
        const sf = parser.program.getSourceFile(at) as unknown as AstNode & { text: string };
        const importer = `/esm-scripts${at}`;
        const specs: string[] = [];
        const visit = (n: AstNode) => {
            if (n.moduleSpecifier?.text !== undefined) {
                specs.push(n.moduleSpecifier.text);
            }

            // `import('x')`: a call on the import keyword, a bare token
            const [e, arg] = [n.expression, n.arguments?.[0]];
            if (
                e &&
                arg &&
                !e.escapedText &&
                !e.name &&
                !e.expression &&
                sf.text.slice(e.end - 6, e.end) === 'import' &&
                typeof arg.text === 'string' &&
                arg.escapedText === undefined
            ) {
                specs.push(arg.text);
            }
            n.forEachChild(visit);
        };
        sf.forEachChild(visit);

        for (const spec of specs) {
            const builtin = spec.startsWith('node:') || NODE_BUILTINS.has(spec.split('/')[0]);
            if (Object.hasOwn(external, spec) || /^https?:\/\//.test(spec) || builtin) {
                continue;
            }

            // @rollup/plugin-alias, which hands the rewritten path on as is when nothing has it
            const alias = aliases.find(([k]) => spec === k || spec.startsWith(`${k}/`));
            if (alias) {
                const id = spec.replace(alias[0], alias[1]).slice(1);
                if (!find(`/${id}`)) {
                    throw fail(
                        `Could not load ${id} (imported by ${importer.slice(1)}): ENOENT: no such file or ` +
                            `directory, open '${id}'`
                    );
                }
                continue;
            }

            if (spec.startsWith('.') && find(`${importer.slice(0, importer.lastIndexOf('/'))}/${spec}`)) {
                continue;
            }
            throw fail(
                /^\.\.?(\/|$)/.test(spec)
                    ? `Could not resolve "${spec}" from "${importer.slice(1)}"`
                    : `Missing dependency: ${spec}`
            );
        }
    }
};
