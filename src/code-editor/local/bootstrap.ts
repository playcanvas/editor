import { local } from '@/backend/local';
import { selectBackend } from '@/common/backend';
import type { CodeEditorConfig } from '@/editor-api';
import {
    BRANCH_ID,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCHEMA,
    URL_BASE,
    USERNAME,
    USER_ID
} from '@/local/config-base';
import { installProjectSync } from '@/local/project';
import { installRestShim } from '@/local/rest-shim';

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
        private: true,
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
    schema: SCHEMA as CodeEditorConfig['schema']
} satisfies CodeEditorConfig;

// the shell has no server to render the title, so do what the hosted inline script does
document.title = title;

selectBackend(local);
installRestShim();
installProjectSync('Code Editor');
