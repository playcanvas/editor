import { installLocalSocket } from '@/demo/local-socket';
import { installRestShim } from '@/demo/rest-shim';

import { DEFAULT_CONFIG } from './config';

// must land before any editor module reads it
window.config = DEFAULT_CONFIG;

// the realtime socket and every /api call are answered by the demo backend SharedWorker, so
// `realtime.ts`, `ajax.ts` and the pickers run unchanged
installLocalSocket();
installRestShim();
