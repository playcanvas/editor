import { local } from '@/backend/local';
import { selectBackend } from '@/common/backend';
import { installProjectSync } from '@/local/project';
import { installRestShim } from '@/local/rest-shim';

import { DEFAULT_CONFIG } from './config';

// must land before any editor module reads it
window.config = DEFAULT_CONFIG;

// the hosted shell injects the metrics client; nothing is reported locally
window.metrics = { increment: () => undefined };

// every realtime, messenger, relay and REST client goes through the local transport
selectBackend(local);
installRestShim();
installProjectSync('Editor');

// nothing persists, so leaving can drop the whole session. a listener, since `console.ts` owns
// `onbeforeunload`
window.addEventListener('beforeunload', (e) => e.preventDefault());
