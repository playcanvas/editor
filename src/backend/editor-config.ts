import {
    BRANCH_ID,
    ENGINE_VERSIONS,
    PROJECT,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCHEMA,
    TIPS,
    UNSUPPORTED_SERVICES,
    URL_BASE,
    USERNAME,
    USER_ID,
    WASM_MODULES,
    pagePath
} from '@/backend/config-base';
import type { EditorConfig } from '@/editor-api';

import { version } from '../../package.json';

// the scene in the url, or none on a project url, where the editor lists the scenes to pick from.
// locally a scene's id and unique id are the same number
const SCENE = pagePath().match(/^\/editor\/scene\/(\d+)/)?.[1] ?? '';

// ProjectSettings has no `id`, but the editor reads `config.project.settings.id`
const settings = { ...PROJECT_SETTINGS, id: PROJECT_SETTINGS_ID } as unknown as EditorConfig['project']['settings'];

export const DEFAULT_CONFIG: EditorConfig = {
    version,
    self: {
        id: USER_ID,
        username: USERNAME,
        // `guide-intro.ts` indexes into flags.tips; every other read is a truthiness check
        flags: { tips: { ...TIPS } },
        branch: {
            id: BRANCH_ID,
            name: 'main',
            createdAt: new Date(0).toISOString(),
            latestCheckpointId: ''
        },
        plan: { id: 0, type: 'personal' },
        locale: 'en-US'
    },
    owner: {
        id: USER_ID,
        username: USERNAME,
        plan: { id: 0, type: 'personal' },
        size: 0,
        diskAllowance: Number.MAX_SAFE_INTEGER
    },
    accessToken: '',
    project: {
        id: PROJECT_ID,
        name: PROJECT_NAME,
        description: PROJECT.description,
        // self must be an admin or every write path is gated off
        permissions: { admin: [USER_ID], read: [], write: [] },
        private: PROJECT.private,
        privateAssets: false,
        hasPrivateSettings: true,
        primaryApp: 0,
        playUrl: '',
        thumbnails: {},
        masterBranch: BRANCH_ID,
        settings
    },
    aws: { s3Prefix: '' },
    store: { sketchfab: { clientId: '', cookieName: '', redirectUrl: '' } },
    scene: { id: SCENE, uniqueId: SCENE },
    url: {
        ...URL_BASE,
        // read with `new URL()` at module eval, so it has to be absolute. the trailing slash is
        // the scene id separator, matching the hosted `.../launch/`
        launch: `${URL_BASE.home}/launch/`,
        store: '',
        howdoi: '',
        static: '',
        images: ''
    },
    engineVersions: ENGINE_VERSIONS,
    sentry: { enabled: false },
    metrics: { env: 'local', send: false },
    oneTrustDomainKey: '',
    unsupported: UNSUPPORTED_SERVICES,
    schema: SCHEMA as EditorConfig['schema'],
    wasmModules: WASM_MODULES
};
