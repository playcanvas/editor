import type { BackendAdapter } from '@/common/backend';

import { nativeTransport } from '../editor-api/transport';

/**
 * Picks REST operations into a service, keeping their arguments, Ajax handles and errors.
 *
 * @param src - A REST module.
 * @param keys - The operations the service advertises.
 * @returns The service.
 */
const pick = <T extends object, K extends keyof T>(src: T, ...keys: K[]) =>
    Object.fromEntries(keys.map((key) => [key, src[key]])) as Pick<T, K>;

/**
 * The hosted services: native HTTP and sockets to the server-provided urls, and every existing
 * feature served by the monorepo's REST API.
 */
export const online: BackendAdapter = {
    name: 'online',
    transport: nativeTransport,
    services: (rest) => ({
        sceneManagement: pick(rest.scenes, 'sceneCreate', 'sceneDelete'),

        assetReimport: pick(rest.assets, 'assetReimport'),
        assetDuplication: pick(rest.assets, 'assetDuplicate'),
        assetPaste: pick(rest.assets, 'assetPaste'),

        projectManagement: {
            ...pick(rest.projects, 'projectCreate', 'projectDelete', 'projectUnlock', 'projectActivity'),
            ...pick(rest.users, 'userProjects'),
            ...pick(rest.apps, 'appStarterKits'),
            ...rest.watch,
            ...rest.star
        },
        projectTransfer: pick(rest.projects, 'projectTransfer', 'projectAcceptTransfer', 'projectDeclineTransfer'),
        teamManagement: {
            ...pick(
                rest.projects,
                'projectCollabList',
                'projectCollabCreate',
                'projectCollabUpdate',
                'projectCollabDelete'
            ),
            ...pick(rest.users, 'userCollabList'),
            ...rest.invitations
        },
        accountManagement: { ...pick(rest.users, 'userCreate', 'userDelete', 'userUsage'), ...rest.payment },

        projectExport: pick(rest.projects, 'projectExport'),
        projectImport: { ...pick(rest.projects, 'projectImport'), ...rest.upload },
        jobs: { ...rest.jobs },

        publishing: {
            ...pick(rest.apps, 'appCreate', 'appGet', 'appDelete'),
            ...pick(rest.projects, 'projectApps', 'projectBuilds', 'projectBuildDelete')
        },
        downloads: pick(rest.apps, 'appDownload'),

        storeCatalog: pick(rest.store, 'storeList', 'storeGet', 'storeAssets', 'storeAssetFile', 'storeLicenses'),
        storeImport: pick(rest.store, 'storeClone'),
        storePublishing: pick(rest.store, 'storeMove', 'storeUpload'),
        userAssets: pick(rest.assets, 'assetsList', 'assetClone'),

        branches: {
            ...pick(rest.branches, 'branchCreate', 'branchCheckout', 'branchOpen', 'branchClose', 'branchDelete'),
            ...pick(rest.projects, 'projectBranches'),
            ...pick(rest.home, 'homeBranch')
        },
        checkpoints: { ...rest.checkpoints, ...pick(rest.branches, 'branchCheckpoints') },
        diffs: { ...rest.diff },
        merges: { ...rest.merge, ...rest.conflicts },

        onboarding: pick(rest.home, 'homeSceneOpened', 'homeSceneEvent'),

        pages: {
            project: (projectId) => `/project/${projectId}`,
            user: (username) => `/user/${username}`
        }
    })
};
