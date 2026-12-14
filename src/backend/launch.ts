import {
    BRANCH_ID,
    ENGINE_VERSIONS,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCHEMA,
    UNSUPPORTED_SERVICES,
    URL_BASE,
    USERNAME,
    USER_ID
} from '@/backend/config-base';
import { installProjectSync } from '@/backend/project';
import { installRestShim } from '@/backend/rest-shim';
import { controlled, installSocketShim } from '@/backend/socket';
import type { LaunchAsset } from '@/backend/wasm-modules';
import { engineScripts, fileUrl, wasmModules } from '@/backend/wasm-modules';
import { restRequest } from '@/backend/worker-client';
import { BASE_HREF } from '@/common/base-href';
import type { LaunchConfig } from '@/editor-api';

// a variable, so the bundler leaves the import to the page's import map
const ENGINE = 'playcanvas';

type ImportMap = { imports?: Record<string, string> };

// <base><sceneId>
const sceneId = location.pathname.slice(BASE_HREF.length);

// ProjectSettings has no `id`, but the launch page reads the same settings observer as the editor
const settings = { ...PROJECT_SETTINGS, id: PROJECT_SETTINGS_ID } as unknown as LaunchConfig['project']['settings'];

const config = {
    self: {
        id: USER_ID,
        username: USERNAME,
        branch: { id: BRANCH_ID },
        locale: 'en-US'
    },
    project: {
        id: PROJECT_ID,
        name: PROJECT_NAME,
        repositoryUrl: '',
        scriptPrefix: '',
        hasReadAccess: true,
        settings
    },
    // locally a scene's id and unique id are the same number
    scene: { id: sceneId, uniqueId: sceneId },
    // filled in from the worker below
    scenes: [],
    url: {
        ...URL_BASE,
        engineExtras: '',
        // 3d physics needs an ammo build to point at, which local mode has no way to serve
        physics: '',
        webvr: '',
        scriptsBeforeEngine: [],
        scriptsAfterEngine: []
    },
    importMap: '',
    sentry: { enabled: false },
    metrics: { env: 'local', send: false },
    oneTrustDomainKey: '',
    unsupported: UNSUPPORTED_SERVICES,
    schema: SCHEMA as LaunchConfig['schema'],
    engineVersions: ENGINE_VERSIONS,
    wasmModules: []
} satisfies LaunchConfig;

window.config = config;

installRestShim();
installSocketShim();
installProjectSync('Launch');

// the project's assets, for the wasm modules and engine scripts hosted lists from them
const assets = () =>
    restRequest('GET', `/api/projects/${PROJECT_ID}/assets`).then((res) =>
        res.status === 200
            ? Promise.all(
                  (res.body as { id: number }[]).map(({ id }) =>
                      restRequest('GET', `/api/assets/${id}`).then((a) => a.body as LaunchAsset)
                  )
              )
            : []
    );

// hosted renders the session's settings and scenes into the page, while here they live in the
// worker. the launch bundle reads them on DOMContentLoaded, so the event is held until they land
const ready = Promise.all([
    restRequest('GET', `/api/projects/${PROJECT_ID}`),
    restRequest('GET', `/api/projects/${PROJECT_ID}/scenes`),
    assets(),

    // a popup opened from about:blank starts uncontrolled in firefox, and the `<script src>` loads
    // below only reach the backend through the service worker
    controlled()
])
    .then(([project, scenes, list]) => {
        if (project.status === 200) {
            config.project.settings = (project.body as LaunchConfig['project']).settings;
        }
        if (scenes.status === 200) {
            // the hosted scene url, which the launch scene handler parses the id from
            config.scenes = (scenes.body as { result: { id: number; name: string }[] }).result.map((s) => ({
                name: s.name,
                url: `${s.id}.json`
            }));
        }
        config.wasmModules = wasmModules(list, BRANCH_ID);
        const scripts = engineScripts(list, config.project.settings, BRANCH_ID);
        config.url.scriptsBeforeEngine = scripts.before;
        config.url.scriptsAfterEngine = scripts.after;
        // hosted serves its esm template, which loads the engine and these as modules, once a project
        // has an esm script, and its classic template otherwise
        const esm =
            !config.project.settings.useLegacyScripts &&
            list.some((a) => a.type === 'script' && a.file?.filename.endsWith('.mjs'));
        if (!esm) {
            return false;
        }

        // the esm template's import map: the project's import map asset's imports, with the engine's
        const map = list.find((a) => String(a.id) === String(config.project.settings.importMap));
        const user = map?.file
            ? restRequest('GET', fileUrl(map, BRANCH_ID))
                  .then((res) => JSON.parse(new TextDecoder().decode(res.body as ArrayBuffer)) as ImportMap | null)
                  .catch((err: unknown) => {
                      console.error('local launch import map failed', err);
                      return null;
                  })
            : Promise.resolve(null);
        return user.then((m) => {
            config.importMap = JSON.stringify(
                { imports: { ...m?.imports, playcanvas: URL_BASE.engine.replace(/\.js$/, '.mjs') } },
                null,
                2
            );
            const el = document.createElement('script');
            el.type = 'importmap';
            el.textContent = config.importMap;
            document.head.appendChild(el);
            return true;
        });
    })
    .catch((err: unknown) => {
        console.error('local launch config failed', err);
        return false;
    })
    .then(async (esm) => {
        // resolves once the script has run; a failed one is skipped, as a page tag is
        const load = (src: string) =>
            new Promise<void>((resolve) => {
                const el = document.createElement('script');
                el.type = esm ? 'module' : 'text/javascript';
                el.src = src;
                el.onload = el.onerror = () => resolve();
                document.body.appendChild(el);
            });

        // the hosted launch template's order, which a static shell can't render
        for (const { url } of config.url.scriptsBeforeEngine) {
            await load(url);
        }

        if (esm) {
            const pc = await import(ENGINE);

            // ES Modules do not allow mutating imports.
            // This provides a readable global `pc` which errors if the `pc` is mutated directly
            let warned = false;
            (window as unknown as { pc: typeof pc }).pc = new Proxy(pc, {
                get: (target, prop, receiver) => Reflect.get(target, prop, receiver),
                set: () => {
                    if (!warned) {
                        console.error(
                            '\nWriting to the "pc" global is not supported in projects containing ESM Scripts.\n' +
                                'To fix this, remove the assignment and import directly from \'playcanvas\' wherever you need to reference "pc".\n'
                        );
                    }
                    warned = true;
                    return false;
                }
            });
        } else {
            // the classic template's engine build, whose `pc` global scripts may extend
            await load(URL_BASE.engine);
        }

        for (const { url } of config.url.scriptsAfterEngine) {
            await load(url);
        }

        await load(`${URL_BASE.frontend}js/pc-bootstrap.js`);
        await load(`${URL_BASE.frontend}js/launch.js`);
    });

let held = true;
window.addEventListener(
    'DOMContentLoaded',
    (e) => {
        if (!held) {
            return;
        }
        e.stopImmediatePropagation();
        ready.then(() => {
            held = false;
            document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
        });
    },
    { capture: true }
);
