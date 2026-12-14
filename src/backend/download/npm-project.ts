import { zipSync } from 'fflate';
import type { Zippable } from 'fflate';

import { basename, exportImportMap, exportProject, extname, sanitize } from './export-project';
import type { AssetDoc, ExportInput, Files } from './types';

type Replacements = Record<string, string>;

type ConfigAsset = {
    id?: number | string;
    type?: string;
    file?: { url?: string; variants?: Record<string, { url?: string }> } | null;
    data?: { glueScriptId?: number | string | null; fallbackScriptId?: number | string | null } | null;
};

type Config = { scenes?: { name?: string; url: string }[]; assets?: Record<string, ConfigAsset> };

type Entry = { id: string; file: string; type?: string; path: string[]; filename: string; oldUrl: string };

type Candidate = { id: string; type: 'file' | 'folder'; value: string; entry?: Entry };

const NPM_PACKAGE_FALLBACK_NAME = 'playcanvas-project';
const NODE_VERSION = '>=18';
const VITE_VERSION = '^6.4.0';
const NPM_FAVICON_PATH = 'thumbs/180.jpg';
const NPM_THUMBNAILS = ['180.jpg', '360.jpg', '540.jpg', '720.jpg'];
const LOGO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.svg', '.webp']);
const CLASSIC_BOOTSTRAP_RENAMES = {
    '__settings__.js': 'settings.js',
    '__modules__.js': 'modules.js',
    '__start__.js': 'start.js',
    '__loading__.js': 'loading.js'
};
const PUBLIC_RENAMES = {
    '__serviceworker__.js': 'serviceworker.js'
};
const BOOTSTRAP_RENAMES = {
    '__settings__.mjs': 'settings.mjs',
    '__modules__.mjs': 'modules.mjs',
    '__start__.mjs': 'start.mjs',
    '__loading__.mjs': 'loading.mjs',
    '__settings__.js': 'settings.js',
    '__modules__.js': 'modules.js',
    '__start__.js': 'start.js',
    '__loading__.js': 'loading.js'
};
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.map', '.mjs']);
const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs']);
const PLAYCANVAS_IMPORT_RE = /\b(from\s*["']|import\s*(?:\(\s*)?["'])(?:\.\.?\/)+\.playcanvas(?:\.mjs)?(["'])/g;

// hosted's `COMPRESSED_EXTENSIONS`, which the zip stores rather than deflates
const COMPRESSED_EXTENSIONS = new Set([
    '.m4a',
    '.mp3',
    '.mp4',
    '.ogg',
    '.opus',
    '.webm',
    '.jpg',
    '.jpeg',
    '.png',
    '.tif',
    '.tga',
    '.gif',
    '.tar'
]);

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const enc = new TextEncoder();
const dec = new TextDecoder();

// fs-extra's `writeJson` with 4 spaces
const json = (value: unknown) => enc.encode(`${JSON.stringify(value, null, 4)}\n`);

const escapeHtml = (value: string) => `${value}`.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

const encodeRawUrlPath = (value: string) => value.split('/').map(encodeURIComponent).join('/');

const trimRelativeUrl = (value: string) => value.replace(/^\.\//, '');

const isHexByte = (value: string) => value.length === 2 && /^[0-9a-f]{2}$/i.test(value);

/**
 * Decodes a url path part's `%xx` runs as utf-8, leaving any other `%` as is.
 *
 * @param value - The part.
 * @returns The decoded part.
 */
const decodeUrlPart = (value: string) => {
    const bytes: number[] = [];
    let result = '';
    const flush = () => {
        result += dec.decode(Uint8Array.from(bytes));
        bytes.length = 0;
    };
    for (let i = 0; i < value.length; i++) {
        if (value[i] === '%' && isHexByte(value.substring(i + 1, i + 3))) {
            bytes.push(parseInt(value.substring(i + 1, i + 3), 16));
            i += 2;
            continue;
        }
        if (bytes.length) {
            flush();
        }
        result += value[i];
    }
    if (bytes.length) {
        flush();
    }
    return result;
};

const decodeUrlPath = (value: string) => value.split('/').map(decodeUrlPart);

const normalizeUrlPath = (value: string) =>
    value
        .split('/')
        .map((part) => encodeURIComponent(decodeUrlPart(part)))
        .join('/');

const sanitizeSegment = (value: string | number) => sanitize(`${value}`).trim() || 'asset';

const addIdToFilename = (filename: string, id: string) => {
    const ext = extname(filename);
    const name = ext ? filename.slice(0, -ext.length) : filename;
    return `${name}-${id}${ext}`;
};

const getPathKey = (value?: unknown) => (Array.isArray(value) ? value : []).map((item) => `${item}`).join('/');

/**
 * The path a set of segments resolves to under a directory, or null when it escapes or is the
 * directory itself, as hosted's `resolveChildPath` does with `path.resolve`.
 *
 * @param directory - The directory.
 * @param parts - The segments.
 * @returns The path.
 */
const resolveChildPath = (directory: string, parts: string[]) => {
    const out: string[] = [];
    for (const part of parts) {
        // an absolute segment restarts the path outside the directory
        if (part.startsWith('/')) {
            return null;
        }
        for (const s of part.split('/')) {
            if (s === '..') {
                if (!out.length) {
                    return null;
                }
                out.pop();
            } else if (s && s !== '.') {
                out.push(s);
            }
        }
    }
    return out.length ? `${directory}/${out.join('/')}` : null;
};

/**
 * Gives every item a filename no other item has: duplicates gain their id, and so does any name
 * that would then collide.
 *
 * @param items - The items.
 * @returns Each item's filename.
 */
const resolveFileCollisions = <T extends { id: string; filename: string }>(items: T[]) => {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        groups.set(item.filename, [...(groups.get(item.filename) ?? []), item]);
    }
    const reserved = new Map([...groups].filter(([, list]) => list.length === 1).map(([f, list]) => [f, list[0]]));
    const used = new Set<string>();
    const names = new Map<T, string>();
    for (const [filename, list] of groups) {
        for (const item of list) {
            let result = list.length > 1 ? addIdToFilename(filename, item.id) : filename;
            while (used.has(result) || (reserved.has(result) && reserved.get(result) !== item)) {
                result = addIdToFilename(result, item.id);
            }
            used.add(result);
            names.set(item, result);
        }
    }
    return names;
};

/**
 * The npm export's name for each folder or file, unique among its siblings.
 *
 * @param folders - The folder assets.
 * @param entries - The exported asset files.
 * @returns Each candidate's name.
 */
const resolveNames = (folders: AssetDoc[], entries: Entry[]) => {
    const candidates = new Map<string, Candidate[]>();
    const add = (key: string, c: Candidate) => candidates.set(key, [...(candidates.get(key) ?? []), c]);
    folders.forEach((f) =>
        add(getPathKey(f.path), { id: `${f.item_id}`, type: 'folder', value: sanitizeSegment(f.name || 'folder') })
    );
    entries.forEach((e) =>
        add(getPathKey(e.path), { entry: e, id: e.id, type: 'file', value: sanitizeSegment(basename(e.filename)) })
    );

    const names = new Map<Candidate, string>();
    for (const group of candidates.values()) {
        resolveFileCollisions(group.map((c) => ({ c, id: c.id, filename: c.value }))).forEach((name, item) =>
            names.set(item.c, name)
        );
    }
    const folderNames = new Map<string, string>();
    const fileNames = new Map<Entry, string>();
    names.forEach((name, c) => (c.entry ? fileNames.set(c.entry, name) : folderNames.set(c.id, name)));
    return { folderNames, fileNames };
};

const replaceUrl = (value: string, replacements: Replacements) => {
    const relative = trimRelativeUrl(value);
    const replacement = replacements[relative] || replacements[normalizeUrlPath(relative)];
    if (!replacement) {
        return value;
    }
    return value.startsWith('./') ? `./${replacement}` : replacement;
};

const createSceneFilename = (name: string | undefined, id: string) => {
    const slug = `${name || ''}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    return `${slug || (id ? `scene-${id}` : 'scene')}.json`;
};

const sanitizePackageName = (name: string) =>
    (name || NPM_PACKAGE_FALLBACK_NAME)
        .toLowerCase()
        .replace(/[^a-z0-9._~-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/^[._]+/g, '')
        .slice(0, 214) || NPM_PACKAGE_FALLBACK_NAME;

const createPackageJson = (name: string, engineVersion?: string) => ({
    name: sanitizePackageName(name),
    version: '1.0.0',
    private: true,
    type: 'module',
    engines: {
        node: NODE_VERSION
    },
    scripts: {
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview'
    },
    dependencies: {
        playcanvas:
            !engineVersion || engineVersion === 'stable' || engineVersion === 'latest' ? 'latest' : engineVersion
    },
    devDependencies: {
        vite: VITE_VERSION
    }
});

/**
 * Hosted's vite config, plus a `resolve.alias` for each import map entry so the raw scripts' bare
 * imports resolve under vite, as rollup's alias did on hosted.
 *
 * @param aliases - Each import map key and its path under `src/scripts/`.
 * @returns The config source.
 */
const createViteConfig = (aliases: [string, string][]) => {
    if (!aliases.length) {
        return `import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    publicDir: 'public'
});
`;
    }
    const entries = aliases.map(
        ([k, v]) => `            ${JSON.stringify(k)}: fileURLToPath(new URL(${JSON.stringify(v)}, import.meta.url))`
    );
    return `import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    publicDir: 'public',
    resolve: {
        alias: {
${entries.join(',\n')}
        }
    }
});
`;
};

const createNpmFaviconLinks = (favicon: string | null) => {
    if (!favicon) {
        return '';
    }
    const href = `/${escapeHtml(favicon)}`;
    return `    <link rel="icon" href="${href}">
    <link rel="apple-touch-icon" href="${href}">
`;
};

const createNpmIndexHtml = (name: string, favicon: string | null) => `<!doctype html>
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, minimum-scale=1, user-scalable=no, viewport-fit=cover">
    <meta charset="utf-8">
    <link rel="stylesheet" href="/styles.css">
    <link rel="manifest" href="/manifest.json">
${createNpmFaviconLinks(favicon)}    <style></style>
    <title>${escapeHtml(name)}</title>
</head>
<body>
    <script type="module" src="/src/main.mjs"></script>
</body>
</html>
`;

const createNpmReadme = (name: string) => `# ${name}

This project was exported from [PlayCanvas](https://playcanvas.com), a web-first game engine and collaborative visual editor for building interactive 3D applications, games, and experiences.

This NPM + Vite export is designed for local development. Edit the project files, run the app with Vite, and create a production build when ready.

## Local Development

Install dependencies:

\`\`\`bash
npm install
\`\`\`

Start the local development server:

\`\`\`bash
npm run dev
\`\`\`

Create a production build:

\`\`\`bash
npm run build
\`\`\`

Preview the production build locally:

\`\`\`bash
npm run preview
\`\`\`

## Project Structure

- \`src/main.mjs\` bootstraps the PlayCanvas application.
- \`src/bootstrap/\` contains the generated startup code.
- \`src/scripts/\` contains editable project script assets when present.
- \`src/data/\` contains generated app config and scene data.
- \`public/\` contains runtime assets and static files.

## Learn More

- [PlayCanvas User Manual](https://developer.playcanvas.com/user-manual/)
- [PlayCanvas API Reference](https://api.playcanvas.com/)
- [PlayCanvas Forum](https://forum.playcanvas.com/)
- [PlayCanvas GitHub](https://github.com/playcanvas)
`;

const createNpmMainScript = (hasEsmBuild: boolean) => {
    const imports = `import * as pc from 'playcanvas';
import config from './data/config.json';`;
    const dataSource = `const sceneUrls = import.meta.glob('./data/scenes/**/*.json', { eager: true, query: '?url', import: 'default' });
const createConfigUrl = (data, urls) => {
    const next = JSON.parse(JSON.stringify(data));
    if (Array.isArray(next.scenes)) {
        next.scenes.forEach((scene) => {
            if (scene.url) {
                scene.url = getSceneUrl(scene.url);
            }
        });
    }
    return URL.createObjectURL(new Blob([JSON.stringify(next)], { type: 'application/json' }));
};

export const getSceneUrl = url => sceneUrls[\`./data/\${url}\`] || url;
export const configUrl = createConfigUrl(config);`;

    if (hasEsmBuild) {
        return `${imports}

window.pc = pc;

${dataSource}

const modules = import.meta.glob('./scripts/**/*.mjs');
const scriptUrls = import.meta.glob('./scripts/**/*.js', { eager: true, query: '?url', import: 'default' });
const loadModule = pc.ScriptHandler.prototype._loadModule;
const loadScriptAsset = pc.ScriptHandler.prototype._loadScript;
const getScriptPaths = (url) => {
    const marker = '/scripts/';
    const pathname = new URL(url, window.location.href).pathname;
    const index = pathname.indexOf(marker);

    if (index === -1) {
        return null;
    }

    const encodedPath = pathname.slice(index + marker.length);
    return {
        modulePath: \`./scripts/\${decodeURIComponent(encodedPath)}\`,
        assetPath: \`scripts/\${encodedPath}\`,
        relativeAssetPath: \`./scripts/\${encodedPath}\`
    };
};
const toLowerCamelCase = str => str[0].toLowerCase() + str.substring(1);

pc.ScriptHandler.prototype._loadModule = function (url, callback) {
    const paths = getScriptPaths(url);
    const importer = paths && modules[paths.modulePath];

    if (!importer) {
        loadModule.call(this, url, callback);
        return;
    }

    importer().then((module) => {
        const scripts = this._app.assets.getByUrl(paths.relativeAssetPath)?.data?.scripts ||
            this._app.assets.getByUrl(paths.assetPath)?.data?.scripts;

        for (const key in module) {
            const item = module[key];
            if (item.prototype instanceof pc.Script) {
                const name = item.scriptName ?? toLowerCamelCase(item.name);
                pc.registerScript(item, name, this._app);
                if (scripts) {
                    this._app.scripts.addSchema(name, scripts[name]);
                }
            }
        }

        callback(null, url, null);
    }).catch(callback);
};

pc.ScriptHandler.prototype._loadScript = function (url, callback) {
    const paths = getScriptPaths(url);
    loadScriptAsset.call(this, (paths && scriptUrls[paths.modulePath]) || url, callback);
};

const main = async () => {
    await import('./bootstrap/index.mjs');
};

main().catch((err) => {
    console.error(err);
});
`;
    }

    return `${imports}

window.pc = pc;

${dataSource}

const bootstrap = import.meta.glob('./bootstrap/*.js', { eager: true, query: '?url', import: 'default' });
const scripts = import.meta.glob('./scripts/**/*.js', { eager: true, query: '?url', import: 'default' });
const loadScriptAsset = pc.ScriptHandler.prototype._loadScript;
const getScriptUrl = (url) => {
    const marker = '/scripts/';
    const pathname = new URL(url, window.location.href).pathname;
    const index = pathname.indexOf(marker);

    if (index === -1) {
        return null;
    }

    return scripts[\`./scripts/\${decodeURIComponent(pathname.slice(index + marker.length))}\`];
};

pc.ScriptHandler.prototype._loadScript = function (url, callback) {
    loadScriptAsset.call(this, getScriptUrl(url) || url, callback);
};

const loadScript = (src) => {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = () => reject(new Error(\`Failed to load \${src}\`));
        document.body.appendChild(script);
    });
};

const main = async () => {
    await loadScript(bootstrap['./bootstrap/settings.js']);
    window.CONFIG_FILENAME = configUrl;
    window.SCENE_PATH = getSceneUrl(window.SCENE_PATH);
    await loadScript(bootstrap['./bootstrap/modules.js']);
    await loadScript(bootstrap['./bootstrap/start.js']);
    await loadScript(bootstrap['./bootstrap/loading.js']);
};

main().catch((err) => {
    console.error(err);
});
`;
};

/**
 * Converts a static export into hosted's npm + vite project, as `prepareNpmProject` does over a
 * directory: assets to `public/assets/<folders>/`, scripts to `src/scripts/`, config and scenes to
 * `src/data/`, the bootstrap to `src/bootstrap/`, and the vite scaffolding.
 *
 * @param files - The static export.
 * @param input - The export input, for the asset docs, thumbnails, name and engine version.
 * @returns The npm project, keyed by path.
 */
export const prepareNpmProject = (files: Files, input: ExportInput) => {
    const t: Files = {};
    const under = (dir: string) => Object.keys(t).filter((p) => p.startsWith(`${dir}/`));
    const move = (from: string, to: string) => {
        const bytes = t[from];
        delete t[from];
        t[to] = bytes;
    };
    const renameFiles = (dir: string, renames: Replacements) => {
        const replacements: Replacements = {};
        for (const [from, to] of Object.entries(renames)) {
            if (t[`${dir}/${from}`]) {
                move(`${dir}/${from}`, `${dir}/${to}`);
            }
            replacements[from] = to;
        }
        return replacements;
    };
    const rewriteTextFiles = (dir: string, replacements: Replacements) => {
        const entries = Object.entries(replacements)
            .filter(([from, to]) => from && to && from !== to)
            .sort((a, b) => b[0].length - a[0].length);
        for (const p of under(dir)) {
            if (!TEXT_EXTENSIONS.has(extname(p))) {
                continue;
            }
            const content = dec.decode(t[p]);
            const next = entries.reduce((r, [from, to]) => r.split(from).join(to), content);
            if (next !== content) {
                t[p] = enc.encode(next);
            }
        }
    };
    const prettifyJsonFile = (p: string) => {
        if (t[p]) {
            t[p] = json(JSON.parse(dec.decode(t[p])));
        }
    };

    for (const p in files) {
        t[`public/${p}`] = files[p];
    }
    delete t['public/index.html'];
    delete t['public/playcanvas-stable.min.js'];

    // moveEsmSource: the scripts to src/scripts/, the bootstrap modules to src/bootstrap/
    const hasEsmBuild = !!t['public/js/index.mjs'];
    const sourceReplacements: Replacements = {};
    if (hasEsmBuild) {
        for (const p of under('public/js/esm-scripts')) {
            const filename = p.slice('public/js/esm-scripts/'.length);
            move(p, `src/scripts/${filename}`);
            const newUrl = encodeRawUrlPath(`scripts/${filename}`);
            sourceReplacements[`js/esm-scripts/${filename}`] = newUrl;
            sourceReplacements[encodeRawUrlPath(`js/esm-scripts/${filename}`)] = newUrl;
        }
        for (const p of under('public/js')) {
            const name = p.slice('public/js/'.length);
            if (name.includes('/')) {
                delete t[p];
            } else {
                move(p, `src/bootstrap/${name}`);
            }
        }

        // normalizeBootstrapSource
        const bootstrap = renameFiles('src/bootstrap', BOOTSTRAP_RENAMES);
        Object.assign(bootstrap, {
            'playcanvas-stable.min.js': 'playcanvas',
            'playcanvas-stable.min.mjs': 'playcanvas',
            './playcanvas-stable.min.js': 'playcanvas',
            './playcanvas-stable.min.mjs': 'playcanvas',
            'from ".playcanvas"': 'from "playcanvas"',
            "from '.playcanvas'": "from 'playcanvas'",
            './__settings__.js': './settings.mjs',
            './__modules__.js': './modules.mjs',
            './__start__.js': './start.mjs',
            './__loading__.js': './loading.mjs'
        });
        delete t['src/bootstrap/playcanvas-stable.min.js'];
        delete t['src/bootstrap/playcanvas-stable.min.mjs'];
        rewriteTextFiles('src/bootstrap', bootstrap);

        rewriteTextFiles('src/scripts', bootstrap);
        for (const p of under('src/scripts')) {
            if (SCRIPT_EXTENSIONS.has(extname(p))) {
                const content = dec.decode(t[p]);
                const next = content.replace(PLAYCANVAS_IMPORT_RE, '$1playcanvas$2');
                if (next !== content) {
                    t[p] = enc.encode(next);
                }
            }
        }
    }

    // rewritePublicConfig
    let configResult: Replacements = {};
    if (t['public/config.json']) {
        const configReplacements: Replacements = {};
        const config: Config = JSON.parse(dec.decode(t['public/config.json']));

        // moveScenes
        if (Array.isArray(config.scenes)) {
            const scenes = config.scenes
                .filter((scene) => scene && scene.url)
                .map((scene) => {
                    const id = basename(scene.url).slice(0, basename(scene.url).length - extname(scene.url).length);
                    return {
                        id,
                        scene,
                        oldUrl: trimRelativeUrl(scene.url),
                        filename: createSceneFilename(scene.name, id)
                    };
                });
            const names = resolveFileCollisions(scenes);
            for (const item of scenes) {
                const filename = names.get(item)!;
                const newUrl = `scenes/${filename}`;
                const from = resolveChildPath('public', decodeUrlPath(item.oldUrl));
                const to = resolveChildPath('src/data/scenes', [filename]);
                if (from && to && t[from]) {
                    move(from, to);
                    prettifyJsonFile(to);
                }
                configReplacements[item.oldUrl] = newUrl;
                configReplacements[normalizeUrlPath(item.oldUrl)] = newUrl;
                configReplacements[`./${item.oldUrl}`] = newUrl;
                configReplacements[`./${normalizeUrlPath(item.oldUrl)}`] = newUrl;
                item.scene.url = newUrl;
            }
        }

        // moveAssets, keyed by the asset docs the branch has
        const root = 'public/files/assets';
        const found = under(root);
        if (found.length) {
            const docs = Object.values(input.assets);
            const folders = docs.filter((d) => d.type === 'folder');
            const assets = new Map(docs.filter((d) => d.type !== 'folder').map((d) => [`${d.item_id}`, d]));
            const configAssets = new Map(
                Object.values(config.assets || {})
                    .filter((a) => a && a.id !== undefined)
                    .map((a) => [`${a.id}`, a])
            );
            const wasmScriptIds = new Set(
                Object.values(config.assets || {})
                    .filter((a) => a && a.type === 'wasm' && a.data)
                    .flatMap((a) => [a.data!.glueScriptId, a.data!.fallbackScriptId])
                    .filter((id) => id !== undefined && id !== null)
                    .map((id) => `${id}`)
            );
            const entries: Entry[] = found.map((file) => {
                const parts = file.slice(root.length + 1).split('/');
                const [id, , ...filename] = parts;
                const doc = assets.get(id) || configAssets.get(id);
                return {
                    id,
                    file,
                    type: doc?.type,
                    path: Array.isArray((doc as AssetDoc | undefined)?.path)
                        ? (doc as AssetDoc).path.map((i) => `${i}`)
                        : [],
                    filename: filename.length ? filename.join('/') : basename(file),
                    oldUrl: `files/assets/${parts.join('/')}`
                };
            });
            const { folderNames, fileNames } = resolveNames(folders, entries);

            for (const entry of entries) {
                const folderPath = entry.path.map((id) => folderNames.get(id) || `folder.${id}`);
                const rootName = entry.type === 'script' && !wasmScriptIds.has(entry.id) ? 'scripts' : 'assets';
                const newUrl = encodeRawUrlPath([rootName, ...folderPath, fileNames.get(entry)].join('/'));
                const target = resolveChildPath(
                    rootName === 'scripts' ? 'src/scripts' : 'public/assets',
                    decodeUrlPath(newUrl.slice(rootName.length + 1))
                );
                if (!target) {
                    throw new Error(`Invalid export path: ${newUrl}`);
                }
                move(entry.file, target);
                configReplacements[entry.oldUrl] = newUrl;
                configReplacements[encodeRawUrlPath(entry.oldUrl)] = newUrl;
            }
        }

        configResult = { ...sourceReplacements, ...configReplacements };
        config.scenes?.forEach((scene) => {
            if (scene.url) {
                scene.url = replaceUrl(scene.url, configResult);
            }
        });
        Object.values(config.assets ?? {}).forEach((asset) => {
            if (!asset.file) {
                return;
            }
            if (asset.file.url) {
                asset.file.url = replaceUrl(asset.file.url, configResult);
            }
            Object.values(asset.file.variants || {}).forEach((variant) => {
                if (variant.url) {
                    variant.url = replaceUrl(variant.url, configResult);
                }
            });
        });
        t['src/data/config.json'] = json(config);
        delete t['public/config.json'];
    }

    const publicRenames = renameFiles('public', PUBLIC_RENAMES);

    // moveClassicBootstrap
    const classicRenames = renameFiles('public', CLASSIC_BOOTSTRAP_RENAMES);
    for (const f of Object.values(CLASSIC_BOOTSTRAP_RENAMES)) {
        if (t[`public/${f}`]) {
            move(`public/${f}`, `src/bootstrap/${f}`);
        }
    }

    const replacements = { ...sourceReplacements, ...publicRenames, ...classicRenames, ...configResult };

    rewriteTextFiles('public', replacements);
    rewriteTextFiles('src', replacements);

    // rewriteEsmSettings: the config and scene urls vite serves
    const settings = t['src/bootstrap/settings.mjs'] && dec.decode(t['src/bootstrap/settings.mjs']);
    if (settings) {
        let next = settings
            .replace(/export const CONFIG_FILENAME = [^;]+;/, 'export const CONFIG_FILENAME = configUrl;')
            .replace(/export const SCENE_PATH = ([^;]+);/, 'export const SCENE_PATH = getSceneUrl($1);');
        if (next !== settings && !next.includes("from '../main.mjs'")) {
            next = `import { configUrl, getSceneUrl } from '../main.mjs';\n${next}`;
        }
        if (next !== settings) {
            t['src/bootstrap/settings.mjs'] = enc.encode(next);
        }
    }

    // exportNpmFavicon: the project thumbnails, or the logo
    let favicon: string | null = null;
    const thumbs = input.thumbs;
    if (thumbs && NPM_THUMBNAILS.every((f) => thumbs[f])) {
        NPM_THUMBNAILS.forEach((f) => (t[`public/thumbs/${f}`] = thumbs[f]));
        favicon = NPM_FAVICON_PATH;
    } else {
        const top = new Set(under('public').map((p) => p.slice('public/'.length).split('/')[0]));
        const logo = [...top].find((f) => {
            const ext = extname(f);
            return f.slice(0, f.length - ext.length) === 'logo' && LOGO_EXTENSIONS.has(ext.toLowerCase());
        });
        favicon = logo ? encodeRawUrlPath(logo) : null;
    }

    prettifyJsonFile('public/manifest.json');

    // the import map's script paths, which vite resolves as rollup's alias did
    const exported = Object.values(input.assets).filter((a) => a.source === false && !a.exclude);
    const [importMap] = exportImportMap(exported, input.files, input.project.settings);
    const aliases = Object.entries(importMap.imports ?? {})
        .filter(([, v]) => hasEsmBuild && v.startsWith('./'))
        .map(([k, v]): [string, string] => [k, `./src/scripts/${v.slice(2).replace(/\/+$/, '')}`]);

    const name = input.options.name || input.project.name;
    t['package.json'] = json(createPackageJson(name, input.options.engineVersion));
    t['vite.config.js'] = enc.encode(createViteConfig(aliases));
    t['index.html'] = enc.encode(createNpmIndexHtml(name, favicon));
    t['README.md'] = enc.encode(createNpmReadme(name));
    t['src/main.mjs'] = enc.encode(createNpmMainScript(hasEsmBuild));
    return t;
};

/**
 * Exports a project as hosted's npm + vite download, zipped. Files that are compressed already are
 * stored, the rest deflated.
 *
 * @param input - The export input.
 * @returns The zip.
 */
export const downloadZip = async (input: ExportInput) => {
    const tree = prepareNpmProject(await exportProject(input), input);
    const zippable: Zippable = {};
    for (const [p, bytes] of Object.entries(tree)) {
        zippable[p] = COMPRESSED_EXTENSIONS.has(extname(p).toLowerCase()) ? [bytes, { level: 0 }] : bytes;
    }
    return zipSync(zippable);
};
