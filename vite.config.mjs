import fs from 'fs';
import path from 'path';

import { sentryEsbuildPlugin } from '@sentry/esbuild-plugin';
import autoprefixer from 'autoprefixer';
import { context } from 'esbuild';
import { polyfillNode } from 'esbuild-plugin-polyfill-node';
import postcss from 'postcss';
import * as sass from 'sass-embedded';
import { defineConfig } from 'vite';

/** @import { BuildOptions } from 'esbuild' */
/** @import { Plugin } from 'vite' */

const production = process.env.NODE_ENV === 'production';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

// the path the build's files and local api are served under, e.g. /editor/_local/ on playcanvas.com, where
// the local pages keep the hosted editor's urls
const BASE_HREF = process.env.BASE_HREF || '/';
if (!/^\/(.+\/)?$/.test(BASE_HREF)) {
    throw new Error(`BASE_HREF must start and end with a slash: ${BASE_HREF}`);
}

// the shells' placeholder for BASE_HREF
const BASE_PLACEHOLDER = '__BASE_HREF__';

// must match the release the sentry client reports under (see src/common/sentry.ts)
const SENTRY_RELEASE = `playcanvas-editor@${pkg.version}`;

// sourcemap upload is only attempted for production builds that carry the full sentry target
// (url, org, project, token) in the environment, so local and watch builds never contact sentry.
// telemetry is off so the plugin never reports to sentry.io
const SENTRY_UPLOAD =
    production &&
    ['SENTRY_URL', 'SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_AUTH_TOKEN'].every((k) => Boolean(process.env[k]));

// createLog('<PATH>') in page source is filled at bundle time with the file's directory relative to
// src (e.g. editor/pickers/version-control), so modules never hand-write their own sentry source tag
const SRC_DIR = path.resolve('src');
const SOURCE_PLACEHOLDER = '<PATH>';
const SOURCE_PLACEHOLDER_RE = new RegExp(`createLog\\((['"])${SOURCE_PLACEHOLDER}\\1\\)`, 'g');

// rollup requires an input — these let us feed it an empty module so esbuild does the real work
const VIRTUAL_INPUT = 'virtual:empty';
const VIRTUAL_RESOLVED = '\0virtual:empty';
const NOOP_OUTPUT = '.noop.js';

// destinations are relative to the output directory
const STATIC_ASSETS = [
    { src: 'node_modules/monaco-editor/min/vs', dest: 'js/monaco-editor/min/vs' },
    { src: 'node_modules/monaco-themes/themes', dest: 'json/monaco-themes' },
    { src: 'src/json/monaco-themes', dest: 'json/monaco-themes' },
    { src: 'static/json', dest: 'static/json' },
    { src: 'static/img', dest: 'static/img' },
    { src: 'static/fonts', dest: 'static/fonts' },
    { src: 'src/wasm/lodepng', dest: 'wasm/lodepng' },
    { src: 'src/wasm/codecs', dest: 'wasm/codecs' },
    { src: 'node_modules/@playcanvas/msdfgen-wasm/dist/msdfgen.wasm', dest: 'js/msdfgen.wasm' },
    { src: 'node_modules/@playcanvas/attribute-parser/dist/libs.d.ts', dest: 'types/libs.d.ts' }
];

const ENGINE_VERSION = pkg.devDependencies.playcanvas;
const ENGINE_BUILD = 'node_modules/playcanvas/build';

// the local shells, the launch page's canvas bootstrap and hosted's basis and draco
// decoders, vendored from hosted, the seeded project's asset files, and the engine, named like
// the cdn's so the engine settings panel shows its version
const LOCAL_ASSETS = [
    { src: 'static/index.html', dest: 'index.html' },
    { src: 'static/editor-blank.html', dest: 'editor-blank.html' },
    { src: 'static/code-editor.html', dest: 'code-editor.html' },
    { src: 'static/launch.html', dest: 'launch.html' },
    { src: 'static/js/pc-bootstrap.js', dest: 'js/pc-bootstrap.js' },
    { src: 'static/module', dest: 'module' },
    { src: 'static/project/files', dest: 'static/project/files' },
    { src: 'static/project/thumbnails', dest: 'static/project/thumbnails' },

    // the download export's files, fetched at their source paths (see `STATIC_FILES`)
    { src: 'static/export', dest: 'static/export' },
    { src: 'static/js/pc-bootstrap.js', dest: 'static/js/pc-bootstrap.js' },
    { src: `${ENGINE_BUILD}/playcanvas.min.js`, dest: `js/engine/playcanvas-${ENGINE_VERSION}.min.js` },
    { src: `${ENGINE_BUILD}/playcanvas.min.mjs`, dest: `js/engine/playcanvas-${ENGINE_VERSION}.min.mjs` },
    { src: `${ENGINE_BUILD}/playcanvas.d.ts`, dest: `js/engine/playcanvas-${ENGINE_VERSION}.d.ts` }
];

const OUT_DIR = 'dist';

// the pages whose offline shell loads a local backend bootstrap before the page bundle
const LOCAL_PAGES = ['editor', 'editor-blank', 'launch', 'code-editor'];

// which shell answers each hosted route, since local mode has no server to render them
/** @type {[RegExp, string][]} */
const LOCAL_SHELLS = [
    [/^\/editor\/?$/, '/editor-blank.html'],
    [/^\/editor\/code\//, '/code-editor.html'],
    [/^\/editor\/(scene|project)\//, '/index.html'],
    [new RegExp(`^${BASE_HREF}\\d+$`), '/launch.html']
];

// `assets-mapping.ts` registers the service worker at its hosted path under the base (see `SW_URL` in
// src/common/base-href.ts) and claims the hosted editor's pages, or the root without a base
const LOCAL_SW_ROUTE = `${BASE_HREF}editor/scene/js/url-map.sw.js`;
const LOCAL_SW_FILE = `${BASE_HREF}js/backend/api.sw.js`;
const LOCAL_SW_SCOPE = BASE_HREF === '/' ? '/' : '/editor';

const STUBBED_NODE_MODULES = ['worker_threads', 'path', 'fs'];
// the font-generate worker bundles msdfgen-wasm, whose node-only branches pull these in
const WORKER_STUBBED_NODE_MODULES = [...STUBBED_NODE_MODULES, 'module', 'crypto', 'url'];

/**
 * Formats a duration in milliseconds to a human-readable string.
 *
 * @param {number} ms - Duration in milliseconds.
 * @returns {string} Formatted time string.
 */
const ts = (ms) => {
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
};

/**
 * ANSI color codes.
 */
const color = {
    /**
     * @param {string} s - Text to wrap.
     * @returns {string} Bold ANSI string.
     */
    bold: (s) => `\x1b[1m${s}\x1b[22m`,
    /**
     * @param {string} s - Text to wrap.
     * @returns {string} Cyan ANSI string.
     */
    cyan: (s) => `\x1b[36m${s}\x1b[39m`,
    /**
     * @param {string} s - Text to wrap.
     * @returns {string} Green ANSI string.
     */
    green: (s) => `\x1b[32m${s}\x1b[39m`,
    /**
     * @param {string} s - Text to wrap.
     * @returns {string} Yellow ANSI string.
     */
    yellow: (s) => `\x1b[33m${s}\x1b[39m`
};

/**
 * Copies files and directories from a list of { src, dest } entries.
 * Infers file vs directory from whether src has a file extension.
 *
 * @param {{ src: string, dest: string }[]} assets - Assets to copy.
 * @param {string} out - The output directory the destinations are relative to.
 */
const copy = (assets, out) => {
    for (const { src, dest: rel } of assets) {
        if (!fs.existsSync(src)) {
            continue;
        }
        const dest = path.join(out, rel);
        if (src.endsWith('.html')) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, fs.readFileSync(src, 'utf8').replaceAll(BASE_PLACEHOLDER, BASE_HREF));
        } else if (path.extname(src)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
        } else {
            fs.mkdirSync(dest, { recursive: true });
            fs.cpSync(src, dest, { recursive: true });
        }
    }
};

const SASS_DIR = 'sass';

/**
 * Compiles all top-level .scss files in SASS_DIR through sass-embedded + postcss/autoprefixer.
 *
 * @param {string} out - The output directory.
 */
const compileSass = async (out) => {
    const cssDir = `${out}/css`;
    const files = fs.readdirSync(SASS_DIR).filter((f) => f.endsWith('.scss'));
    const processor = postcss([autoprefixer]);

    await Promise.all(
        files.map(async (file) => {
            const src = `${SASS_DIR}/${file}`;
            const dest = `${cssDir}/${file.replace('.scss', '.css')}`;

            console.log(color.cyan(`${color.bold(src)} \u2192 ${color.bold(dest)}...`));
            const t0 = performance.now();

            const compiled = await sass.compileAsync(src, { style: 'compressed', logger: sass.Logger.silent });
            const result = await processor.process(compiled.css, { from: undefined });

            fs.mkdirSync(cssDir, { recursive: true });
            fs.writeFileSync(dest, result.css);

            console.log(color.green(`created ${color.bold(dest)} in ${color.bold(ts(performance.now() - t0))}`));
        })
    );
};

/**
 * Stubs out the given Node built-in modules with an empty default export.
 *
 * @param {string[]} modules - Module names to stub.
 * @returns {object} An esbuild plugin.
 */
const emptyNodeModulesPlugin = (modules) => ({
    name: 'empty-node-modules',
    setup(build) {
        const filter = new RegExp(`^(node:)?(${modules.join('|')})$`);
        build.onResolve({ filter }, (args) => ({
            path: args.path,
            namespace: 'empty-node-module'
        }));
        build.onLoad({ filter: /.*/, namespace: 'empty-node-module' }, () => ({
            contents: 'export default {};',
            loader: 'js'
        }));
    }
});

/**
 * Bundle-time source rewrites for page code: swaps `.font-regular` for `.font-regular-disabled` to
 * prevent PCUI font loading, and fills `createLog('<PATH>')` with the file's directory relative to
 * src so each module's sentry `source` tag tracks its location instead of being hand-written.
 *
 * @returns {object} An esbuild plugin.
 */
const replacePlugin = () => ({
    name: 'replace',
    setup(build) {
        build.onLoad({ filter: /\.[jt]sx?$/ }, async (args) => {
            // skip deps and standalone bundles that don't use pcui fonts
            if (
                args.path.includes('node_modules') ||
                args.path.includes('/workers/') ||
                args.path.includes('/plugins/') ||
                args.path.includes('/sw/')
            ) {
                return;
            }
            const src = await fs.promises.readFile(args.path, 'utf8');
            if (!src.includes('.font-regular') && !src.includes(SOURCE_PLACEHOLDER)) {
                return;
            }
            const dir = path.dirname(path.relative(SRC_DIR, args.path)).split(path.sep).join('/');
            return {
                contents: src
                    .replaceAll('.font-regular', '.font-regular-disabled')
                    .replace(SOURCE_PLACEHOLDER_RE, `createLog('${dir}')`),
                loader: path.extname(args.path).slice(1)
            };
        });
    }
});

/**
 * Maps bare import specifiers to global variables at bundle time.
 *
 * @param {Record<string, string>} globals - Map of module name to global variable expression.
 * @returns {object} An esbuild plugin.
 */
const globalExternalsPlugin = (globals) => ({
    name: 'global-externals',
    setup(build) {
        const filter = new RegExp(
            `^(${Object.keys(globals)
                .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
                .join('|')})$`
        );
        // redirect matched imports to a synthetic module that re-exports the global
        build.onResolve({ filter }, (args) => ({
            path: args.path,
            namespace: 'global-external'
        }));
        build.onLoad({ filter: /.*/, namespace: 'global-external' }, (args) => ({
            contents: `module.exports = ${globals[args.path]};`,
            loader: 'js'
        }));
    }
});

/**
 * esbuild plugin that logs build start/end timing for each watch rebuild.
 *
 * @param {string} input - Entry point path.
 * @param {string} output - Output file path.
 * @returns {object} An esbuild plugin.
 */
const watchLogPlugin = (input, output) => ({
    name: 'watch-log',
    setup(build) {
        let buildStart;

        build.onStart(() => {
            buildStart = performance.now();
            console.log(color.cyan(`${color.bold(input)} \u2192 ${color.bold(output)}...`));
        });
        build.onEnd((result) => {
            const time = ts(performance.now() - buildStart);
            if (result.errors.length) {
                console.log(
                    `\x1b[31m\u2718 ${color.bold(output)} rebuild failed with ${result.errors.length} error(s)\x1b[39m`
                );
            } else {
                console.log(color.green(`created ${color.bold(output)} in ${color.bold(time)}`));
            }
        });
    }
});

/**
 * Adds the sentry plugin to an esbuild config so its output gets a debug id and its js + sourcemap
 * are uploaded, letting sentry resolve minified frames back to src. Scoped to the target's own
 * output so each build uploads only its files.
 *
 * @param {BuildOptions} config - The esbuild config.
 * @returns {BuildOptions} The config with the sentry plugin appended when uploading is enabled.
 */
const withSentry = (config) => {
    if (!SENTRY_UPLOAD) {
        return config;
    }
    const assets = config.outfile ? [config.outfile, `${config.outfile}.map`] : [`${config.outdir}/**`];
    const plugin = sentryEsbuildPlugin({
        url: process.env.SENTRY_URL,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        telemetry: false,
        debug: Boolean(process.env.SENTRY_DEBUG),
        release: {
            name: SENTRY_RELEASE,
            dist: process.env.SENTRY_DIST || undefined,
            setCommits: false,
            deploy: false
        },
        sourcemaps: { assets },
        // a sentry outage must not block an editor release
        errorHandler: (err) => console.warn(color.yellow(`sentry upload failed for ${assets[0]}: ${err.message}`))
    });
    // the plugin wraps each entry in a debug-id proxy module that re-exports a default our entries never
    // define; esbuild warns about it on every target, so silence just that rule
    return {
        ...config,
        plugins: [...(config.plugins || []), plugin],
        logOverride: { ...(config.logOverride || {}), 'import-is-undefined': 'silent' }
    };
};

const stubNodeBuiltins = emptyNodeModulesPlugin(STUBBED_NODE_MODULES);
const stubWorkerNodeBuiltins = emptyNodeModulesPlugin(WORKER_STUBBED_NODE_MODULES);

const pagePlugins = [stubNodeBuiltins, replacePlugin(), polyfillNode()];

/** @type {BuildOptions} */
const shared = {
    bundle: true,
    sourcemap: production ? true : 'linked', // 'linked' avoids inlining maps for faster dev rebuilds
    minify: production,
    target: production ? 'chrome63' : undefined,
    tsconfig: 'tsconfig.json',
    define: {
        'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development'),
        'process.env.BASE_HREF': JSON.stringify(BASE_HREF)
    },
    logLevel: 'warning'
};

/** @type {BuildOptions[]} */
const PAGE_TARGETS = [
    {
        ...shared,
        entryPoints: ['src/editor/index.ts'],
        outfile: 'js/editor.js',
        format: 'iife',
        plugins: pagePlugins,
        define: {
            ...shared.define,
            'import.meta.url': 'undefined' // import.meta not supported in iife
        }
    },
    {
        ...shared,
        entryPoints: ['src/projects/index.ts'],
        outfile: 'js/projects.js',
        format: 'iife',
        plugins: pagePlugins,
        define: {
            ...shared.define,
            'import.meta.url': 'undefined' // import.meta not supported in iife
        }
    },
    {
        ...shared,
        entryPoints: ['src/code-editor/index.ts'],
        outfile: 'js/code-editor.js',
        format: 'esm',
        plugins: pagePlugins,
        define: {
            ...shared.define,
            'import.meta.url': 'undefined' // loaded as UMD in backend, so import.meta is unavailable
        }
    },
    {
        ...shared,
        entryPoints: ['src/launch/index.ts'],
        outfile: 'js/launch.js',
        format: 'iife',
        plugins: [...pagePlugins, globalExternalsPlugin({ playcanvas: 'window.pc' })]
    }
];

// auto-discover plugin/worker/sw entries from their directories
/** @type {BuildOptions[]} */
const PLUGIN_TARGETS = fs.readdirSync('src/plugins').map((file) => ({
    ...shared,
    entryPoints: [`src/plugins/${file}`],
    outfile: `js/plugins/${file.replace(/\.ts$/, '.js')}`,
    format: /** @type {const} */ ('iife'),
    plugins: [stubNodeBuiltins]
}));

/** @type {BuildOptions[]} */
const WORKER_TARGETS = fs.readdirSync('src/workers').map((file) => {
    // the font worker bundles msdfgen-wasm which references import.meta.url; workers load as
    // classic scripts so define it away (to the worker url) and stub its node-only deps
    const isFont = file.startsWith('font-generate');
    return {
        ...shared,
        entryPoints: [`src/workers/${file}`],
        outfile: `js/${file.replace(/\.ts$/, '.js')}`,
        format: /** @type {const} */ ('esm'),
        plugins: [isFont ? stubWorkerNodeBuiltins : stubNodeBuiltins],
        define: isFont ? { ...shared.define, 'import.meta.url': 'self.location.href' } : shared.define
    };
});

/** @type {BuildOptions[]} */
const SERVICE_WORKER_TARGETS = fs.readdirSync('src/sw').map((file) => ({
    ...shared,
    entryPoints: [`src/sw/${file}`],
    outfile: `js/${file.replace(/\.ts$/, '.js')}`,
    format: /** @type {const} */ ('esm'),
    plugins: [stubNodeBuiltins]
}));

/** @type {BuildOptions[]} */
const SHARED_TARGETS = [
    ...PLUGIN_TARGETS,
    ...WORKER_TARGETS,
    ...SERVICE_WORKER_TARGETS,
    {
        ...shared,
        entryPoints: ['src/texture-convert/index.ts'],
        outdir: 'js/texture-convert',
        format: 'esm',
        splitting: true,
        plugins: [stubNodeBuiltins]
    }
];

/**
 * The offline backend: each page's bootstrap, which its shell loads before the page bundle to set
 * `config` and route the page's requests and sockets to the local backend, plus the SharedWorker
 * and service worker it runs on.
 *
 * @type {BuildOptions[]}
 */
const LOCAL_TARGETS = [
    {
        ...shared,
        entryPoints: ['src/timeline-runtime/playcanvas/binding.ts'],
        outfile: 'js/timeline-group.mjs',
        format: 'iife',
        globalName: 'TimelineCore',
        sourcemap: false,
        minify: false,
        footer: { js: fs.readFileSync('src/timeline-runtime/playcanvas/timeline-group.mjs', 'utf8') }
    },
    ...LOCAL_PAGES.map((page) => ({
        ...shared,
        entryPoints: [`src/backend/${page}.ts`],
        outfile: `js/backend/${page}.js`,
        format: /** @type {const} */ ('iife'),
        plugins: pagePlugins
    })),
    {
        ...shared,
        // sharedb's server needs the node `stream` and `util` polyfills, same as the page bundles
        entryPoints: ['src/backend/worker.ts'],
        outfile: 'js/backend/worker.js',
        format: /** @type {const} */ ('esm'),
        plugins: [stubNodeBuiltins, polyfillNode()]
    },
    {
        ...shared,
        entryPoints: ['src/backend/job-worker.ts'],
        outfile: 'js/backend/jobs.js',
        format: /** @type {const} */ ('esm'),
        plugins: [stubNodeBuiltins, polyfillNode()]
    },
    {
        ...shared,
        // the esm download's syntax check, which the backend imports only for an esm project, so the
        // attribute parser it bundles stays out of the worker bundles
        entryPoints: ['src/backend/download/esm-syntax.ts'],
        outfile: 'js/backend/esm-syntax.mjs',
        format: /** @type {const} */ ('esm'),
        plugins: [stubNodeBuiltins]
    },
    {
        ...shared,
        entryPoints: ['src/backend/api.sw.ts'],
        outfile: 'js/backend/api.sw.js',
        format: /** @type {const} */ ('esm'),
        plugins: [stubNodeBuiltins]
    }
];

/**
 * The esbuild configs for a build, with outputs placed in the output directory. The page bundles
 * are the same in every build; the offline backend is added unless the build is online only.
 *
 * @param {boolean} local - Whether to build the offline backend and its shells.
 * @returns {BuildOptions[]} The configs.
 */
const targetsFor = (local) =>
    [...PAGE_TARGETS, ...(local ? LOCAL_TARGETS : []), ...SHARED_TARGETS].map((config) =>
        config.outfile
            ? { ...config, outfile: path.join(OUT_DIR, config.outfile) }
            : { ...config, outdir: path.join(OUT_DIR, config.outdir) }
    );

/**
 * Provides a virtual empty module to satisfy Rollup's input requirement
 * while esbuild handles the real bundling.
 *
 * @param {string} out - The output directory.
 * @returns {Plugin} The virtual empty module plugin.
 */
const virtualEmptyPlugin = (out) => ({
    name: 'virtual-empty',
    resolveId(id) {
        if (id === VIRTUAL_INPUT) {
            return VIRTUAL_RESOLVED;
        }
    },
    load(id) {
        if (id === VIRTUAL_RESOLVED) {
            return '';
        }
    },
    // vite writes the empty chunk to disk despite write:false — clean it up
    closeBundle() {
        fs.rmSync(path.join(out, NOOP_OUTPUT), { force: true });
    }
});

/**
 * Delegates all bundling to esbuild's context API. In production mode it
 * runs one-shot builds; in watch mode it starts esbuild's incremental
 * file watchers for fast rebuilds.
 *
 * @param {boolean} local - Whether to build the offline backend and its shells.
 * @returns {Plugin} The esbuild bundle plugin.
 */
const esbuildBundlePlugin = (local) => {
    const out = OUT_DIR;
    const targets = targetsFor(local);
    let isWatch = false;
    const contexts = [];
    /** @type {fs.FSWatcher | null} */
    let sassWatcher = null;

    return {
        name: 'esbuild-bundle',
        apply: /** @type {const} */ ('build'),

        // detect --watch from vite's resolved config
        configResolved(config) {
            isWatch = !!config.build.watch;
        },

        async buildStart() {
            // skip if already initialized (watch mode re-entry)
            if (contexts.length > 0) {
                return;
            }

            // a production package holds only this build's output
            if (!isWatch) {
                fs.rmSync(out, { recursive: true, force: true });
            }

            copy(local ? [...STATIC_ASSETS, ...LOCAL_ASSETS] : STATIC_ASSETS, out);

            const t0 = performance.now();

            // compile sass in parallel with esbuild contexts
            const sassPromise = compileSass(out);

            // each watch context gets a promise that resolves when its first build completes,
            // so we can print the summary after all initial builds are done
            const firstBuildDone = [];

            const results = await Promise.all(
                targets.map(async (config) => {
                    const input = config.entryPoints[0];
                    const output = /** @type {string} */ (config.outfile || config.outdir);
                    const existing = config.plugins || [];

                    if (isWatch) {
                        // ctx.watch() resolves immediately — use a one-shot onEnd to track completion
                        let resolveFirst;
                        firstBuildDone.push(
                            new Promise((r) => {
                                resolveFirst = r;
                            })
                        );
                        const onFirstBuild = {
                            name: 'first-build-done',
                            setup(build) {
                                let fired = false;
                                build.onEnd(() => {
                                    if (!fired) {
                                        fired = true;
                                        resolveFirst();
                                    }
                                });
                            }
                        };
                        const cfg = { ...config, plugins: [...existing, watchLogPlugin(input, output), onFirstBuild] };
                        const ctx = await context(cfg);
                        await ctx.watch();
                        return ctx;
                    }

                    // production: one-shot build then dispose
                    const ctx = await context(withSentry(config));
                    console.log(color.cyan(`${color.bold(input)} \u2192 ${color.bold(output)}...`));
                    const bt = performance.now();
                    await ctx.rebuild();
                    await ctx.dispose();
                    console.log(
                        color.green(`created ${color.bold(output)} in ${color.bold(ts(performance.now() - bt))}`)
                    );
                    return ctx;
                })
            );

            // wait for sass + all initial watch builds before printing summary
            if (isWatch) {
                await Promise.all([sassPromise, ...firstBuildDone]);
            } else {
                await sassPromise;
            }

            contexts.push(...results);

            if (isWatch) {
                console.log(`\nInitial build in ${ts(performance.now() - t0)} \u2014 watching for changes\u2026`);

                // watch sass/ for changes and recompile on save
                let debounce = null;
                sassWatcher = fs.watch(SASS_DIR, { recursive: true }, (_event, filename) => {
                    if (!filename?.endsWith('.scss')) {
                        return;
                    }
                    clearTimeout(debounce);
                    debounce = setTimeout(() => compileSass(out), 100);
                });
            } else {
                console.log(`\nBuild completed in ${ts(performance.now() - t0)}`);

                // on Vercel, generate a redirect index.html so visiting the
                // deployment URL sends users to the editor with the correct
                // use_local_frontend query parameter for this branch.
                if (process.env.VERCEL) {
                    const owner = (process.env.VERCEL_GIT_REPO_OWNER || 'playcanvas').toLowerCase();
                    const branch = process.env.VERCEL_GIT_COMMIT_REF || 'main';
                    const query = new URLSearchParams({ use_local_frontend: `${owner}:${branch}` });
                    const redirectUrl = `https://playcanvas.com/editor?${query}`;
                    const html = [
                        '<!DOCTYPE html>',
                        '<html><head>',
                        `<meta http-equiv="refresh" content="0;url=${redirectUrl}">`,
                        '</head><body>',
                        `<script>window.location.replace("${redirectUrl}")</script>`,
                        `<p>Redirecting to <a href="${redirectUrl}">${redirectUrl}</a>...</p>`,
                        '</body></html>'
                    ].join('\n');
                    await fs.promises.writeFile(path.join(out, 'index.html'), html);
                    console.log(color.green(`created ${color.bold(path.join(out, 'index.html'))}`));
                }
            }
        },

        closeWatcher() {
            sassWatcher?.close();
            sassWatcher = null;
            for (const ctx of contexts) {
                ctx.dispose?.();
            }
            contexts.length = 0;
        }
    };
};

/**
 * Routes the hosted url shapes to the local shells on the preview server, standing in for the
 * backend's template rendering. Runs before vite's own spa fallback, and leaves `/api/*` and any
 * request for a real file alone so they 404 rather than answering with html.
 *
 * @param {boolean} local - Whether the local pages are served.
 * @returns {Plugin} The routing plugin.
 */
const localRoutingPlugin = (local) => ({
    name: 'local-routing',
    configurePreviewServer(server) {
        if (!local) {
            return;
        }
        server.middlewares.use((req, res, next) => {
            const [pathname] = (req.url || '').split('?');

            if (pathname === LOCAL_SW_ROUTE) {
                req.url = LOCAL_SW_FILE;
                res.setHeader('Service-Worker-Allowed', LOCAL_SW_SCOPE);
                next();
                return;
            }

            // vite's spa fallback would answer a navigation to /api/* with index.html, and the
            // local rest shim expects anything that escapes it to fail, not to parse as json
            if (pathname.startsWith('/api/') || pathname.startsWith(`${BASE_HREF}api/`)) {
                res.statusCode = 404;
                res.end();
                return;
            }

            const wantsHtml = req.method === 'GET' && (req.headers.accept || '').includes('text/html');
            if (!wantsHtml || path.extname(pathname)) {
                next();
                return;
            }

            const shell = LOCAL_SHELLS.find(([re]) => re.test(pathname));
            if (shell) {
                req.url = `${BASE_HREF}${shell[1].slice(1)}`;
            }
            next();
        });
    }
});

// vite orchestrates the build lifecycle; rollup is fed a no-op input
// while esbuildBundlePlugin does the actual bundling via esbuild contexts
// every build emits the page bundles and, unless `--mode online` (the hosted image), the offline
// backend and shells that run them standalone
export default defineConfig(({ mode }) => {
    const local = mode !== 'online';
    return {
        // no spa fallback: a missing file 404s instead of answering with a shell, and
        // `localRoutingPlugin` routes the page urls
        appType: 'mpa',
        base: BASE_HREF,
        build: {
            outDir: OUT_DIR,
            emptyOutDir: false,
            write: false, // prevent rollup from writing output — esbuild handles it
            rollupOptions: {
                input: VIRTUAL_INPUT,
                output: {
                    entryFileNames: NOOP_OUTPUT
                },
                onwarn(warning, defaultHandler) {
                    if (warning.code === 'EMPTY_BUNDLE') {
                        return;
                    }
                    defaultHandler(warning);
                }
            }
        },
        preview: {
            host: '0.0.0.0',
            port: 3487,
            strictPort: true,
            cors: true
        },
        plugins: [virtualEmptyPlugin(OUT_DIR), esbuildBundlePlugin(local), localRoutingPlugin(local)]
    };
});
