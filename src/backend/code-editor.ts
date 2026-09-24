import {
    BRANCH_ID,
    PROJECT,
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
import type { CodeEditorConfig } from '@/editor-api';

// /editor/code/<projectId>
const projectId = parseInt(location.pathname.split('/').filter(Boolean)[2], 10) || PROJECT_ID;

// ProjectSettings has no `id`, but the code editor reads the same settings observer as the editor
const settings = { ...PROJECT_SETTINGS, id: PROJECT_SETTINGS_ID } as unknown as CodeEditorConfig['project']['settings'];

// same shape the backend builds from `?tabs=1,2`: asset ids, non-numbers dropped
const tabs = (new URLSearchParams(location.search).get('tabs') ?? '')
    .split(',')
    .map((part) => parseInt(part.trim(), 10))
    .filter((id) => !isNaN(id));

const title = `${PROJECT_NAME} | Code Editor`;

window.config = {
    self: {
        id: USER_ID,
        username: USERNAME,
        flags: {},
        branch: { id: BRANCH_ID, name: 'main' }
    },
    project: {
        id: projectId,
        name: PROJECT_NAME,
        // self must be an admin or every write path is gated off
        permissions: { admin: [USER_ID], read: [], write: [] },
        private: PROJECT.private,
        primaryApp: 0,
        playUrl: '',
        settings
    },
    tabs,
    file: {},
    title,
    url: {
        ...URL_BASE,
        launch: `${location.origin}/launch/`,
        autocomplete: ''
    },
    sentry: { enabled: false },
    metrics: { env: 'local', send: false },
    oneTrustDomainKey: '',
    unsupported: UNSUPPORTED_SERVICES,
    schema: SCHEMA as CodeEditorConfig['schema']
} satisfies CodeEditorConfig;

// the shell has no server to render the title, so do what the hosted inline script does
document.title = title;

installRestShim();
installSocketShim();
installProjectSync('Code Editor');

// nothing persists, so leaving can drop the whole session. a listener, since the page owns `onbeforeunload`
window.addEventListener('beforeunload', (e) => e.preventDefault());
