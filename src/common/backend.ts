import type { RelayServer } from '@/editor/relay/relay-server';
import type { Realtime } from '@/editor-api/realtime';
import type { Rest } from '@/editor-api/rest';
import type { Transport } from '@/editor-api/transport';

// relative, so the contract also loads in node tests, which have no path aliases
import { globals } from '../editor-api/globals';
import { nativeTransport } from '../editor-api/transport';

import type { Messenger } from './messenger';

type Picked<G extends keyof Rest, K extends keyof Rest[G]> = Pick<Rest[G], K>;

/**
 * Optional backend features, each the REST operations one existing workflow needs. A supplied
 * service implements every listed operation with the REST client's arguments, Ajax handles and
 * errors. An absent service means the backend does not support the workflow; a permission
 * denial is an error from a supported operation, and a disconnection is temporary state of the
 * realtime, messenger or relay client, never a missing service.
 *
 * A workflow's reads (`builds`, `branchList`, ...) are separate from its writes, so a backend can
 * list what it has while the actions stay unsupported: the pickers open and only their actions are
 * disabled.
 *
 * Calls every page needs to boot (project, scene, asset and user reads, asset writes, tips) stay
 * on the REST client, since every backend answers them.
 */
export type BackendServices = {
    sceneManagement?: Picked<'scenes', 'sceneCreate' | 'sceneDelete'>;

    assetReimport?: Picked<'assets', 'assetReimport'>;
    assetDuplication?: Picked<'assets', 'assetDuplicate'>;
    assetPaste?: Picked<'assets', 'assetPaste'>;

    projectList?: Picked<'projects', 'projectActivity'> &
        Picked<'users', 'userProjects' | 'userUsage'> &
        Picked<'apps', 'appStarterKits'>;
    projectManagement?: Picked<'projects', 'projectCreate' | 'projectDelete' | 'projectUnlock'> &
        Rest['watch'] &
        Rest['star'];
    projectTransfer?: Picked<'projects', 'projectTransfer' | 'projectAcceptTransfer' | 'projectDeclineTransfer'>;
    teamList?: Picked<'projects', 'projectCollabList'> &
        Picked<'users', 'userCollabList'> &
        Picked<'invitations', 'invitationList'>;
    teamManagement?: Picked<'projects', 'projectCollabCreate' | 'projectCollabUpdate' | 'projectCollabDelete'> &
        Picked<'invitations', 'invitationCreate' | 'invitationDelete'>;
    accountManagement?: Picked<'users', 'userCreate' | 'userDelete'> & Rest['payment'];

    /** Completion is announced by the messenger's `job.update`, then read with `jobs`. */
    projectExport?: Picked<'projects', 'projectExport'>;
    projectImport?: Picked<'projects', 'projectImport'> & Rest['upload'];
    jobs?: Rest['jobs'];

    builds?: Picked<'apps', 'appGet'> & Picked<'projects', 'projectApps' | 'projectBuilds'>;
    publishing?: Picked<'apps', 'appCreate' | 'appDelete'> & Picked<'projects', 'projectBuildDelete'>;
    downloads?: Picked<'apps', 'appDownload'>;

    storeCatalog?: Picked<'store', 'storeList' | 'storeGet' | 'storeAssets' | 'storeAssetFile' | 'storeLicenses'>;
    storeImport?: Picked<'store', 'storeClone'> & Picked<'assets', 'assetClone'>;
    storePublishing?: Picked<'store', 'storeMove' | 'storeUpload'>;
    userAssets?: Picked<'assets', 'assetsList'>;

    branchList?: Picked<'projects', 'projectBranches'> & Picked<'home', 'homeBranch'>;
    branches?: Picked<'branches', 'branchCreate' | 'branchCheckout' | 'branchOpen' | 'branchClose' | 'branchDelete'>;
    checkpointHistory?: Picked<'checkpoints', 'checkpointGet'> & Picked<'branches', 'branchCheckpoints'>;
    checkpoints?: Picked<'checkpoints', 'checkpointCreate' | 'checkpointRestore' | 'checkpointHardReset'>;
    diffs?: Rest['diff'];
    merges?: Rest['merge'] & Rest['conflicts'];

    /** Records onboarding progress; losing an update only replays a tip. */
    onboarding?: Picked<'home', 'homeSceneOpened' | 'homeSceneEvent'>;

    /** Refreshes `config.self.flags.tips`, for a backend whose page config can be stale. */
    tips?: { refresh: () => Promise<void> };

    /** Urls of the site's pages outside the editor. */
    pages?: { project: (projectId: number) => string; user: (username: string) => string };
};

/**
 * A backend, chosen by the page entry before any shared module evaluates.
 */
export type BackendAdapter = {
    /** For diagnostics only; features are detected from the services. */
    name: 'local' | 'online';

    /** Every backend request and socket goes through this. */
    transport: Transport;

    /**
     * Builds the feature services on the configured REST client.
     *
     * @param rest - The REST client, created once `config` has been read.
     */
    services: (rest: Rest) => BackendServices;
};

/**
 * The page's backend. The realtime, messenger and relay clients are created on first use, at the
 * existing initialization stage that needs them, and never more than once per page.
 */
export type Backend = BackendServices & {
    name: BackendAdapter['name'];
    transport: Transport;

    /** Lifecycle events belong to the client; connection operations live on its `connection`. */
    readonly realtime: Realtime;
    readonly messenger: Messenger;
    readonly relay: RelayServer;
};

/**
 * Creates the existing realtime, messenger and relay clients. Supplied by `Editor._registerApi`, so
 * this module holds no client code of its own.
 */
export type BackendClients = {
    realtime: () => Realtime;
    messenger: (transport: Transport) => Messenger;
    relay: (transport: Transport) => RelayServer;
};

/**
 * Picks REST operations into a service, keeping their arguments, Ajax handles and errors.
 *
 * @param src - A REST module.
 * @param keys - The operations the service advertises.
 * @returns The service.
 */
export const pick = <T extends object, K extends keyof T>(src: T, ...keys: K[]) =>
    Object.fromEntries(keys.map((key) => [key, src[key]])) as Pick<T, K>;

/** The error an unsupported operation reports through its caller's usual error path. */
export const UNSUPPORTED = 'Not available with this backend';

let adapter: BackendAdapter | null = null;
let instance: Backend | null = null;

/**
 * Selects the page's backend and routes editor-api traffic through its transport. Must run once,
 * before modules that read the backend evaluate.
 *
 * @param next - The adapter.
 */
export const selectBackend = (next: BackendAdapter) => {
    if (adapter) {
        throw new Error(`backend already selected: ${adapter.name}`);
    }
    adapter = next;
    globals.transport = next.transport;
};

/**
 * Builds the selected backend's services on the configured REST client. Runs once, in
 * `Editor._registerApi`, after `config` has been read.
 *
 * @param rest - The REST client.
 * @param clients - Creates the core clients on first use.
 * @returns The backend.
 */
export const initBackend = (rest: Rest, clients: BackendClients) => {
    if (!adapter) {
        throw new Error('no backend selected: the page entry must call selectBackend()');
    }
    if (instance) {
        throw new Error('backend already initialized');
    }

    const { name, transport } = adapter;
    let realtime: Realtime;
    let messenger: Messenger;
    let relay: RelayServer;

    instance = {
        ...adapter.services(rest),
        name,
        transport,
        get realtime() {
            return (realtime ??= clients.realtime());
        },
        get messenger() {
            return (messenger ??= clients.messenger(transport));
        },
        get relay() {
            return (relay ??= clients.relay(transport));
        }
    };
    return instance;
};

/**
 * The page's backend.
 *
 * @returns The backend.
 */
export const backend = () => {
    if (!instance) {
        throw new Error('backend used before Editor._registerApi initialized it');
    }
    return instance;
};

/**
 * Forgets the selection. Tests only.
 */
export const resetBackend = () => {
    adapter = null;
    instance = null;
    globals.transport = nativeTransport;
};
