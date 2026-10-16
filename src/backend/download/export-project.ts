import { ustar } from '../tar';

import type { AssetData, AssetDoc, AssetFile, ExportInput, Files } from './types';
import { ExportError } from './types';

type Settings = {
    loadingScreenScript?: string | number | null;
    useLegacyScripts?: boolean;
    importMap?: string | number | null;
    enableWebGpu?: boolean;
    enableGlslTranspilation?: boolean;
    enableWebGl2?: boolean;
    serviceWorker?: boolean;
    use3dPhysics?: boolean;
    antiAlias?: boolean;
    transparentCanvas?: boolean;
    preserveDrawingBuffer?: boolean;
    powerPreference?: string;
    scripts?: number[];
    vr?: boolean;
    orientation?: string;
    batchGroups?: unknown;
    plugins?: unknown;
    [key: string]: unknown;
};

type Scene = { item_id: string; name: string; settings: { render: { lightingAreaLightsEnabled?: boolean } } };

type Node = string | { name: string; raw: boolean; body?: Node[] };

// hosted's `file.variants` schema fields, after the base file
const ASSET_VARIANTS = ['', 'dxt', 'etc1', 'etc2', 'pvr', 'basis'];

// the fields hosted's settings query leaves out, and those exportScenes deletes
const SETTINGS_OMIT = ['_id', 'project', 'name', 'checkpoint_id', 'branch_id', 'item_id', '_type', '_v', '_m', '_o'];
const SCENE_OMIT = ['_id', 'item_id', '_v', '_m', '_o', '_type', 'project_id', 'scene'];

// hosted's `config.url.ammo`, the library `use3dPhysics` adds
const AMMO_URL = 'https://code.playcanvas.com/ammo.dcab07b.js';

const THUMB_SIZES = [180, 360, 540, 720];

// a section tag alone on its line takes the line with it, as mustache's standalone rule does
const STANDALONE = /^[ \t]*(\{\{[#/][^}]*\}\})[ \t]*(?:\r?\n|$)/gm;
const TAG = /\{\{(\{)?\s*([#/])?\s*([\w.]+)\s*\}?\}\}/g;
const HTML_CHARS = /[&<>'"]/g;
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' };

// sanitize-filename's rules
const ILLEGAL = /[/?<>\\:*|"]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x80-\x9f]/g;
const RESERVED = /^\.+$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const MAX_FILENAME_BYTES = 255;

const MD5_SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * The md5 hex digest, which hosted's file hashes use.
 *
 * @param data - The bytes.
 * @returns The digest.
 */
const md5 = (data: Uint8Array) => {
    const buf = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
    buf.set(data);
    buf[data.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(buf.length - 8, data.length * 8, true);
    view.setUint32(buf.length - 4, Math.floor(data.length / 2 ** 29), true);

    const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    for (let off = 0; off < buf.length; off += 64) {
        let [a, b, c, d] = h;
        for (let i = 0; i < 64; i++) {
            const r = i >> 4;
            const f = r === 0 ? (b & c) | (~b & d) : r === 1 ? (d & b) | (~d & c) : r === 2 ? b ^ c ^ d : c ^ (b | ~d);
            const g = r === 0 ? i : r === 1 ? (5 * i + 1) & 15 : r === 2 ? (3 * i + 5) & 15 : (7 * i) & 15;
            const s = MD5_SHIFTS[(r << 2) | (i & 3)];
            const t = (a + f + MD5_K[i] + view.getUint32(off + g * 4, true)) | 0;
            [a, d, c] = [d, c, b];
            b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
        }
        [a, b, c, d].forEach((v, i) => (h[i] = (h[i] + v) | 0));
    }
    return h
        .map((v) => [0, 8, 16, 24].map((sh) => ((v >>> sh) & 0xff).toString(16).padStart(2, '0')).join(''))
        .join('');
};

const basename = (f: string) => f.slice(f.lastIndexOf('/') + 1);

const extname = (f: string) => {
    const b = basename(f);
    const i = b.lastIndexOf('.');
    return i > 0 ? b.slice(i) : '';
};

/**
 * Makes a string safe as a filename, as hosted's `sanitize-filename` does.
 *
 * @param input - The name.
 * @returns The safe name, at most 255 utf-8 bytes.
 */
const sanitize = (input: string) => {
    let s = input.replace(ILLEGAL, '').replace(CONTROL, '').replace(RESERVED, '').replace(WINDOWS_RESERVED, '');
    let end = s.length;
    while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) {
        end--;
    }
    s = s.slice(0, end);

    let bytes = 0;
    end = 0;
    for (const ch of s) {
        bytes += enc.encode(ch).length;
        if (bytes > MAX_FILENAME_BYTES) {
            break;
        }
        end += ch.length;
    }
    return s.slice(0, end);
};

/**
 * Renders a mustache template as hosted's hogan does, for the tags the export templates use:
 * `{{x}}` (html escaped), `{{{x}}}` and `{{#x}}…{{/x}}`.
 *
 * @param template - The template.
 * @param view - The values.
 * @returns The rendered text.
 */
const render = (template: string, view: object) => {
    const src = template.replace(STANDALONE, '$1');
    const root: Node[] = [];
    const open = [root];
    let at = 0;
    for (const m of src.matchAll(TAG)) {
        const [all, raw, kind, name] = m;
        const top = open[open.length - 1];
        top.push(src.slice(at, m.index));
        at = m.index + all.length;
        if (kind === '/') {
            open.pop();
        } else {
            const node = { name, raw: !!raw, body: kind === '#' ? [] : undefined };
            top.push(node);
            if (node.body) {
                open.push(node.body);
            }
        }
    }
    root.push(src.slice(at));

    // hogan's lookup: the first name from the innermost scope that has it, the rest walked from there
    const lookup = (name: string, stack: unknown[]) => {
        const [head, ...rest] = name.split('.');
        let v: unknown = '';
        for (let i = stack.length - 1; i >= 0; i--) {
            const s = stack[i] as Record<string, unknown> | null;
            if (s && typeof s === 'object' && s[head] !== undefined) {
                v = s[head];
                break;
            }
        }
        for (const k of rest) {
            const f = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
            v = f === undefined ? '' : f;
        }
        return v;
    };

    const emit = (nodes: Node[], stack: unknown[]): string =>
        nodes
            .map((n) => {
                if (typeof n === 'string') {
                    return n;
                }
                const v = lookup(n.name, stack);
                const body = n.body;
                if (!body) {
                    const s = String(v ?? '');
                    return n.raw ? s : s.replace(HTML_CHARS, (c) => HTML_ESCAPES[c]);
                }
                if (Array.isArray(v)) {
                    return v.map((x) => emit(body, [...stack, v, x])).join('');
                }
                return v ? emit(body, typeof v === 'object' ? [...stack, v] : stack) : '';
            })
            .join('');

    return emit(root, [view]);
};

const isEsmScript = (a: AssetDoc) =>
    a.type === 'script' && !!a.path && !!a.revision && !!a.item_id && !!a.file?.filename?.endsWith('.mjs');

// a script that is a wasm module's glue or fallback
const isWasmScript = (a: AssetDoc, assets: AssetDoc[]) =>
    a.type === 'script' &&
    assets.some(
        (w) =>
            w.type === 'wasm' &&
            w.data &&
            ((w.data.glueScriptId && `${w.data.glueScriptId}` === `${a.item_id}`) ||
                (w.data.fallbackScriptId && `${w.data.fallbackScriptId}` === `${a.item_id}`))
    );

const assetUrl = (a?: AssetDoc) =>
    a ? `files/assets/${a.item_id}/${a.revision}/${encodeURIComponent(a.file!.filename)}` : '';

const useGlslTranspilation = (settings: Settings) => {
    const webgpu = settings.enableWebGpu ?? false;
    return webgpu && (settings.enableGlslTranspilation ?? webgpu);
};

/**
 * Writes the engine-side static files: the webgpu transpiler, logo, styles, modules and start
 * scripts, and the service worker. The engine itself is the npm step's.
 *
 * @param out - The export.
 * @param statics - The export static files.
 * @param settings - The project settings.
 * @param areaLights - Whether a scene uses area lights, which the start script then embeds the LUT for.
 */
const exportStaticFiles = (out: Files, statics: Files, settings: Settings, areaLights: boolean) => {
    const glsl = useGlslTranspilation(settings);
    if (glsl) {
        for (const p in statics) {
            if (p.startsWith('webgpu/')) {
                out[basename(p)] = statics[p];
            }
        }
    }

    out['logo.png'] = statics['logo.png'];
    out['styles.css'] = statics['style.css'];
    out['__modules__.js'] = statics['modules.js'];

    const luts = areaLights ? JSON.parse(dec.decode(statics['data/area-lights-lut.json'])) : null;
    const view = {
        settings: {
            AREA_LIGHTS_LTC_MAT_1: luts?.LTC_MAT_1 ?? [],
            AREA_LIGHTS_LTC_MAT_2: luts?.LTC_MAT_2 ?? [],
            enableGlslTranspilation: glsl
        }
    };
    const bootstrap = dec.decode(statics['../js/pc-bootstrap.js']);
    out['__start__.js'] = enc.encode(`${bootstrap}\n\n${render(dec.decode(statics['start.js']), view)}`);

    if (settings.serviceWorker) {
        out['__serviceworker__.js'] = statics['serviceworker.js'];
    }
};

/**
 * The loading screen: the project's loading script asset, or the default one.
 *
 * @param input - The export input.
 * @param settings - The project settings.
 * @returns The script bytes.
 */
const exportLoadingScript = (input: ExportInput, settings: Settings) => {
    // a legacy project's loading script lives in its code repository, which offline doesn't have
    if (!settings.loadingScreenScript || settings.useLegacyScripts) {
        return input.statics['loading.js'];
    }
    const asset = Object.values(input.assets).find((a) => a.item_id === `${settings.loadingScreenScript}`);
    if (!asset) {
        throw new ExportError('Cannot find loading screen script');
    }
    const bytes = asset.file && input.files[`files/assets/${asset.item_id}/${asset.revision}/${asset.file.filename}`];
    if (!bytes) {
        throw new ExportError('Loading script does not exist');
    }
    return bytes;
};

/**
 * Writes each scene as `<id>.json`.
 *
 * @param out - The export.
 * @param scenes - The scene documents.
 * @param optimize - Whether to compress the scene format.
 */
const exportScenes = (out: Files, scenes: Scene[], optimize: boolean) => {
    for (const scene of scenes) {
        const id = parseInt(scene.item_id, 10);
        const copy: Record<string, unknown> = { ...scene, id };
        SCENE_OMIT.forEach((k) => delete copy[k]);

        // format-compress is task 8's
        if (optimize) {
            throw new Error('optimizeSceneFormat is not implemented');
        }
        out[`${id}.json`] = enc.encode(JSON.stringify(copy));
    }
};

/**
 * Gives each non-preloaded template asset a file holding its data, as the engine loads it.
 *
 * @param assets - The exported assets, mutated.
 * @param src - The asset files, which the template files join.
 */
const exportTemplateAssets = (assets: AssetDoc[], src: Files) => {
    for (const a of assets) {
        if (a.type !== 'template' || a.preload) {
            continue;
        }
        const s = JSON.stringify(a.data);
        const bytes = enc.encode(s);
        a.data = null;
        a.file = { filename: `${a.name}.json`, hash: md5(bytes), size: s.length };
        src[`files/assets/${a.item_id}/${a.revision}/${a.file.filename}`] = bytes;
    }
};

/**
 * Drops client-imported (referenced) fonts out of every bundle, since exportAssets makes them
 * self-contained static files instead.
 *
 * @param assets - The exported assets, mutated.
 */
const unbundleReferencedFonts = (assets: AssetDoc[]) => {
    const referenced = new Set(assets.filter((a) => a.type === 'font' && a.data?.jsonAsset).map((a) => `${a.item_id}`));
    if (!referenced.size) {
        return;
    }
    for (const b of assets) {
        if (b.type === 'bundle' && b.data?.assets) {
            b.data.assets = b.data.assets.filter((id) => !referenced.has(`${id}`));
        }
    }
};

/**
 * Builds each bundle's archive for the base files and every variant its members have, as hosted's
 * `bundles.ensureBundleFiles` does, and points the bundle's file blocks at them.
 *
 * @param assets - The exported assets, mutated.
 * @param src - The asset files, which the archives join.
 */
const ensureBundleFiles = (assets: AssetDoc[], src: Files) => {
    const byItem = new Map(assets.map((a) => [`${a.item_id}`, a]));
    for (const bundle of assets) {
        if (bundle.type !== 'bundle' || !bundle.data?.assets?.length) {
            continue;
        }
        const members = bundle.data.assets.map((id) => byItem.get(`${id}`)).filter((a): a is AssetDoc => !!a);
        members.sort((a, b) => (a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0));

        for (const variant of ASSET_VARIANTS) {
            // hosted's `getBundleHash`: none without a member file, or a member file for the variant
            let file = false;
            let hasVariant = false;
            let key = '';
            for (const a of members) {
                if (!a.file) {
                    continue;
                }
                let { filename, hash } = a.file;
                const v = variant && a.file.variants?.[variant];
                if (v) {
                    ({ filename, hash } = v);
                    hasVariant ||= !!(filename && hash);
                }
                if (filename && hash) {
                    file = true;
                    key += filename + hash;
                }
            }
            if (!file || (variant && !hasVariant)) {
                continue;
            }

            const entries: [string, Uint8Array][] = [];
            for (const a of members) {
                if (!a.file) {
                    continue;
                }
                const name = (a.file.variants?.[variant] ?? a.file).filename;
                const names = [name];
                const maps = a.type === 'font' ? a.data?.info?.maps : null;
                const ext = extname(name);
                const stem = basename(name).slice(0, basename(name).length - ext.length);
                for (let i = 1; maps && i < maps.length; i++) {
                    names.push(`${stem}${i}${ext}`);
                }
                for (const n of names) {
                    const path = `files/assets/${a.item_id}/${a.revision}/${n}`;
                    if (!src[path]) {
                        throw new Error('Key does not exist');
                    }
                    entries.push([path, src[path]]);
                }
            }

            const latin1 = Uint8Array.from({ length: key.length }, (_, i) => key.charCodeAt(i) & 0xff);
            const block = { filename: `${variant || 'default'}/${md5(latin1)}.tar` };
            src[`files/assets/${bundle.item_id}/${bundle.revision}/${block.filename}`] = ustar(entries);
            if (!variant) {
                bundle.file = block;
            } else {
                bundle.file!.variants ??= {};
                bundle.file!.variants[variant] = block;
            }
        }
    }
};

/**
 * The json and texture assets a referenced font points at, or null when any is missing from the
 * export or has no file.
 *
 * @param data - The font's data.
 * @param byItem - The exported assets, by item id.
 * @returns The descriptor and its atlas pages, in page order.
 */
const referencedFontMirrors = (data: AssetData, byItem: Map<string, AssetDoc>) => {
    const hasFile = (a?: AssetDoc): a is AssetDoc & { file: AssetFile } => !!a?.file?.filename;
    const json = byItem.get(`${data.jsonAsset}`);
    const pages = (data.textureAssets ?? []).map((id) => byItem.get(`${id}`));
    return hasFile(json) && pages.length && pages.every(hasFile) ? { json, pages } : null;
};

/**
 * Copies every asset's files to `files/assets/<id>/<revision>/`, with hosted's renames: bundles by
 * name, and referenced fonts baked into their own folder.
 *
 * @param out - The export.
 * @param src - The asset files.
 * @param settings - The project settings.
 * @param assets - The exported assets, mutated.
 */
const exportAssets = (out: Files, src: Files, settings: Settings, assets: AssetDoc[]) => {
    const byItem = new Map(assets.map((a) => [`${a.item_id}`, a]));

    for (const a of assets) {
        if (!a.file?.filename || a.task === 'failed') {
            continue;
        }
        if (a.type === 'json' && a.item_id === settings.importMap) {
            continue;
        }
        if (a.type === 'script' && a.item_id === settings.loadingScreenScript) {
            continue;
        }

        const dir = `files/assets/${a.item_id}/${a.revision}/`;
        const copy = (from: AssetDoc, name: string, to: string) => {
            const bytes = src[`files/assets/${from.item_id}/${from.revision}/${name}`];
            if (!bytes) {
                throw new ExportError(`Could not find file ${name}`);
            }
            out[dir + to] = bytes;
        };

        const name = a.file.filename;
        let to = name;
        if (a.type === 'bundle') {
            to = sanitize(`${a.name}.tar`);
            a.file.filename = to;
        }

        const mirrors = a.type === 'font' && a.data?.jsonAsset ? referencedFontMirrors(a.data, byItem) : null;
        if (mirrors) {
            // named so the engine's font handler finds the descriptor at <base>.json and the atlas at
            // <base>.png, <base>1.png, ..., with '.json'/'.png' inside the base neutralised
            const ext = extname(name);
            const base = (ext ? name.slice(0, -ext.length) : name).replace(/\.(json|png)/g, '_$1') || 'font';
            a.file.filename = `${base}.json`;
            copy(mirrors.json, mirrors.json.file.filename, a.file.filename);
            mirrors.pages.forEach((p, i) => copy(p, p.file.filename, `${base}${i || ''}.png`));

            delete a.data!.jsonAsset;
            delete a.data!.textureAssets;
            [...mirrors.pages, mirrors.json].forEach((m) => (m.preload = false));
        } else if (!((a.type === 'texture' || a.type === 'textureatlas') && a.file.variants?.basis?.filename)) {
            // a texture with a basis variant uses that everywhere
            copy(a, name, to);
        }

        for (const [key, v] of Object.entries(a.file.variants ?? {})) {
            const from = v.filename;
            if (a.type === 'bundle') {
                v.filename = sanitize(`${a.name}-${key}.tar`);
            }
            copy(a, from, v.filename);
        }

        const maps = a.type === 'font' ? a.data?.info?.maps : null;
        if (maps && maps.length > 1) {
            const ext = extname(name);
            for (let i = 1; i < maps.length; i++) {
                const page = basename(name).slice(0, -ext.length) + i + ext;
                copy(a, page, page);
            }
        }
    }
};

/**
 * Writes `config.json`: the application properties, the scene list and each asset's fields, with
 * file urls into the export.
 *
 * @param out - The export.
 * @param properties - The application properties.
 * @param scenes - The scene documents.
 * @param assets - The exported assets, whose file blocks gain urls.
 */
const exportConfig = (
    out: Files,
    properties: Settings & { libraries: string[] },
    scenes: Scene[],
    assets: AssetDoc[]
) => {
    const index: Record<string, Record<string, unknown>> = {};
    for (const a of assets) {
        const d: Record<string, unknown> = {
            name: a.name,
            type: a.type,
            file: a.file,
            data: a.data,
            preload: a.preload,
            tags: a.tags,
            i18n: a.i18n
        };

        if (a.file?.filename) {
            if (a.type === 'json' && a.item_id === properties.importMap) {
                continue;
            }
            a.file.url ??= assetUrl(a);
            for (const v of Object.values(a.file.variants ?? {})) {
                if (v.filename) {
                    v.url = `files/assets/${a.item_id}/${a.revision}/${encodeURIComponent(v.filename)}`;
                }
            }
        }

        // wasm modules and their scripts load through the modules script, not as preloaded assets
        if (a.type === 'wasm' || isWasmScript(a, assets)) {
            d.preload = false;
            a.data!.loadingType = 0;
        }

        d.id = a.item_id;
        index[a.item_id] = d;
    }

    const config = {
        application_properties: { ...properties, libraries: properties.libraries.map(basename) },
        scenes: scenes.map((s) => ({ name: s.name, url: `${s.item_id}.json` })),
        assets: index
    };
    out['config.json'] = enc.encode(JSON.stringify(config));
};

/**
 * Renders `__settings__.js` from `exportIndex`'s view: the scene, context options, input settings
 * and the wasm modules to preload.
 *
 * @param statics - The export static files.
 * @param settings - The project settings.
 * @param scenes - The scene documents, primary first.
 * @param assets - The exported assets.
 * @param title - The export name.
 * @returns The script bytes.
 */
const exportSettings = (statics: Files, settings: Settings, scenes: Scene[], assets: AssetDoc[], title: string) => {
    const has = (k: string) => Object.hasOwn(settings, k);
    const find = (id?: number | string) => (id ? assets.find((a) => a.item_id === `${id}`) : undefined);
    const preloadModules = assets
        .filter((w) => w.type === 'wasm' && w.data?.moduleName && w.data.glueScriptId)
        .map((w) => ({
            module:
                '{' +
                `'moduleName' : '${w.data!.moduleName}', ` +
                `'glueUrl' : '${assetUrl(find(w.data!.glueScriptId))}', ` +
                `'wasmUrl' : '${assetUrl(w)}', ` +
                `'fallbackUrl' : '${assetUrl(find(w.data!.fallbackScriptId))}', ` +
                `'preload' : ${w.preload ? 'true' : 'false'}},`
        }));

    const deviceTypes = [settings.enableWebGpu && 'webgpu', (settings.enableWebGl2 ?? true) && 'webgl2', 'webgl1'];
    const view = {
        name: title,
        url: {
            scene: `${scenes[0].item_id}.json`,
            engine: 'playcanvas-stable.min.js',
            assetPrefix: '',
            configPath: 'config.json'
        },
        settings: {
            antialias: !(settings.antiAlias === false),
            alpha: !!settings.transparentCanvas,
            preserveDrawingBuffer: !!settings.preserveDrawingBuffer,
            deviceTypes: deviceTypes
                .filter(Boolean)
                .map((t) => `\`${t}\``)
                .join(', '),
            powerPreference: has('powerPreference') ? settings.powerPreference : 'default',
            useLegacyScripts: !!settings.useLegacyScripts,
            scripts: (settings.scripts || []).join(', '),
            useKeyboard: has('useKeyboard') ? settings.useKeyboard : true,
            useMouse: has('useMouse') ? settings.useMouse : true,
            useGamepads: has('useGamepads') ? settings.useGamepads : !!settings.vr,
            useTouch: has('useTouch') ? settings.useTouch : true
        },
        preloadModules
    };
    return enc.encode(render(dec.decode(statics['settings.js']), view));
};

/**
 * Exports a project as hosted's static step (`exportProject`) does for a download, into a file map
 * instead of a directory. The engine, its types and `index.html` are left out, since the npm step
 * deletes them.
 *
 * @param input - The project's documents, its file bytes and the export statics.
 * @returns The export, keyed by path.
 */
export const exportProject = (input: ExportInput) => {
    const { statics, options } = input;
    const out: Files = {};

    // hosted's assets bucket: the asset files, joined by the template and bundle files the export makes
    const src: Files = { ...input.files };

    const settings = Object.fromEntries(
        Object.entries(input.project.settings).filter(([k]) => !SETTINGS_OMIT.includes(k))
    ) as Settings;
    const assets = Object.values(structuredClone(input.assets)).filter((a) => a.source === false && !a.exclude);
    const scenes = input.scenes.map((s) => s.data as Scene);
    if (!scenes.length) {
        throw new ExportError('No scenes found');
    }

    // esm projects are task 4's
    if (assets.some(isEsmScript)) {
        throw new Error('ESM project export is not implemented');
    }

    exportStaticFiles(
        out,
        statics,
        settings,
        scenes.some((s) => s.settings.render.lightingAreaLightsEnabled)
    );
    out['__loading__.js'] = exportLoadingScript(input, settings);

    // exportScripts copies legacy scenes' script urls: http(s) ones stay links offline (spec), and
    // the rest come from the project's legacy code repository, which offline doesn't have
    exportScenes(out, scenes, options.optimizeSceneFormat);

    // getProperties
    const properties = { ...settings, libraries: settings.use3dPhysics ? [AMMO_URL] : [] };
    delete properties.plugins;
    if (properties.batchGroups) {
        properties.batchGroups = Object.values(properties.batchGroups);
    }

    // exportLibraries writes each library at the root under its url's name. offline that's the
    // editor's own ammo build instead of a download
    for (const url of properties.libraries) {
        out[basename(url)] = statics['../module/ammo.js'];
    }

    exportTemplateAssets(assets, src);
    unbundleReferencedFonts(assets);
    ensureBundleFiles(assets, src);
    exportAssets(out, src, settings, assets);
    exportConfig(out, properties, scenes, assets);
    out['__settings__.js'] = exportSettings(statics, settings, scenes, assets, options.name);

    const manifest: Record<string, unknown> = {
        short_name: input.project.name,
        name: input.project.name,
        start_url: '',
        display: 'fullscreen',
        icons: THUMB_SIZES.map((s) => ({ src: `thumbs/${s}.jpg`, sizes: `${s}x${s}`, type: 'image/jpeg' }))
    };
    if (settings.orientation) {
        manifest.orientation = settings.orientation;
    }
    out['manifest.json'] = enc.encode(JSON.stringify(manifest));

    return out;
};
