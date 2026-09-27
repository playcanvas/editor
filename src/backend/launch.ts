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
import { installSocketShim } from '@/backend/socket';
import type { LaunchAsset } from '@/backend/wasm-modules';
import { wasmModules } from '@/backend/wasm-modules';
import { restRequest } from '@/backend/worker-client';
import type { LaunchConfig } from '@/editor-api';

// /launch/<sceneId>
const sceneId = location.pathname.split('/').filter(Boolean)[1] ?? '';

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

// the project's assets, for the wasm modules hosted lists from them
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
    assets()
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
    })
    .catch((err: unknown) => console.error('local launch config failed', err));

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
