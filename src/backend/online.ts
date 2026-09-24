// relative, so the adapter also loads in node tests, which have no path aliases
import type { BackendAdapter } from '../common/backend';
import { pick } from '../common/backend';
import { nativeTransport } from '../editor-api/transport';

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

        projectList: {
            ...pick(rest.projects, 'projectActivity'),
            ...pick(rest.users, 'userProjects', 'userUsage'),
            ...pick(rest.apps, 'appStarterKits')
        },
        projectManagement: {
            ...pick(rest.projects, 'projectCreate', 'projectDelete', 'projectUnlock'),
            ...rest.watch,
            ...rest.star
        },
        projectTransfer: pick(rest.projects, 'projectTransfer', 'projectAcceptTransfer', 'projectDeclineTransfer'),
        teamList: {
            ...pick(rest.projects, 'projectCollabList'),
            ...pick(rest.users, 'userCollabList'),
            ...pick(rest.invitations, 'invitationList')
        },
        teamManagement: {
            ...pick(rest.projects, 'projectCollabCreate', 'projectCollabUpdate', 'projectCollabDelete'),
            ...pick(rest.invitations, 'invitationCreate', 'invitationDelete')
        },
        accountManagement: { ...pick(rest.users, 'userCreate', 'userDelete'), ...rest.payment },

        projectExport: pick(rest.projects, 'projectExport'),
        projectImport: { ...pick(rest.projects, 'projectImport'), ...rest.upload },
        jobs: { ...rest.jobs },

        builds: {
            ...pick(rest.apps, 'appGet'),
            ...pick(rest.projects, 'projectApps', 'projectBuilds')
        },
        publishing: {
            ...pick(rest.apps, 'appCreate', 'appDelete'),
            ...pick(rest.projects, 'projectBuildDelete')
        },
        downloads: pick(rest.apps, 'appDownload'),

        storeCatalog: pick(rest.store, 'storeList', 'storeGet', 'storeAssets', 'storeAssetFile', 'storeLicenses'),
        storeImport: { ...pick(rest.store, 'storeClone'), ...pick(rest.assets, 'assetClone') },
        storePublishing: pick(rest.store, 'storeMove', 'storeUpload'),
        userAssets: pick(rest.assets, 'assetsList'),

        branchList: {
            ...pick(rest.projects, 'projectBranches'),
            ...pick(rest.home, 'homeBranch')
        },
        branches: pick(rest.branches, 'branchCreate', 'branchCheckout', 'branchOpen', 'branchClose', 'branchDelete'),
        checkpointHistory: {
            ...pick(rest.checkpoints, 'checkpointGet'),
            ...pick(rest.branches, 'branchCheckpoints')
        },
        checkpoints: pick(rest.checkpoints, 'checkpointCreate', 'checkpointRestore', 'checkpointHardReset'),
        diffs: { ...rest.diff },
        merges: { ...rest.merge, ...rest.conflicts },

        onboarding: pick(rest.home, 'homeSceneOpened', 'homeSceneEvent'),

        pages: {
            project: (projectId) => `/project/${projectId}`,
            user: (username) => `/user/${username}`
        }
    })
};
