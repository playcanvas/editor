import type { BackendAdapter } from '@/common/backend';
import { ApiXhr, localFetch } from '@/local/rest-shim';
import { localSocket } from '@/local/socket';
import { restRequest } from '@/local/worker-client';

/**
 * The standalone backend: every request and socket is answered by the `local-backend` SharedWorker
 * shared by all local tabs. It serves the core REST calls and only the tips feature, so publishing,
 * version control, the store and project management are unsupported.
 */
export const local: BackendAdapter = {
    name: 'local',
    transport: {
        fetch: localFetch,
        xhr: () => new ApiXhr(),
        socket: localSocket
    },
    services: () => ({
        // the shell's config is static, while the session's tips live in the worker
        tips: {
            refresh: async () => {
                const { self } = window.config as unknown as {
                    self: { id: number; flags: { tips: Record<string, boolean> } };
                };
                const { status, body } = await restRequest('GET', `/api/users/${self.id}`);
                if (status === 200) {
                    self.flags.tips = (body as { flags: { tips: Record<string, boolean> } }).flags.tips;
                }
            }
        }
    })
};
