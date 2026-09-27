import type { BackendServices } from '@/common/backend';
import { Schema } from '@/editor-api/schema';
import SCHEMA from '@/json/editor-schema.json';

import { devDependencies } from '../../package.json';
import PROJECT from '../../static/project/project.json';
import SCENES from '../../static/project/scenes.json';

// the seeded project, in project export archive shape
export { PROJECT, SCENES };

const [SCENE] = Object.values(SCENES);

// the single in-memory project and user; these ids also spell the sharedb doc ids in ./seed
export const PROJECT_ID = PROJECT.id;
export const USER_ID = 1;
export const USERNAME = 'local';
// kept from the lite naming: the console worker stores log history in IndexedDB by branch id
export const BRANCH_ID = 'lite';
export const SCENE_NAME = SCENE.name;
export const PROJECT_NAME = PROJECT.name;
export const PROJECT_SETTINGS_ID = `project_${PROJECT_ID}`;
export const USER_SETTINGS_ID = `user_${USER_ID}`;
export const PROJECT_USER_SETTINGS_ID = `project_${PROJECT_ID}_${USER_ID}`;
export const PROJECT_PRIVATE_SETTINGS_ID = `project-private_${PROJECT_ID}`;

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

export const ENGINE_VERSION = devDependencies.playcanvas;

// the urls the socket clients open; the local transport answers each with a SharedWorker port
export const REALTIME_URL = 'local:realtime';
export const MESSENGER_URL = 'local:messenger';
export const RELAY_URL = 'local:relay';

/** The vendored schema catalog. */
export const schema = new Schema(SCHEMA);

export { SCHEMA };

/**
 * The seeded project settings over the schema defaults, as the import job materializes them, so a
 * field added to the schema is filled in. The file keeps `engineV2` true, since a false value puts
 * `scene-settings.ts` into its migrate-and-reload path, which loops forever with no backend.
 */
export const PROJECT_SETTINGS = {
    ...schema.settings.getDefaultProjectSettings(),
    ...PROJECT.settings
};

// the workflows the local backend cannot serve; their pickers still open where the reads are served
export const UNSUPPORTED_SERVICES: (keyof BackendServices)[] = [
    'assetReimport',
    'projectManagement',
    'projectTransfer',
    'teamManagement',
    'accountManagement',
    'projectExport',
    'projectImport',
    'jobs',
    'entityJobs',
    'publishing',
    'downloads',
    'storeImport',
    'storePublishing',
    'sketchfabCatalog',
    'branches',
    'checkpoints',
    'diffs',
    'merges',
    'onboarding',
    'maintenanceNotices',
    'pages'
];

// the url block every local page shares. frontend is root-absolute, not './': `scenes-load.ts`
// pushStates to /editor/scene/<id>, which would otherwise repoint every worker and wasm url
export const URL_BASE = {
    api: '/api',
    home: location.origin,
    frontend: '/',
    // the build's copy of the cdn engine; only script parsing and intellisense read it, the editor
    // viewport runs the bundled engine and the launch shell imports the module build
    engine: `${location.origin}/js/engine/playcanvas-${ENGINE_VERSION}.min.js`,
    realtime: { http: REALTIME_URL },
    messenger: { http: '', ws: MESSENGER_URL },
    relay: { http: '', ws: RELAY_URL }
};

const MODULE_URL = `${location.origin}${URL_BASE.frontend}module/`;

// the viewport's texture and mesh decoders, as the hosted editor config lists them
export const WASM_MODULES = [
    {
        moduleName: 'BASIS',
        glueUrl: `${MODULE_URL}basis.wasm.js`,
        wasmUrl: `${MODULE_URL}basis.wasm.wasm`,
        fallbackUrl: `${MODULE_URL}basis.js`,
        preload: false
    },
    {
        moduleName: 'DracoDecoderModule',
        glueUrl: `${MODULE_URL}draco.wasm.js`,
        wasmUrl: `${MODULE_URL}draco.wasm.wasm`,
        fallbackUrl: `${MODULE_URL}draco.js`,
        preload: false
    }
];

export const ENGINE_VERSIONS = {
    current: { version: ENGINE_VERSION, description: `${ENGINE_VERSION} (Current)` },
    force: { version: ENGINE_VERSION, description: `${ENGINE_VERSION} (Current)` }
};
