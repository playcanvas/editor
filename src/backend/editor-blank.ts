import {
    BLANK_KIT_ID,
    ENGINE_VERSIONS,
    SCHEMA,
    UNSUPPORTED_SERVICES,
    URL_BASE,
    USERNAME,
    USER_ID,
    WASM_MODULES
} from '@/backend/config-base';
import { installRestShim } from '@/backend/rest-shim';
import { installSocketShim } from '@/backend/socket';
import type { EditorBlankConfig } from '@/editor-api';

import { version } from '../../package.json';

// the editor with no project loaded, which opens the projects dialog, as hosted's `/editor` does.
// must land before any editor module reads it
window.config = {
    version,
    self: {
        id: USER_ID,
        username: USERNAME,
        flags: {},
        plan: { id: 0, type: 'personal' },
        branch: { id: null },
        diskAllowance: Number.MAX_SAFE_INTEGER
    },
    accessToken: '',
    project: { id: null },
    url: {
        ...URL_BASE,
        store: '',
        howdoi: '',
        static: '',
        images: ''
    },
    schema: SCHEMA as EditorBlankConfig['schema'],
    engineVersions: ENGINE_VERSIONS,
    sentry: { enabled: false },
    metrics: { env: 'local', send: false },
    oneTrustDomainKey: '',
    unsupported: UNSUPPORTED_SERVICES,
    wasmModules: WASM_MODULES,
    // New Project offers Empty Project and the blank template, as on hosted; there are no other kits
    starterKits: { blank: BLANK_KIT_ID, modelViewer: 0, vr: 0 }
} satisfies EditorBlankConfig;

// the hosted shell injects the metrics client; nothing is reported locally
window.metrics = { increment: () => undefined };

installRestShim();
installSocketShim();
