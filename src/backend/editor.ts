import { USER_ID } from '@/backend/config-base';
import { installProjectSync } from '@/backend/project';
import { installRestShim } from '@/backend/rest-shim';
import { installSocketShim } from '@/backend/socket';
import { restRequest } from '@/backend/worker-client';

import { DEFAULT_CONFIG } from './editor-config';

// must land before any editor module reads it
window.config = DEFAULT_CONFIG;

// the hosted shell injects the metrics client; nothing is reported locally
window.metrics = { increment: () => undefined };

// every realtime, messenger, relay and REST client reaches the local backend through these
installRestShim();
installSocketShim();
installProjectSync('Editor');

// the shell's config is static, while the session's tips live in the worker. the intro reads them
// seconds after the scene loads, well after this answers
restRequest('GET', `/api/users/${USER_ID}`).then(({ status, body }) => {
    if (status === 200) {
        DEFAULT_CONFIG.self.flags.tips = (body as { flags: { tips: Record<string, boolean> } }).flags.tips;
    }
});

// nothing persists, so leaving can drop the whole session. a listener, since `console.ts` owns
// `onbeforeunload`
window.addEventListener('beforeunload', (e) => e.preventDefault());
