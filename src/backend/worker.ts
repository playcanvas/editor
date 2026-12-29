import filenamify from 'filenamify/browser';
import { type as text } from 'ot-text';
import ShareDB from 'sharedb';
import StreamSocket from 'sharedb/lib/stream-socket';

import { API_PATH, BASE_HREF } from '@/common/base-href';

import { migrateProjectSettings } from '../common/migrate';

import { PROJECT_IMAGE_SIZES, imagePath, readArchive, writeArchive } from './archive';
import type { CompressData, Form, ParseResult, Part, TemplateInstanceData } from './assets';
import {
    assetCreate,
    assetDelete,
    assetDownload,
    assetDuplicate,
    assetFile,
    assetFileByPath,
    assetFiles,
    assetGet,
    assetImport,
    assetList,
    assetMeta,
    assetMove,
    assetPaste,
    assetReimport,
    assetRestore,
    assetScriptAttrs,
    assetState,
    assetThumbnail,
    assetThumbnails,
    assetUpdate,
    cubemapClear,
    deleteVariant,
    documentLoad,
    documentSave,
    entityScriptDefaults,
    initAssets,
    partOf,
    storeClone,
    storeList,
    syncTimelineAsset,
    templateInstance,
    textureCompress
} from './assets';
import {
    BLANK_KIT_ID,
    BRANCH_ID,
    FULL_NAME,
    PROJECT,
    PROJECT_ID,
    PROJECT_NAME,
    PROJECT_SETTINGS,
    PROJECT_SETTINGS_ID,
    SCENE_ID,
    TIPS,
    USERNAME,
    USER_ID,
    schema
} from './config-base';
import { createBuilds } from './download/builds';
import { loadStatics } from './download/statics';
import { ExportError, exportable } from './download/types';
import type { AssetDoc, Files } from './download/types';
import { job, useJobPort } from './jobs';
import { CowMemoryDB } from './memory-db';
import type { Loaded, SeedOptions } from './persist';
import {
    hold,
    onStorage,
    openSandbox,
    replaceSandbox,
    room,
    schedule,
    startSaving,
    stopSaving,
    storage
} from './persist';
import { Relay } from './relay';
import { starterEntities, starterSettings } from './scene-data';
import {
    initScenes,
    sceneCreate,
    sceneDelete,
    sceneExists,
    sceneGet,
    sceneImport,
    sceneList,
    sceneRestore,
    sceneState,
    sceneWritten,
    userDataLoad
} from './scenes';
import { createSeed, createSeedAssets, createSeedScenes } from './seed';
import { initStore } from './store';
import type { TemplateApplyData } from './template-jobs';
import { templateApply } from './template-jobs';

type Reply = { status: number; body: unknown; type?: string; disposition?: string; etag?: string };

type RestRequest = { type: 'rest'; id: number; method: string; url: string; body?: unknown };

// selects the port's protocol, or ends its connection when the page closes the socket
type SocketTag = { type: 'messenger' } | { type: 'relay' } | { type: 'close' } | { type: 'jobs'; index: number };

const MAX_RELAY_MESSAGE = 10000;
const ENCODER = new TextEncoder();

// as the pages word what a backend lacks
const UNAVAILABLE = 'Not available with this backend';

const NOT_FOUND: Reply = { status: 404, body: { error: UNAVAILABLE } };

// the error `assets-upload.ts` recognizes, for an upload the browser has no room to keep
const FULL: Reply = { status: 400, body: { error: 'Disk allowance exceeded' } };

// the project settings document's bookkeeping fields, which are not project settings
const SETTINGS_DOC_FIELDS = ['name', 'project', 'item_id', 'branch_id', 'checkpoint_id'];

// the messenger message each hosted job finishes with, which its caller waits on
const JOB_REPLIES: Record<string, string> = {
    'entities-copy': 'entity.copy',
    'entities-duplicate': 'entity.copy',
    'entities-delete': 'entity.delete'
};

const ok = (body: unknown): Reply => ({ status: 200, body });

// what this browser stores for the editor's origin, and how much it allows, when it can tell
const estimate = async () => navigator.storage?.estimate?.().catch(() => undefined);

// the empty page each list read answers, in the pagination shapes its pickers read
const NONE = ok({ result: [], pagination: { skip: 0, limit: 0, total: 0, hasMore: false } });

const form = (body: unknown) => ((body as { form?: Form })?.form ?? {}) as Form;

// an upload's handler, or the disk allowance error when its file wouldn't fit in storage
const fits = async (body: unknown, fn: () => Promise<Reply>) => {
    const file = form(body).file;
    return typeof file === 'object' && !(await room(file.bytes.byteLength)) ? FULL : fn();
};

const ids = (body: unknown) => {
    const data = (typeof body === 'string' ? JSON.parse(body) : body) as { assets?: unknown[] };
    return (data?.assets ?? []).map(Number);
};

const CREATED = new Date().toISOString();

// field names are snake_case here, matching the REST project payload `picker-project.ts` reads
// (not the camelCase `config.project` the shell injects)
const project = {
    id: PROJECT_ID,
    name: PROJECT_NAME,
    description: PROJECT.description,
    owner_id: USER_ID,
    access_level: 'admin',
    private: PROJECT.private,
    primary_app_url: '',
    fork_count: 0,
    views: 0,
    size: { total: 0 },
    created: CREATED,
    modified: CREATED,
    // null until an image is uploaded; `picker-project.ts` treats any object as having one
    thumbnails: null as Record<string, string> | null,
    masterBranch: BRANCH_ID,
    settings: { ...PROJECT_SETTINGS, id: PROJECT_SETTINGS_ID }
};

const user = {
    id: USER_ID,
    username: USERNAME,
    fullName: FULL_NAME,
    // hosted's user read carries the name as `full_name`, which is what the pages show
    full_name: FULL_NAME,
    flags: { tips: { ...TIPS } },
    email: '',
    plan: { id: 0, type: 'personal' },
    // the plan as the pages read it from a user
    plan_type: 'personal',
    // the projects page reads the allowance in MB from `limits`, and lists the user's organizations.
    // the user read replaces the allowance with this browser's quota when it can tell it
    limits: { seats: 1, diskAllowance: 1024 },
    organizations: [] as unknown[],
    size: 0,
    diskAllowance: Number.MAX_SAFE_INTEGER
};

const branch = {
    id: BRANCH_ID,
    projectId: PROJECT_ID,
    userId: USER_ID,
    name: 'main',
    createdAt: CREATED,
    closed: false,
    permanent: true,
    latestCheckpointId: ''
};

// the REST surface the pages need to boot, to open their pickers and to manage assets; anything
// else 404s, which every caller already handles. add a row to extend. GET rows match the path on
// its own, every other method matches `<METHOD> <path>`
type Handler = (req: RestRequest, m: RegExpMatchArray) => Reply | Promise<Reply>;

const ROUTES: [RegExp, Handler][] = [
    [
        /^POST \/editor\/scene\/(\d+)\/tips\/([^/?]+)(\?|$)/,
        (_req, m) => {
            if (!sceneExists(Number(m[1]))) {
                return NOT_FOUND;
            }
            const tip = m[2];
            if (tip === 'reset') {
                user.flags.tips = Object.fromEntries(Object.keys(TIPS).map((key) => [key, false])) as typeof TIPS;
            } else if (Object.hasOwn(TIPS, tip)) {
                user.flags.tips[tip] = true;
            } else {
                return { status: 400, body: { error: 'Invalid tip' } };
            }
            return ok(null);
        }
    ],
    [/^\/api\/projects\/\d+\/assets/, () => assetList()],
    [/^\/api\/projects\/\d+\/scenes/, () => sceneList()],
    [/^\/api\/projects\/\d+\/branches/, () => ok({ result: [branch], pagination: { hasMore: false } })],
    [/^\/editor\/project\/\d+\/branch(\?|$)/, () => ok(branch)],
    [/^\/api\/projects\/\d+\/builds(\?|$)/, (req) => builds.list(req.url)],
    [/^\/api\/projects\/\d+\/builds\/(\d+)\/download\//, (req, m) => builds.artifact(Number(m[1]))],
    [/^DELETE \/api\/projects\/\d+\/builds\/(\d+)(\?|$)/, (req, m) => builds.remove(Number(m[1]))],
    [/^POST \/api\/apps\/download(\?|$)/, (req) => builds.download(req.body)],
    // nothing is ever published, checkpointed or shared locally, so these lists are empty
    [/^\/api\/projects\/\d+\/(apps|activity)(\?|$)/, () => NONE],
    // the one user owns the project, listed as hosted lists its owner
    [
        /^\/api\/projects\/\d+\/collaborators(\?|$)/,
        () =>
            ok({
                result: [
                    {
                        id: USER_ID,
                        username: USERNAME,
                        full_name: FULL_NAME,
                        plan_id: user.plan.id,
                        skills: [],
                        created_at: CREATED,
                        last_seen: CREATED,
                        access_level: 'admin',
                        super_user: false
                    }
                ]
            })
    ],
    [/^\/api\/branches\/[^/]+\/checkpoints(\?|$)/, () => NONE],
    // the blank template is the one starter kit, as New project lists it on hosted
    [
        /^\/api\/apps\?(.*&)?starter_kits=true(&|$)/,
        () =>
            ok({
                result: [
                    {
                        project_id: BLANK_KIT_ID,
                        name: 'Blank Project',
                        description: 'A scene with a skybox, a cube and a plane to start from.',
                        tags: ['games']
                    }
                ]
            })
    ],
    [/^\/api\/(apps|invitations)(\?|$)/, () => NONE],
    // the store holds only the vendored wasm modules the editor imports by name
    [/^\/api\/store(\?|$)/, (req) => storeList(req.url)],
    [/^POST \/api\/store\/(\d+)\/clone(\?|$)/, (req, m) => storeClone(Number(m[1]), req.body)],
    [/^\/api\/assets(\?|$)/, () => NONE],
    [new RegExp(`^/api/users/${USER_ID}/projects(\\?|$)`), () => ok({ result: [project] })],
    [/^\/api\/users\/\d+\/collaborators(\?|$)/, () => NONE],
    // the local user's disk is this browser's storage for the editor's origin
    [/^\/api\/users\/\d+\/usage(\?|$)/, async () => ok({ total: (await estimate())?.usage ?? 0 })],
    [/^POST \/api\/projects(\?|$)/, (req) => projectCreate(req.body)],
    [/^POST \/api\/projects\/\d+\/export(\?|$)/, () => projectExport()],
    [/^\/api\/projects\/\d+\/export\/(\d+)\//, (req, m) => exportDownload(Number(m[1]))],
    [/^\/api\/jobs\/(\d+)(\?|$)/, (req, m) => jobGet(Number(m[1]))],
    [/^POST \/api\/upload\/start-upload(\?|$)/, () => ((parts.length = 0), ok({ uploadId: 'local', key: 'local' }))],
    [
        /^POST \/api\/upload\/signed-urls(\?|$)/,
        (req) => {
            const count = (JSON.parse(req.body as string) as { parts: number }).parts;
            return ok({ signedUrls: Array.from({ length: count }, (_, i) => `${API_PATH}upload/part/${i}`) });
        }
    ],
    [
        /^PUT \/api\/upload\/part\/(\d+)(\?|$)/,
        (req, m) => {
            parts[Number(m[1])] = (form(req.body).file as Part).bytes;
            return { status: 200, body: null, etag: m[1] };
        }
    ],
    [/^POST \/api\/upload\/complete-upload(\?|$)/, () => ok(null)],
    [/^POST \/api\/projects\/import(\?|$)/, () => projectImport()],
    [/^POST \/api\/projects\/\d+\/open(\?|$)/, () => projectOpen()],
    // the blank kit is only a template here, with no project page or app to preview
    [new RegExp(`^/api/projects/${BLANK_KIT_ID}(\\?|$)`), () => NOT_FOUND],
    [/^\/api\/projects\/\d+(\?|$)/, () => projectGet()],
    [/^PUT \/api\/projects\/\d+(\?|$)/, (req) => projectUpdate(req.body)],
    [/^POST \/api\/projects\/\d+\/image(\?|$)/, (req) => projectImage(req.body)],
    [/^\/api\/scenes\/(\d+)/, (req, m) => sceneGet(Number(m[1]))],
    [/^POST \/api\/scenes(\?|$)/, (req) => sceneCreate(req.body)],
    [/^DELETE \/api\/scenes\/(\d+)/, (req, m) => sceneDelete(Number(m[1]))],
    [
        new RegExp(`^/api/users/${USER_ID}/thumbnail(\\?|$)`),
        async () => {
            // a generic user, where hosted falls back to a gravatar
            const res = await fetch(`${BASE_HREF}static/img/user-avatar.svg`);
            return { status: res.status, body: await res.arrayBuffer(), type: 'image/svg+xml' };
        }
    ],
    [
        /^\/api\/users\/\d+/,
        async () => {
            const quota = (await estimate())?.quota;
            return ok(quota ? { ...user, limits: { ...user.limits, diskAllowance: Math.floor(quota / 1e6) } } : user);
        }
    ],
    // the asset inspector reads this on every link() to label a store asset's license. no local asset
    // comes from the store, so the empty list hosted returns for no licenses is the whole answer
    [/^\/api\/store\/licenses/, () => ok({ result: [] })],
    // the launch page's asset urls carry the id in the query, the editor's in the path
    [
        /^\/api\/assets\/files\/(?:[^?]*\/)?([^/?]*)\?(?:.*&)?id=(\d+)/,
        (req, m) => assetFile(Number(m[2]), decodeURIComponent(m[1]))
    ],
    // a module import has only the virtual path, which hosted `url-map.sw.ts` maps back to the id
    [/^\/api\/assets\/files\/([^?]+)/, (req, m) => assetFileByPath(m[1])],
    [/^\/api\/assets\/(\d+)\/file\/([^?]*)/, (req, m) => assetFile(Number(m[1]), decodeURIComponent(m[2]))],
    [/^\/api\/assets\/(\d+)\/download(\?|$)/, (req, m) => assetDownload(Number(m[1]))],
    [
        /^\/api\/assets\/(\d+)\/thumbnail\/(small|medium|large|xlarge)(\?|$)/,
        (req, m) => assetThumbnail(Number(m[1]), m[2])
    ],
    [/^\/api\/assets\/(\d+)(\?|$)/, (req, m) => assetGet(Number(m[1]))],
    [/^POST \/api\/assets(\?|$)/, (req) => fits(req.body, () => assetCreate(form(req.body)))],
    [/^POST \/api\/assets\/(\d+)\/duplicate(\?|$)/, (req, m) => assetDuplicate(Number(m[1]), req.body)],
    [/^POST \/api\/assets\/(\d+)\/reimport(\?|$)/, (req, m) => assetReimport(Number(m[1]), req.body)],
    [/^POST \/api\/assets\/paste(\?|$)/, (req) => assetPaste(req.body)],
    [/^PUT \/api\/assets\/(\d+)/, (req, m) => fits(req.body, () => assetUpdate(Number(m[1]), form(req.body)))],
    [/^DELETE \/api\/assets\/(\d+)/, (req, m) => assetDelete([Number(m[1])])],
    [/^DELETE \/api\/assets(\?|$)/, (req) => assetDelete(ids(req.body))]
];

/**
 * Answers `GET /api/projects/:id` with the live project settings, which the settings panel edits
 * through realtime, so the launch page starts from the session's settings rather than the seed.
 *
 * @returns The project.
 */
const projectGet = () =>
    new Promise<Reply>((resolve) => {
        settings.fetch((err) => {
            if (err || !settings.data) {
                resolve(ok(project));
                return;
            }

            const data = { ...settings.data, id: PROJECT_SETTINGS_ID };
            for (const field of SETTINGS_DOC_FIELDS) {
                delete data[field];
            }
            resolve(ok({ ...project, settings: data }));
        });
    });

/**
 * Applies a `PUT /api/projects/:id` the settings panel sends, and announces the fields the pages
 * listen for over the messenger, as the hosted backend does.
 *
 * @param body - The JSON body.
 * @returns The updated project.
 */
const projectUpdate = (body: unknown) => {
    const data = JSON.parse(body as string) as {
        name?: string;
        description?: string;
        private?: boolean;
        image_url?: string;
    };

    if (data.name !== undefined) {
        project.name = data.name;
        broadcast('project.name', { project: { id: PROJECT_ID, name: project.name } });
    }
    if (data.description !== undefined) {
        project.description = data.description;
    }
    if (data.private !== undefined && data.private !== project.private) {
        project.private = data.private;
        broadcast('project.private', { project: { id: PROJECT_ID, private: project.private } });
    }
    if (data.image_url !== undefined) {
        // 'blank' clears it; every size is the one uploaded image
        const url = data.image_url;
        project.thumbnails = url === 'blank' ? null : { s: url, m: url, l: url, xl: url };
        broadcast('project.image', { project: { id: PROJECT_ID, thumbnails: project.thumbnails ?? {} } });
    }

    return ok(project);
};

// set once opening a staged project has deleted this Sandbox, so the worker ends after replying
let replacing = false;

// a project New Project or import built, kept aside until it is opened. there is one Sandbox, so
// opening it deletes the current one, and continuing without opening it drops it
let staged: SeedOptions | null = null;

/**
 * Answers `POST /api/projects`, the New Project dialog's create, by staging the project, then
 * announces it as hosted does once it is built. A fork stages a copy of the Sandbox instead.
 *
 * @param body - The JSON body.
 * @returns The new project, or a fork's job.
 */
const projectCreate = (body: unknown) => {
    const {
        name,
        description,
        fork_from,
        private: priv
    } = JSON.parse(body as string) as SeedOptions & { fork_from?: number };
    if (fork_from) {
        return projectFork(Number(fork_from), name, description, priv);
    }
    // a project with nothing in it, which hosted starts from one starter scene
    staged = { name: name?.trim() || undefined, description, private: priv, empty: true };

    // announced as hosted does once it is built, after the reply; the dialog listens from before it creates
    setTimeout(() => broadcast('project.create', { status: 'success', project_id: PROJECT_ID }));
    return { status: 201, body: { ...project, id: PROJECT_ID } };
};

/**
 * Answers `POST /api/projects/:id/open` by replacing the Sandbox with the staged project. The
 * next worker seeds it.
 *
 * @returns Nothing, once the Sandbox is replaced.
 */
const projectOpen = async () => {
    if (!staged) {
        return NOT_FOUND;
    }
    await replaceSandbox(staged);
    staged = null;
    replacing = true;
    return ok(null);
};

// the latest export, which its job and download url read
let exported: { id: number; filename: string; bytes: ArrayBuffer } | null = null;
let jobs = 0;

// an import's upload parts, by part number
const parts: ArrayBuffer[] = [];

// the project image is kept as data urls, which the pages show as they are
const dataUrl = (type: string, bytes: Uint8Array) => {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:${type};base64,${btoa(bin)}`;
};

const dataBytes = (url: string) => Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));

// the Sandbox, zipped as a project export archive
const pack = async () => {
    const { id: _, ...settings } = ((await projectGet()).body as typeof project).settings;
    const docs = (collection: string) =>
        Object.fromEntries(
            Object.entries(db.docs[collection] ?? {}).map(([id, { data }]) => [id, { ...(data as object), id }])
        );
    return writeArchive(
        { id: PROJECT_ID, name: project.name, description: project.description, private: project.private, settings },
        docs('scenes'),
        docs('assets'),
        assetFiles(),
        Object.fromEntries(
            Object.entries(project.thumbnails ?? {})
                .filter(([, url]) => url.startsWith('data:'))
                .map(([size, url]) => [size, dataBytes(url)])
        )
    );
};

/**
 * Answers `POST /api/projects/:id/export` by zipping the Sandbox, then announces the finished job
 * as the hosted export job does.
 *
 * @returns The job.
 */
const projectExport = async () => {
    const zip = await pack();

    // named as the hosted export job names its archive
    const d = new Date();
    const stamp = `${d.getUTCFullYear()}_${d.getUTCMonth() + 1}_${d.getUTCDate()}-${d.getUTCHours()}_${d.getUTCMinutes()}_${d.getUTCSeconds()}`;
    exported = {
        id: ++jobs,
        filename: `${filenamify(project.name, { replacement: '' })}_${stamp}.zip`,
        bytes: zip
    };

    // after the reply, which the picker waits on before listening
    const id = exported.id;
    setTimeout(() => broadcast('job.update', { job: { id } }));
    return ok({ id });
};

// the staged project's import or fork job, done once it is staged, and the data its caller reads
let stagedJob: { id: number; data: object } | null = null;

const jobGet = (id: number) =>
    exported?.id === id
        ? ok({
              id,
              status: 'complete',
              data: { url: `${API_PATH}projects/${PROJECT_ID}/export/${id}/${exported.filename}` }
          })
        : stagedJob?.id === id
          ? ok({ id, status: 'complete', data: stagedJob.data })
          : (builds.job(id) ?? NOT_FOUND);

const exportDownload = (id: number): Reply =>
    exported?.id === id
        ? {
              status: 200,
              body: exported.bytes,
              type: 'application/zip',
              disposition: `attachment;filename*=utf-8''${encodeURIComponent(exported.filename)}`
          }
        : NOT_FOUND;

// the Download dialog's builds, exported on the job worker from what the Sandbox holds when one starts
const builds = createBuilds({
    nextId: () => ++jobs,
    gather: async (sceneIds, options) => {
        const { id: _, ...settings } = ((await projectGet()).body as typeof project).settings;

        // hosted `loadScenes`: those still there, in the order asked
        const docs = db.docs.scenes ?? {};
        const scenes = sceneIds
            .filter((id) => docs[id])
            .map((id) => {
                const data = docs[id].data as { name: string };
                return { id, name: data.name, data };
            });
        if (!scenes.length) {
            throw new ExportError('No scenes found');
        }

        const assets = Object.fromEntries(
            Object.entries(db.docs.assets ?? {}).map(([id, { data }]) => [id, { ...(data as object), id: Number(id) }])
        ) as Record<string, AssetDoc>;
        const files: Files = {};
        for (const [id, { part, variants }] of assetFiles()) {
            const a = assets[id];

            // the bytes the export drops would only be copied to the job worker, but its loading
            // screen script is read whatever its flags, as hosted's
            if (!a || (!exportable(a) && `${id}` !== `${settings.loadingScreenScript}`)) {
                continue;
            }
            const file = a.file;
            const dir = `files/assets/${id}/${a.revision ?? 1}/`;
            if (part && file?.filename) {
                files[dir + file.filename] = new Uint8Array((part as Part).bytes);
            }
            for (const [format, v] of Object.entries((variants ?? {}) as Record<string, Part>)) {
                const name = file?.variants?.[format]?.filename;
                if (name) {
                    files[dir + name] = new Uint8Array(v.bytes);
                }
            }
        }

        const statics = await loadStatics(async (p) => {
            const res = await fetch(`${BASE_HREF}static/export/${p}`);
            if (!res.ok) {
                throw new Error(`static/export/${p}: ${res.status}`);
            }
            return new Uint8Array(await res.arrayBuffer());
        });

        // the project image is the data url `projectImage` answered
        const url = project.thumbnails?.s;
        const image = url?.startsWith('data:') ? dataBytes(url) : null;

        return {
            input: {
                project: { id: PROJECT_ID, name: project.name, settings },
                scenes,
                assets,
                files,
                statics,
                thumbs: null,
                options
            },
            image
        };
    },
    run: (input, image) =>
        job('download', input, image).then((r) => ('error' in r ? Promise.reject(new ExportError(r.error)) : r.zip)),

    // declared further down
    broadcast: (name, data) => broadcast(name, data),
    room,
    hold,
    save: schedule,
    now: () => new Date(),
    scenes: () => (sceneList().body as { result: { id: number; name: string }[] }).result,
    user: { id: USER_ID, username: USERNAME, name: user.fullName, superUser: false },
    branch: { id: BRANCH_ID, name: branch.name },
    project: { id: PROJECT_ID, ownerId: USER_ID }
});

/**
 * Stages a project export archive, as a New Project does, then announces its finished job as the
 * hosted import and fork jobs do.
 *
 * @param zip - The archive.
 * @param data - The finished job's data.
 * @param options - The name and description to give the project, over the archive's.
 * @returns The job, or the reply when the archive wouldn't seed or fit.
 */
const stage = async (zip: ArrayBuffer, data: object, options: SeedOptions = {}) => {
    // read and mapped before replacing, so an archive that wouldn't seed leaves the Sandbox as it was
    const archive = await Promise.resolve()
        .then(() => readArchive(zip))
        .then((a) => (createSeedScenes(schema, a.scenes), createSeedAssets(a.assets), a))
        .catch(() => null);
    if (!archive) {
        return { status: 400, body: { error: 'Not a project export archive' } } as Reply;
    }
    if (!(await room(zip.byteLength))) {
        return FULL;
    }

    return stageJob(
        { name: archive.project.name, description: archive.project.description, ...options, archive: zip },
        data
    );
};

/**
 * Keeps a project aside until it is opened, under a job that is announced after the reply, which
 * its caller waits on before reading the job.
 *
 * @param options - What the project seeds from.
 * @param data - The job's data.
 * @returns The job.
 */
const stageJob = (options: SeedOptions, data: object) => {
    staged = options;
    stagedJob = { id: ++jobs, data };
    const { id } = stagedJob;
    setTimeout(() => broadcast('job.update', { job: { id } }));
    return stagedJob;
};

/**
 * Answers `POST /api/projects/import` for the archive just uploaded by staging it.
 *
 * @returns The job.
 */
const projectImport = async () => {
    const zip = await new Blob(parts).arrayBuffer();
    parts.length = 0;

    const job = await stage(zip, { project_id: PROJECT_ID });
    return 'status' in job ? job : ok({ id: job.id });
};

/**
 * Answers a fork, `POST /api/projects` with `fork_from`, by staging an export of the Sandbox under
 * the new name and description, and replies with its job as hosted does.
 *
 * @param from - The project to fork.
 * @param name - The fork's name, else the project's.
 * @param description - The fork's description, else the project's.
 * @returns The job.
 */
const projectFork = async (from: number, name?: string, description?: string, priv?: boolean) => {
    if (from !== PROJECT_ID && from !== BLANK_KIT_ID) {
        return { status: 404, body: { error: 'master project is not found' } };
    }
    const data = { master_id: from, forked_id: PROJECT_ID };
    // the blank kit is the template the Sandbox seeds from, so it needs no archive
    const job =
        from === BLANK_KIT_ID
            ? stageJob(
                  {
                      name: name?.trim() || PROJECT_NAME,
                      description: description ?? PROJECT.description,
                      private: priv
                  },
                  data
              )
            : await stage(await pack(), data, {
                  name: name?.trim() || project.name,
                  description: description ?? project.description,
                  private: priv
              });
    if ('status' in job) {
        return job;
    }
    const now = new Date();
    return {
        status: 201,
        body: { id: job.id, created_at: now, modified_at: now, status: 'running', messages: [], data: job.data }
    };
};

/**
 * Answers a project image upload with a data url, so the thumbnail renders without a native load
 * under `/api`, which only reaches the backend through `api.sw.ts`.
 *
 * @param body - The multipart body.
 * @returns The image url, as `images.ts` reads it.
 */
const projectImage = (body: unknown) => {
    const file = form(body).file as { type: string; bytes: ArrayBuffer } | undefined;
    // an image type only; anything else could break out of the css `url("...")` it lands in
    if (!file || !/^image\/[\w.+-]+$/.test(file.type)) {
        return { status: 400, body: { error: 'not an image' } };
    }

    return ok({ url: dataUrl(file.type, new Uint8Array(file.bytes)) });
};

const route = (req: RestRequest) => {
    const target = req.method === 'GET' ? req.url : `${req.method} ${req.url}`;
    const row = ROUTES.find(([re]) => re.test(target));
    return row ? row[1](req, target.match(row[0])) : NOT_FOUND;
};

// the code editor's `documents` are plain text
ShareDB.types.register(text);

const db = new CowMemoryDB();
const backend = new ShareDB({ db });
initStore(backend, db);

// a scene's `modified` follows every committed write, without the worker subscribing to its ops
backend.use('afterWrite', (ctx, next) => {
    if (ctx.collection === 'scenes') {
        sceneWritten(Number(ctx.id));
    }
    next();
});

// a text asset's document and a scene's user data only exist once a page asks for them, and a
// scene that does not exist fails to load, as on hosted's realtime server
backend.use('receive', (ctx, next) => {
    const { a, c, d } = ctx.data;
    if (a !== 's' && a !== 'f') {
        next();
        return;
    }
    if (c === 'scenes' && !sceneExists(Number(d))) {
        next('Scene not found');
        return;
    }
    const load = c === 'documents' ? documentLoad(Number(d)) : c === 'user_data' ? userDataLoad(d) : undefined;
    Promise.resolve(load).then(() => next(), next);
});

/**
 * Creates the documents the editor expects to find, then the seeded project's assets with their
 * files. Runs before any page attaches, so the pages' own connections only ever see existing docs.
 *
 * @param options - The fields a New Project gave it.
 */
const seed = async (options?: SeedOptions) => {
    const archive = options?.archive && readArchive(options.archive);
    if (options?.name) {
        project.name = options.name;
    }
    if (options?.description !== undefined) {
        project.description = options.description;
    }
    if (options?.private !== undefined) {
        project.private = options.private;
    }

    // the project image at each size, an archive's or the template's own, where a size it lacks shows
    // the largest it has
    const template =
        archive || options?.empty
            ? []
            : await Promise.all(
                  PROJECT_IMAGE_SIZES.map(async (size) => {
                      const res = await fetch(`${BASE_HREF}static/project/${imagePath(size)}`).catch(() => null);
                      return [size, res?.ok ? new Uint8Array(await res.arrayBuffer()) : undefined] as const;
                  })
              );
    const found: Partial<Record<string, Uint8Array>> =
        archive?.images ?? Object.fromEntries(template.filter(([, bytes]) => bytes));
    const images = Object.values(found);
    if (images.length) {
        project.thumbnails = Object.fromEntries(
            PROJECT_IMAGE_SIZES.map((size) => {
                const bytes = found[size] ?? images[images.length - 1];
                // an archive names every size .jpg, whatever it holds
                return [size, dataUrl(bytes[0] === 0x89 ? 'image/png' : 'image/jpeg', bytes)];
            })
        );
    }

    // engineV2 stays true, see `PROJECT_SETTINGS`
    const settings = (archive || options?.empty) && {
        ...schema.settings.getDefaultProjectSettings(),
        ...(archive && migrateProjectSettings(archive.project.settings).doc),
        engineV2: true
    };

    // an empty project is one starter scene and no assets, as hosted creates it
    const scenes = options?.empty
        ? {
              [SCENE_ID]: {
                  id: SCENE_ID,
                  name: 'Untitled',
                  entities: starterEntities(schema),
                  settings: starterSettings(schema)
              }
          }
        : archive?.scenes;
    const assets = options?.empty ? {} : archive?.assets;

    const connection = backend.connect();
    await Promise.all(
        createSeed(schema, settings).map(
            ({ collection, id, data }) =>
                new Promise<void>((resolve, reject) => {
                    connection.get(collection, id).create(data, (err) => (err ? reject(err) : resolve()));
                })
        )
    );
    connection.close();

    await Promise.all(
        createSeedScenes(schema, scenes as Parameters<typeof createSeedScenes>[1]).map(({ id, data }) =>
            sceneImport(id, data)
        )
    );

    const results = await Promise.allSettled(
        createSeedAssets(assets).map(async ({ id, data, file }) => {
            if (!file) {
                return assetImport(id, data);
            }
            if (archive) {
                // an archive carries no compressed variants, so the asset is served its own file
                const path = decodeURIComponent(file);
                const bytes = archive.files[path];
                if (!bytes) {
                    throw new Error(`archive asset ${id}: missing ${path}`);
                }
                const stored = partOf(path.slice(path.lastIndexOf('/') + 1), bytes);
                return assetImport(id, { ...data, file: { ...(data.file as object), variants: {} } }, stored);
            }
            const res = await fetch(`${BASE_HREF}static/project/${file}`);
            if (!res.ok) {
                throw new Error(`seed asset ${id}: ${res.status}`);
            }
            const type = res.headers.get('content-type') ?? 'application/octet-stream';
            const filename = decodeURIComponent(file.slice(file.lastIndexOf('/') + 1));
            return assetImport(id, data, { filename, type, bytes: await res.arrayBuffer() });
        })
    );

    // one bad archive file drops that asset, not the whole project
    for (const result of results) {
        if (result.status === 'rejected') {
            console.error('local seed asset failed', result.reason);
        }
    }
};

const messengers = new Set<MessagePort>();

// every page's REST port, which each page opens at boot
const pages = new Set<MessagePort>();
const relays = new Set<MessagePort>();
const relay = new Relay(PROJECT_ID);

/**
 * Pushes a message to every connected page, the way the hosted messenger service does after a REST
 * mutation. `src/common/messenger.ts` parses it and re-emits it under `msg.name`.
 *
 * @param name - The message name, e.g. `asset.new`.
 * @param data - The message payload.
 */
const broadcast = (name: string, data: unknown) => {
    const msg = JSON.stringify({ name, data });
    for (const port of messengers) {
        port.postMessage(msg);
    }
};

const settings = backend.connect().get('settings', PROJECT_SETTINGS_ID);

initAssets(backend.connect(), broadcast);
initScenes(backend.connect(), broadcast, { schema, projectId: PROJECT_ID, branchId: BRANCH_ID, userId: USER_ID });

// what storage keeps beside the documents and files
const appState = () => ({
    project: {
        name: project.name,
        description: project.description,
        private: project.private,
        thumbnails: project.thumbnails
    },
    tips: user.flags.tips,
    scenes: sceneState(),
    assets: assetState(),
    jobs,
    downloads: builds.state()
});

/**
 * Puts a stored Sandbox back: its documents into the db, then the scene and asset stores and the
 * project around them.
 *
 * @param loaded - The stored Sandbox.
 */
const restore = async ({ docs, files, app }: Loaded) => {
    for (const [collection, id, snapshot] of docs) {
        db.restore(collection, id, snapshot);
    }
    const keys = (collection: string) => Object.keys(db.docs[collection] ?? {});
    const nums = (collection: string) =>
        keys(collection)
            .map(Number)
            .sort((a, b) => a - b);

    sceneRestore(nums('scenes'), keys('user_data'), app.scenes as Parameters<typeof sceneRestore>[2]);
    await assetRestore(nums('assets'), nums('documents'), app.assets as Parameters<typeof assetRestore>[2], files);

    const stored = app.project as Partial<typeof project>;
    project.name = stored.name ?? project.name;
    project.description = stored.description ?? project.description;
    project.private = stored.private ?? project.private;
    project.thumbnails = stored.thumbnails ?? null;
    user.flags.tips = { ...TIPS, ...(app.tips as typeof TIPS) };

    // so no job or build id is reused
    jobs = Math.max(jobs, Number(app.jobs) || 0);
    builds.restore(app.downloads as Parameters<typeof builds.restore>[0], files);
};

/**
 * Restores this browser's Sandbox, or seeds one when it holds none, then keeps it. A Sandbox that
 * fails either way is served as far as it got and never stored, so what is stored stays as it was.
 */
const start = async () => {
    const { loaded, seed: options } = await openSandbox();
    const [err] = await (loaded ? restore(loaded) : seed(options)).then(
        () => [null],
        (e: unknown) => [e]
    );
    if (err) {
        console.error(loaded ? 'local restore failed' : 'local seed failed', err);
        stopSaving();
        return;
    }
    startSaving(db, appState, () => [...assetFiles(), ...builds.files()], builds.spill, !loaded);
};

const ready = start();

onStorage(() => broadcast('sandbox.storage', storage()));

/**
 * Sends every page to the new Sandbox and ends this worker, so the pages' next connections start
 * one that seeds it.
 */
const restart = () => {
    for (const port of pages) {
        port.postMessage({ replaced: true, project: PROJECT_ID });
    }
    self.close();
};

/**
 * Answers the messenger protocol `src/common/messenger.ts` speaks: an `authenticate` message
 * acknowledged with `welcome`, then a `ping`/`pong` keepalive. Watch messages need no reply.
 *
 * @param port - The messenger port.
 * @param msg - The raw frame.
 */
const messenger = (port: MessagePort, msg: string) => {
    // `Messenger._ping` sends the bare string, so it arrives JSON-encoded
    if (msg === '"ping"') {
        port.postMessage('pong');
        return;
    }

    if (JSON.parse(msg).name === 'authenticate') {
        port.postMessage(JSON.stringify({ name: 'welcome' }));
        port.postMessage(JSON.stringify({ name: 'sandbox.storage', data: storage() }));
    }
};

/**
 * Applies the `fs` realtime message the asset panel sends for drag-moves and deletes. The hosted
 * realtime server turns these into pipeline jobs; here they are the same document ops the REST
 * routes submit.
 *
 * @param body - The message payload, i.e. everything after the `fs` prefix.
 */
const fs = async (body: string) => {
    const message = JSON.parse(body);
    if (message.op === 'timeline') return syncTimelineAsset(message);

    const { op, ids: targets, to } = message as { op: string; ids: number[]; to: number | null };
    if (op === 'delete') {
        await assetDelete(targets);
    } else if (op === 'move') {
        await assetMove(targets, to);
    }
};

/**
 * Runs the `pipeline` realtime messages the script parser and `entities.addScript()` send. Hosted,
 * each queues a job whose completion the caller is blocked on, so dropping one hangs it: the parse
 * task stores the asset's attributes, its sibling fills in the entity's attribute defaults.
 *
 * @param body - The message payload, i.e. everything after the `pipeline` prefix.
 */
const pipeline = async (body: string) => {
    const { name, data, id } = JSON.parse(body) as {
        name: string;
        id?: number | string;
        data: {
            script_task_type: string;
            asset_id: number;
            job_id: string;
            jobId?: string;
            parse_result: ParseResult;
            script_added_to_ent: string;
            dst_scene_id: string | number;
            dst_ent_ids: string[];
            target?: number | string;
        };
    };

    if (name === 'thumbnails') {
        await assetThumbnails(Number(data.target));
        return;
    }

    if (name === 'template-instance') {
        const [err, roots] = await templateInstance(data as unknown as TemplateInstanceData).then(
            (r) => [null, r] as const,
            (e: unknown) => [String(e), null] as const
        );
        broadcast('template.instance', {
            job_id: (data as unknown as TemplateInstanceData).jobId,
            project_id: PROJECT_ID,
            branch_id: BRANCH_ID,
            ...(err
                ? { status: 'error', message: err, multTaskResults: [] }
                : { status: 'success', multTaskResults: roots.map((newRootId) => ({ status: 'success', newRootId })) })
        });
        return;
    }

    if (name === 'template-apply' || name === 'template-apply-override') {
        await templateApply(name, data as unknown as TemplateApplyData);
        return;
    }

    if (name === 'meta') {
        await assetMeta(Number(id));
        return;
    }

    if (name === 'compress') {
        await textureCompress(data as unknown as CompressData);
        return;
    }

    if (name === 'delete-variant') {
        await deleteVariant(data as unknown as Parameters<typeof deleteVariant>[0]);
        return;
    }

    if (name !== 'script-attributes') {
        const reply = JOB_REPLIES[name];

        // hosted finishes every job on its channel; without a reply the caller waits forever
        if (reply) {
            broadcast(reply, { job_id: data.jobId, status: 'error', message: UNAVAILABLE, multTaskResults: [] });
        }
        return;
    }

    let message: string | void;

    if (data.script_task_type === 'handle_parsed_script') {
        message = await assetScriptAttrs(Number(data.asset_id), data.parse_result).catch(String);
    } else if (data.script_task_type === 'set_entity_defaults') {
        message = await entityScriptDefaults(`${data.dst_scene_id}`, data.script_added_to_ent, data.dst_ent_ids).catch(
            String
        );
    } else {
        return;
    }

    // the shape `exceptionHandlerWrap` sends, since `jobs.finish` callbacks read `status`. a
    // failure has to be reported too, or the caller's promise never settles
    broadcast(`scriptAttrsFinished:${data.job_id}`, {
        status: message ? 'error' : 'success',
        message,
        project_id: PROJECT_ID,
        branch_id: BRANCH_ID
    });
};

/**
 * Serves one page over its port, speaking the realtime server's wire protocol: an `auth{...}`
 * handshake, then JSON ShareDB messages. `StreamSocket` is sharedb's own in-process socket, so the
 * JSON parse/stringify edge is exactly the one a hosted client talks to.
 *
 * @param port - The port handed over by `onconnect`.
 */
const attach = (port: MessagePort) => {
    let socket: StreamSocket | null = null;

    port.onmessage = (e: MessageEvent<string | RestRequest | SocketTag>) => {
        const msg = e.data;

        if (typeof msg !== 'string') {
            if (msg.type === 'messenger') {
                messengers.add(port);
                return;
            }
            if (msg.type === 'jobs') {
                useJobPort(e.ports[0], msg.index);
                return;
            }
            if (msg.type === 'relay') {
                relays.add(port);
                relay.connect(port, USER_ID);
                return;
            }
            if (msg.type === 'close') {
                socket?.close();
                messengers.delete(port);
                if (relays.delete(port)) {
                    relay.disconnect(port);
                }
                port.close();
                return;
            }
            pages.add(port);
            Promise.resolve()
                .then(() => route(msg))
                .catch((err: unknown) => ({ status: 500, body: { error: String(err) } }))
                .then((reply) => {
                    port.postMessage({ id: msg.id, ...reply });
                    if (replacing) {
                        restart();
                    } else {
                        schedule();
                    }
                });
            return;
        }

        if (relays.has(port)) {
            Promise.resolve()
                .then(() => {
                    if (ENCODER.encode(msg).length > MAX_RELAY_MESSAGE) {
                        throw new Error('Message too long');
                    }
                    relay.receive(port, JSON.parse(msg));
                })
                .catch(() => port.postMessage(JSON.stringify({ error: 'Invalid message' })));
            return;
        }

        if (messengers.has(port)) {
            messenger(port, msg);
            return;
        }

        // reply before opening, so the client has created its sharedb connection by the time the
        // agent's own init message arrives. the client reads a null id as a rejected token
        if (msg.startsWith('auth')) {
            port.postMessage(`auth${JSON.stringify({ id: USER_ID })}`);
        }

        if (!socket) {
            socket = new StreamSocket();
            socket.onmessage = ({ data }) => port.postMessage(data);
            backend.listen(socket.stream);
            socket._open();
        }

        // these change files and state no document write covers, so each ends by storing them
        if (msg.startsWith('fs{')) {
            fs(msg.slice(2))
                .catch((err: unknown) => console.error('local fs failed', err))
                .then(schedule);
            return;
        }

        if (msg.startsWith('pipeline{')) {
            pipeline(msg.slice(8))
                .catch((err: unknown) => console.error('local pipeline failed', err))
                .then(schedule);
            return;
        }

        // answered to the saving page only, as hosted's realtime server does
        if (msg.startsWith('doc:save:')) {
            const id = parseInt(msg.slice('doc:save:'.length), 10);
            documentSave(id)
                .then(
                    () => port.postMessage(`doc:save:success:${id}`),
                    (err: unknown) => {
                        console.error('local save failed', err);
                        port.postMessage(`doc:save:error:${id}`);
                    }
                )
                .then(schedule);
            return;
        }

        if (msg.startsWith('cubemap:clear:')) {
            cubemapClear(parseInt(msg.slice('cubemap:clear:'.length), 10))
                .catch((err: unknown) => console.error('local cubemap clear failed', err))
                .then(schedule);
            return;
        }

        // the remaining app messages (selection:, ...) have no relay to carry them, and are not
        // sharedb's to parse
        if (msg.startsWith('{')) {
            socket.send(msg);
        }
    };
};

(self as unknown as SharedWorkerGlobalScope).onconnect = (e) => {
    const [port] = e.ports;

    // `start` never rejects, so a page is served whatever it managed to load
    ready.then(() => attach(port));
};
