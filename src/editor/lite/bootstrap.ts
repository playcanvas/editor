import { installLocalSocket } from '@/lite/local-socket';
import { installProjectSync } from '@/lite/project';
import { installRestShim } from '@/lite/rest-shim';
import { restRequest } from '@/lite/worker-client';

import { DEFAULT_CONFIG } from './config';

// must land before any editor module reads it
window.config = DEFAULT_CONFIG;

// the realtime socket and every /api call are answered by the lite backend SharedWorker, so
// `realtime.ts`, `ajax.ts` and the pickers run unchanged
installLocalSocket();
installRestShim();
installProjectSync('Editor');

document.addEventListener('DOMContentLoaded', () => {
    editor.method('editor:tips:load', async () => {
        const { status, body } = await restRequest('GET', `/api/users/${DEFAULT_CONFIG.self.id}`);
        if (status === 200) {
            DEFAULT_CONFIG.self.flags.tips = (body as { flags: { tips: Record<string, boolean> } }).flags.tips;
        }
    });
});

// nothing persists, so leaving can drop the whole session. a listener, since `console.ts` owns
// `onbeforeunload`
window.addEventListener('beforeunload', (e) => e.preventDefault());
