import type { BackendServices } from '@/common/backend';
import { Schema } from '@/editor-api/schema';
import SCHEMA from '@/json/editor-schema.json';

import { devDependencies } from '../../package.json';

// the single in-memory project/scene/user; these ids also spell the sharedb doc ids in ./seed
export const PROJECT_ID = 1;
export const USER_ID = 1;
export const USERNAME = 'local';
// kept from the lite naming: the console worker stores log history in IndexedDB by branch id
export const BRANCH_ID = 'lite';
export const SCENE_ID = '1';
export const SCENE_UNIQUE_ID = '1';
export const SCENE_NAME = 'Untitled';
export const PROJECT_NAME = 'Local';
export const PROJECT_SETTINGS_ID = `project_${PROJECT_ID}`;
export const USER_SETTINGS_ID = `user_${USER_ID}`;
export const PROJECT_USER_SETTINGS_ID = `project_${PROJECT_ID}_${USER_ID}`;
export const PROJECT_PRIVATE_SETTINGS_ID = `project-private_${PROJECT_ID}`;
export const USER_DATA_ID = `${SCENE_UNIQUE_ID}_${USER_ID}`;

export const TIPS = {
    assets: false,
    controls: false,
    dashboard: true,
    entityInspector: false,
    hierarchy: false,
    howdoi: true,
    launch: false,
    mainMenu: true,
    soundComponent: true,
    store: true
};

// mirrors the scene document version the backend stamps on new scenes
export const SCENE_VERSION = 31;

export const ENGINE_VERSION = devDependencies.playcanvas;

// the urls the socket clients open; the local transport answers each with a SharedWorker port
export const REALTIME_URL = 'local:realtime';
export const MESSENGER_URL = 'local:messenger';
export const RELAY_URL = 'local:relay';

/** The vendored schema catalog. */
export const schema = new Schema(SCHEMA);

export { SCHEMA };

/**
 * The project settings a new project gets. The three overrides are where the backend's new-project
 * values deliberately differ from the schema defaults; `engineV2` especially, since a false value
 * puts `scene-settings.ts` into its migrate-and-reload path, which loops forever with no backend.
 */
export const PROJECT_SETTINGS = {
    ...schema.settings.getDefaultProjectSettings(),
    engineV2: true,
    powerPreference: 'high-performance',
    useGamepads: false
};

// the workflows the local backend cannot serve; their pickers still open where the reads are served
export const UNSUPPORTED_SERVICES: (keyof BackendServices)[] = [
    'sceneManagement',
    'assetReimport',
    'assetDuplication',
    'assetPaste',
    'projectManagement',
    'projectTransfer',
    'teamManagement',
    'accountManagement',
    'projectExport',
    'projectImport',
    'jobs',
    'publishing',
    'downloads',
    'storeImport',
    'storePublishing',
    'branches',
    'checkpoints',
    'diffs',
    'merges',
    'onboarding',
    'pages'
];

// the url block every local page shares. frontend is root-absolute, not './': `scenes-load.ts`
// pushStates to /editor/scene/<id>, which would otherwise repoint every worker and wasm url
export const URL_BASE = {
    api: '/api',
    home: location.origin,
    frontend: '/',
    // same public cdn url the backend injects; only the launch page, script parsing and
    // intellisense read it, the editor viewport runs the bundled engine
    engine: `https://code.playcanvas.com/playcanvas-${ENGINE_VERSION}.min.js`,
    realtime: { http: REALTIME_URL },
    messenger: { http: '', ws: MESSENGER_URL },
    relay: { http: '', ws: RELAY_URL }
};

export const ENGINE_VERSIONS = {
    current: { version: ENGINE_VERSION, description: `${ENGINE_VERSION} (Current)` },
    force: { version: ENGINE_VERSION, description: `${ENGINE_VERSION} (Current)` }
};
