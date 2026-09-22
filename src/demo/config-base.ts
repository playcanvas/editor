import { Schema } from '@/editor-api/schema';
import SCHEMA from '@/json/editor-schema.json';

// the single in-memory project/scene/user; these ids also spell the sharedb doc ids in ./seed
export const PROJECT_ID = 1;
export const USER_ID = 1;
export const USERNAME = 'local';
export const BRANCH_ID = 'demo';
export const SCENE_ID = '1';
export const SCENE_UNIQUE_ID = '1';
export const SCENE_NAME = 'Untitled';
export const PROJECT_NAME = 'Demo';
export const PROJECT_SETTINGS_ID = `project_${PROJECT_ID}`;
export const USER_SETTINGS_ID = `user_${USER_ID}`;
export const PROJECT_USER_SETTINGS_ID = `project_${PROJECT_ID}_${USER_ID}`;
export const PROJECT_PRIVATE_SETTINGS_ID = `project-private_${PROJECT_ID}`;
export const USER_DATA_ID = `${SCENE_UNIQUE_ID}_${USER_ID}`;

// mirrors the scene document version the backend stamps on new scenes
export const SCENE_VERSION = 31;

// mirrors the pinned playcanvas devDependency; also the engine the launch shell loads
export const ENGINE_VERSION = '2.22.3';

// the urls handed to `new WebSocket()`; installLocalSocket() answers both with a SharedWorker port
export const REALTIME_URL = 'local:realtime';
export const MESSENGER_URL = 'local:messenger';

/** The vendored schema catalog, generated from the monorepo by `scripts/gen-editor-schema.mjs`. */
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

// the url block every demo page shares. frontend is root-absolute, not './': `scenes-load.ts`
// pushStates to /editor/scene/<id>, which would otherwise repoint every worker and wasm url
export const URL_BASE = {
    api: '/api',
    home: location.origin,
    frontend: '/',
    // same public cdn url the backend injects; only the launch page, script parsing and
    // intellisense read it, the editor viewport runs the bundled engine
    engine: `https://code.playcanvas.com/playcanvas-${ENGINE_VERSION}.min.js`,
    realtime: { http: REALTIME_URL },
    messenger: { http: '', ws: MESSENGER_URL }
};

export const ENGINE_VERSIONS = {
    current: { version: ENGINE_VERSION, description: 'Current' },
    force: { version: ENGINE_VERSION, description: 'Current' }
};
