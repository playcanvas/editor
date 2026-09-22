import {
    BRANCH_ID,
    ENGINE_VERSIONS,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCENE_NAME,
    SCENE_UNIQUE_ID,
    SCHEMA,
    URL_BASE,
    USERNAME,
    USER_ID
} from '@/demo/config-base';
import { installLocalSocket } from '@/demo/local-socket';
import { installRestShim } from '@/demo/rest-shim';
import type { LaunchConfig } from '@/editor-api';

// /launch/<sceneId>
const sceneId = location.pathname.split('/').filter(Boolean)[1] ?? '';

// ProjectSettings has no `id`, but the launch page reads the same settings observer as the editor
const settings = { ...PROJECT_SETTINGS, id: PROJECT_SETTINGS_ID } as unknown as LaunchConfig['project']['settings'];

window.config = {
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
    // the demo backend holds one scene, so the path only decides what the tab calls itself
    scene: { id: sceneId, uniqueId: SCENE_UNIQUE_ID },
    scenes: [{ name: SCENE_NAME, url: `${location.origin}/launch/${sceneId}` }],
    url: {
        ...URL_BASE,
        engineExtras: '',
        // 3d physics needs an ammo build to point at, which the demo has no way to serve
        physics: '',
        webvr: '',
        scriptsBeforeEngine: [],
        scriptsAfterEngine: []
    },
    importMap: '',
    sentry: { enabled: false },
    metrics: { env: 'demo', send: false },
    oneTrustDomainKey: '',
    schema: SCHEMA as LaunchConfig['schema'],
    engineVersions: ENGINE_VERSIONS,
    wasmModules: []
} satisfies LaunchConfig;

installLocalSocket();
installRestShim();
