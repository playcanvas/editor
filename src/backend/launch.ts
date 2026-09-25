import {
    BRANCH_ID,
    ENGINE_VERSIONS,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCENE_NAME,
    SCHEMA,
    UNSUPPORTED_SERVICES,
    URL_BASE,
    USERNAME,
    USER_ID
} from '@/backend/config-base';
import { installProjectSync } from '@/backend/project';
import { installRestShim } from '@/backend/rest-shim';
import { installSocketShim } from '@/backend/socket';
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
    // locally a scene's id and unique id are the same number
    scene: { id: sceneId, uniqueId: sceneId },
    scenes: [{ name: SCENE_NAME, url: `${location.origin}/launch/${sceneId}` }],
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

installRestShim();
installSocketShim();
installProjectSync('Launch');
