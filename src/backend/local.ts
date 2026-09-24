import type { BackendAdapter } from '@/common/backend';
import { pick } from '@/common/backend';
import { ApiXhr, localFetch } from '@/local/rest-shim';
import { localSocket } from '@/local/socket';
import { restRequest } from '@/local/worker-client';

/**
 * The standalone backend: every request and socket is answered by the `local-backend` SharedWorker
 * shared by all local tabs. It serves the core REST calls, tips, and the reads that list builds,
 * branches, checkpoints, projects, the team and the store, so every picker opens; the actions
 * (publishing, version control writes, project management, store imports) are unsupported.
 */
export const local: BackendAdapter = {
    name: 'local',
    transport: {
        fetch: localFetch,
        xhr: () => new ApiXhr(),
        socket: localSocket
    },
    services: (rest) => ({
        projectList: {
            ...pick(rest.projects, 'projectActivity'),
            ...pick(rest.users, 'userProjects', 'userUsage'),
            ...pick(rest.apps, 'appList')
        },
        teamList: {
            ...pick(rest.projects, 'projectCollabList'),
            ...pick(rest.users, 'userCollabList'),
            ...pick(rest.invitations, 'invitationList')
        },
        builds: {
            ...pick(rest.apps, 'appGet'),
            ...pick(rest.projects, 'projectApps', 'projectBuilds')
        },
        storeCatalog: pick(rest.store, 'storeList', 'storeGet', 'storeAssets', 'storeAssetFile', 'storeLicenses'),
        userAssets: pick(rest.assets, 'assetsList'),
        branchList: {
            ...pick(rest.projects, 'projectBranches'),
            ...pick(rest.home, 'homeBranch')
        },
        checkpointHistory: {
            ...pick(rest.checkpoints, 'checkpointGet'),
            ...pick(rest.branches, 'branchCheckpoints')
        },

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
