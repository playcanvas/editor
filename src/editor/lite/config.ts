import type { EditorConfig } from '@/editor-api';
import {
    BRANCH_ID,
    ENGINE_VERSIONS,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCENE_ID,
    SCENE_UNIQUE_ID,
    SCHEMA,
    URL_BASE,
    USERNAME,
    USER_ID
} from '@/lite/config-base';

// every intro guide is marked seen: the tour points at toolbar entries lite mode hides, and
// `guide-intro.ts` persists a dismissal over REST. note `store` is forced on when falsy, so it
// has to be truthy here or its highlighter shows on its own
const TIPS = {
    assets: true,
    controls: true,
    dashboard: true,
    entityInspector: true,
    hierarchy: true,
    howdoi: true,
    launch: true,
    mainMenu: true,
    soundComponent: true,
    store: true
};

// ProjectSettings has no `id`, but the editor reads `config.project.settings.id`
const settings = { ...PROJECT_SETTINGS, id: PROJECT_SETTINGS_ID } as unknown as EditorConfig['project']['settings'];

export const DEFAULT_CONFIG: EditorConfig = {
    version: 'lite',
    self: {
        id: USER_ID,
        username: USERNAME,
        // `guide-intro.ts` indexes into flags.tips; every other read is a truthiness check
        flags: { tips: TIPS },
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
        description: '',
        // self must be an admin or every write path is gated off
        permissions: { admin: [USER_ID], read: [], write: [] },
        private: true,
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
    scene: { id: SCENE_ID, uniqueId: SCENE_UNIQUE_ID },
    url: {
        ...URL_BASE,
        // read with `new URL()` at module eval, so it has to be absolute. the trailing slash is
        // the scene id separator, matching the hosted `.../launch/`
        launch: `${location.origin}/launch/`,
        store: '',
        howdoi: '',
        static: '',
        images: '',
        relay: { http: '', ws: '' }
    },
    engineVersions: ENGINE_VERSIONS,
    sentry: { enabled: false },
    metrics: { env: 'lite', send: false },
    oneTrustDomainKey: '',
    schema: SCHEMA as EditorConfig['schema'],
    wasmModules: []
};
