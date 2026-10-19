import { API_PATH } from '../../common/base-href';
import type { RestReply } from '../worker-client';

import { ExportError } from './types';
import type { ExportInput } from './types';

// hosted `App` limits and engine version check, which `apps/download.ts` validates against
const MAX_LENGTH_NAME = 1000;
const MAX_LENGTH_DESCRIPTION = 10000;
const MAX_LENGTH_VERSION = 20;
const MAX_LENGTH_RELEASE_NOTES = 10000;
const ENGINE_VERSION_REGEX = /(^\d+\.\d+\.\d+(?:-(?:preview|beta)\.\d+)?$)|^latest$|^stable$|$^/;

const DEFAULT_DOWNLOAD_FORMAT = 'static';
const DOWNLOAD_FORMATS = [DEFAULT_DOWNLOAD_FORMAT, 'npm', 'web_lens'];
const LEGACY_DOWNLOAD_FLAGS = ['web_lens', 'npm_project'];
const FLAGS = ['scripts_concatenate', 'scripts_minify', 'scripts_sourcemaps', 'optimize_scene_format'];
const STATIC_UNAVAILABLE = 'format: static downloads are not available in local mode';

// hosted `build-jobs/list.ts` filters and `lib/pagination.ts` default
const TYPES = ['publish', 'download'];
const STATUSES = ['running', 'complete', 'error'];
const FORMATS = ['playcanvas', 'static', 'npm', 'web_lens'];
const DEFAULT_LIMIT = 16;

const NOT_FOUND: RestReply = { status: 404, body: { error: 'Not Found' } };

// hosted's message for a non-export failure, and for a build cut off by a reload
const COULD_NOT_EXPORT = 'Could not export';

const bad = (error: string): RestReply => ({ status: 400, body: { error } });

type Fields = Record<string, unknown>;

// hosted `Validator`'s checks, each giving its message or nothing
const number = (d: Fields, k: string) => {
    const v = d[k];
    const n = parseInt(v as string, 10);
    return v && typeof v !== 'number' && (isNaN(n) || n.toString() !== v) ? `${k}: must be a number` : null;
};
const string = (d: Fields, k: string) =>
    d[k] !== undefined && typeof d[k] !== 'string' ? `${k}: must be a string` : null;
const oneOf = (d: Fields, k: string, values: unknown[]) =>
    d[k] !== undefined && !values.includes(d[k]) ? `${k}: unsupported value` : null;
const textSize = (d: Fields, k: string, max: number) => {
    const v = d[k];
    return v === undefined
        ? null
        : typeof v !== 'string'
          ? `${k}: needs to be a string`
          : v.length > max
            ? `${k}: needs to be between [0, ${max}]`
            : null;
};

// based on http://docs.aws.amazon.com/AmazonS3/latest/dev/UsingMetadata.html, as hosted names the archive
const sanitize = (value: string) => value.replace(/[/\\?&^`><{}[\]#%'"~|]/g, '_');

/** A download job, as hosted's `Job.render(true)`. */
export type Job = {
    id: number;
    scope: { type: 'user'; id: number };
    created_at: string;
    modified_at: string;
    status: string;
    messages: string[];
    data: Record<string, unknown>;
};

/** A download build, as hosted's `BuildJob.render()`. */
export type Build = {
    id: number;
    project_id: number;
    app_id: null;
    job_id: number;
    type: 'download';
    status: string;
    attempt: number;
    branch: { id: string; name: string };
    actor: { id: number; username: string; name: string };
    source: { type: 'editor' };
    settings: Record<string, unknown> & { name: string };
    artifacts: { type: 'download'; url: string; bytes: number }[];
    message: string | null;
    created_at: string;
    modified_at: string;
    completed_at: string | null;
    duration_ms: number | null;
};

/** What storage keeps of the builds: the stored builds, and their jobs. */
export type Saved = { builds: Build[]; jobs: Job[] };

/**
 * Answers hosted's download REST flow: `POST /api/apps/download` validates as hosted's
 * `apps/download.ts`, creates its job and durable build, and runs the export; the builds list, its
 * delete and the zip download read what it made.
 *
 * One build is stored, as one Sandbox is: a download drops the older failed builds when it starts,
 * and drops every older build once it completes, so concurrent downloads leave the newest complete
 * one. A failed download leaves the complete one before it. Superseded builds' jobs stay readable
 * for the session, as a deleted build's do, but only stored builds' jobs are kept in storage. A
 * build still running when the backend ends is restored as failed.
 *
 * @param deps - What the flow reads and runs.
 * @param deps.nextId - Allocates a job or build id, shared with the backend's other jobs.
 * @param deps.gather - Reads the export input and the project image for the scenes asked for.
 * @param deps.run - Exports the input as the npm + vite zip.
 * @param deps.broadcast - Sends a messenger message to the pages.
 * @param deps.room - Whether storage has room for this many more bytes.
 * @param deps.hold - Reports whether a complete build is kept in memory only, its zip too big to store.
 * @param deps.save - Stores what changed, which no REST reply does for a download that settles later.
 * @param deps.now - The clock.
 * @param deps.scenes - The branch's scenes.
 * @param deps.user - The user downloading.
 * @param deps.branch - The branch.
 * @param deps.project - The project.
 * @returns The route handlers.
 */
export const createBuilds = (deps: {
    nextId: () => number;
    gather: (
        sceneIds: number[],
        options: ExportInput['options']
    ) => Promise<{ input: ExportInput; image: Uint8Array | null }>;
    run: (input: ExportInput, image: Uint8Array | null) => Promise<Uint8Array>;
    broadcast: (name: string, data: unknown) => void;
    room: (bytes: number) => Promise<boolean>;
    hold: (on: boolean) => void;
    save: () => void;
    now: () => Date;
    scenes: () => { id: number; name: string }[];
    user: { id: number; username: string; name: string; superUser: boolean };
    branch: { id: string; name: string };
    project: { id: number; ownerId: number };
}) => {
    const jobs = new Map<number, Job>();
    const builds = new Map<number, Build>();
    const zips = new Map<number, { bytes: ArrayBuffer; filename: string }>();

    // complete builds whose zip didn't fit in storage, kept for this session only
    const held = new Set<number>();

    const keep = (build: Build, bytes: ArrayBuffer) =>
        zips.set(build.id, { bytes, filename: `${sanitize(build.settings.name)}.zip` });

    const drop = (id: number) => {
        builds.delete(id);
        zips.delete(id);
        held.delete(id);
        deps.hold(held.size > 0);
        deps.broadcast('build_job.delete', { build_job: { id } });
    };

    // drops every build older than one that completes, and the failed ones older than any other
    const supersede = (by: Build) => {
        for (const b of builds.values()) {
            if (b.id < by.id && (by.status === 'complete' || b.status === 'error')) {
                drop(b.id);
            }
        }
    };

    // hosted `completeJob` or the error path's job update, and `updateBuildJob`, which finds nothing
    // for a deleted build, whose zip is then dropped; `job.update` goes last so a list reload sees the
    // build settled. the outcome is the zip, or the error message
    const settle = (job: Job, build: Build, outcome: Uint8Array | string, fits = true) => {
        const failed = typeof outcome === 'string';
        const status = failed ? 'error' : 'complete';
        const url = `${API_PATH}projects/${deps.project.id}/builds/${build.id}/download/${encodeURIComponent(sanitize(build.settings.name))}.zip`;
        if (failed) {
            job.messages = [outcome];
        } else {
            job.data.download_url = url;
        }
        job.status = status;

        if (builds.has(build.id)) {
            const now = deps.now();
            Object.assign(build, {
                status,
                message: failed ? outcome : null,
                modified_at: now.toISOString(),
                completed_at: now.toISOString(),
                duration_ms: now.getTime() - Date.parse(build.created_at)
            });
            if (!failed) {
                build.artifacts = [{ type: 'download', url, bytes: outcome.byteLength }];

                // the reply body must be a whole ArrayBuffer
                const whole = outcome.byteOffset === 0 && outcome.byteLength === outcome.buffer.byteLength;
                keep(build, (whole ? outcome : outcome.slice()).buffer as ArrayBuffer);
                if (!fits) {
                    held.add(build.id);
                    deps.hold(true);
                }
            }
            supersede(build);
        }
        deps.broadcast('job.update', { job: { id: job.id } });
        deps.save();
    };

    return {
        /**
         * Answers `POST /api/apps/download`.
         *
         * @param body - The JSON body, or its first item if a list.
         * @returns The job, as hosted's `job.render(true)`.
         */
        download: (body: unknown) => {
            const parsed = typeof body === 'string' ? JSON.parse(body) : body;
            const d = ((Array.isArray(parsed) ? parsed[0] : parsed) ?? {}) as Fields;
            const format = (d.format as string) || DEFAULT_DOWNLOAD_FORMAT;
            const engine = d.engine_version as string | undefined;
            const checks = [
                () => (d.project_id === undefined ? 'project_id: missing value' : null),
                () => number(d, 'project_id'),
                () => string(d, 'branch_id'),
                () => (d.name === undefined ? 'name: missing value' : null),
                () => textSize(d, 'name', MAX_LENGTH_NAME),
                () => textSize(d, 'description', MAX_LENGTH_DESCRIPTION),
                () => textSize(d, 'version', MAX_LENGTH_VERSION),
                () => textSize(d, 'release_notes', MAX_LENGTH_RELEASE_NOTES),
                ...FLAGS.map(
                    (k) => () => (d[k] !== undefined && typeof d[k] !== 'boolean' ? `${k}: must be a boolean` : null)
                ),
                () => oneOf(d, 'format', DOWNLOAD_FORMATS),
                () => string(d, 'engine_version'),
                ...LEGACY_DOWNLOAD_FLAGS.map((k) => () => (d[k] !== undefined ? `${k}: use format instead` : null)),
                () =>
                    engine !== undefined && !ENGINE_VERSION_REGEX.test(engine)
                        ? 'engine_version: invalid version'
                        : null,
                () => (format === DEFAULT_DOWNLOAD_FORMAT ? STATIC_UNAVAILABLE : null),
                () =>
                    format === 'web_lens' && !deps.user.superUser
                        ? 'web_lens export available to super users only'
                        : null
            ];
            for (const check of checks) {
                const error = check();
                if (error) {
                    return bad(error);
                }
            }

            // publishValidation: the project, its branch, then the scenes on it
            const name = d.name as string;
            if (parseInt(d.project_id as string, 10) !== deps.project.id) {
                return NOT_FOUND;
            }
            if (d.branch_id !== undefined && d.branch_id !== deps.branch.id) {
                return { status: 404, body: { error: 'Branch not found' } };
            }
            if (!d.scenes) {
                return bad('scenes: missing value');
            }
            if (!Array.isArray(d.scenes)) {
                return bad('scenes: not a list');
            }
            if (!d.scenes.length) {
                return bad('scenes: should not be empty');
            }
            const ids = [...new Set(d.scenes.map((s) => `${s}`))];
            if (ids.length !== d.scenes.length) {
                return bad('scenes: cannot contain duplicate ids');
            }
            const names = new Map(deps.scenes().map((s) => [`${s.id}`, s.name]));
            const missing = ids.filter((id) => !names.has(id));
            if (missing.length) {
                return bad(`scenes: Scenes ${missing.toString()} do not exist for this project`);
            }

            const created = deps.now().toISOString();
            const job: Job = {
                id: deps.nextId(),
                scope: { type: 'user', id: deps.user.id },
                created_at: created,
                modified_at: created,
                status: 'running',
                messages: [],
                data: {
                    owner_id: deps.project.ownerId,
                    project_id: deps.project.id,
                    branch_id: deps.branch.id,
                    name,
                    scenes: ids,
                    concatenate: !!d.scripts_concatenate,
                    minify: !!d.scripts_minify,
                    sourcemaps: !!d.scripts_sourcemaps,
                    optimize_scene_format: !!d.optimize_scene_format,
                    format,
                    web_lens: format === 'web_lens',
                    npm_project: format === 'npm',
                    engineVersion: engine
                }
            };

            // buildJob.create, with settingsSnapshot's fields
            const now = deps.now().toISOString();
            const { user } = deps;
            const build: Build = {
                id: deps.nextId(),
                project_id: deps.project.id,
                app_id: null,
                job_id: job.id,
                type: 'download',
                status: 'running',
                attempt: 1,
                branch: { ...deps.branch },
                actor: { id: user.id, username: user.username, name: user.name },
                source: { type: 'editor' },
                // hosted re-reads the build it inserts, which stores an unsent field as null
                settings: {
                    name,
                    description: d.description ?? null,
                    version: d.version ?? null,
                    release_notes: d.release_notes ?? null,
                    image_s3_key: d.image_s3_key ?? null,
                    scenes: ids.map((s) => ({ id: parseInt(s, 10), name: names.get(s) || 'Untitled' })),
                    scripts_concatenate: !!d.scripts_concatenate,
                    scripts_minify: !!d.scripts_minify,
                    scripts_sourcemaps: !!d.scripts_sourcemaps,
                    optimize_scene_format: !!d.optimize_scene_format,
                    engine_version: engine ?? null,
                    format
                },
                artifacts: [],
                message: null,
                created_at: now,
                modified_at: now,
                completed_at: null,
                duration_ms: null
            };
            jobs.set(job.id, job);
            builds.set(build.id, build);
            supersede(build);

            // no engine version exports for `latest`, as an undefined one does on hosted
            const options = { name, engineVersion: engine ?? '', optimizeSceneFormat: !!d.optimize_scene_format };
            deps.gather(ids.map(Number), options)
                .then(({ input, image }) => deps.run(input, image))
                .then(
                    (zip) => deps.room(zip.byteLength).then((fits) => settle(job, build, zip, fits)),
                    (err: unknown) => {
                        if (err instanceof ExportError) {
                            settle(job, build, err.message);
                            return;
                        }
                        console.error('local download failed', err);
                        settle(job, build, COULD_NOT_EXPORT);
                    }
                );

            return { status: 201, body: structuredClone(job) };
        },

        /**
         * Answers `GET /api/projects/:id/builds`, as hosted's `build-jobs/list.ts`.
         *
         * @param url - The request url, for its filters and paging.
         * @returns The page of builds, newest first unless `order=1`.
         */
        list: (url: string): RestReply => {
            const q = Object.fromEntries(new URL(url, 'http://local').searchParams);
            const error =
                oneOf(q, 'type', TYPES) ??
                oneOf(q, 'status', STATUSES) ??
                oneOf(q, 'format', FORMATS) ??
                string(q, 'branch') ??
                number(q, 'actor');
            if (error) {
                return bad(error);
            }

            const skip = parseInt(q.skip, 10) || 0;
            const limit = parseInt(q.limit, 10) || DEFAULT_LIMIT;
            const order = parseInt(q.order, 10) !== 1 ? -1 : 1;
            const all = [...builds.values()]
                .filter(
                    (b) =>
                        (!q.type || b.type === q.type) &&
                        (!q.status || b.status === q.status) &&
                        (!q.format || b.settings.format === q.format) &&
                        (!q.branch || b.branch.name === q.branch) &&
                        (!q.actor || b.actor.id === parseInt(q.actor, 10))
                )
                .sort((a, b) => order * (Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id));
            return {
                status: 200,
                body: {
                    result: all.slice(skip, skip + limit).map((b) => structuredClone(b)),
                    pagination: { skip, limit, total: all.length }
                }
            };
        },

        /**
         * Answers `DELETE /api/projects/:id/builds/:id`, as hosted's `build-jobs/delete.ts` does for a
         * download: drops the build and its zip. Its job stays, so a running export still completes it.
         *
         * @param id - The build id.
         * @returns The deleted build.
         */
        remove: (id: number) => {
            const build = builds.get(id);
            if (!build) {
                return NOT_FOUND;
            }
            drop(id);
            return { status: 202, body: build };
        },

        /**
         * Answers the artifact url a complete build lists.
         *
         * @param id - The build id.
         * @returns The zip, as an attachment named as hosted names it.
         */
        artifact: (id: number): RestReply => {
            const zip = zips.get(id);
            return zip
                ? {
                      status: 200,
                      body: zip.bytes,
                      type: 'application/zip',
                      disposition: `attachment;filename*=utf-8''${encodeURIComponent(zip.filename)}`
                  }
                : NOT_FOUND;
        },

        /**
         * Answers `GET /api/jobs/:id` for a download job with hosted's `job.render(false)` fields, as
         * re-read from the db, which stores an unsent `engineVersion` as null.
         *
         * @param id - The job id.
         * @returns The job, or null if it isn't a download's.
         */
        job: (id: number) => {
            const job = jobs.get(id);
            if (!job) {
                return null;
            }
            const { created_at, modified_at, status, messages, data } = structuredClone(job);
            return {
                status: 200,
                body: {
                    id,
                    created_at,
                    modified_at,
                    status,
                    messages,
                    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v ?? null]))
                }
            };
        },

        /**
         * @returns The stored builds and their jobs, for storage to keep beside the app state.
         */
        state: () => {
            const kept = [...builds.values()].filter((b) => !held.has(b.id));
            return { builds: kept, jobs: [...jobs.values()].filter((j) => kept.some((b) => b.job_id === j.id)) };
        },

        /**
         * The stored builds' zips, which share storage's file fields with the assets', under negative
         * ids so that none meets an asset's. Each is the same buffer every time, as storage compares
         * them by reference.
         *
         * @returns The zips, as `[-build id, { zip }]`.
         */
        files: () =>
            [...zips]
                .filter(([id]) => !held.has(id))
                .map(([id, { bytes }]) => [-id, { zip: bytes }] as [number, Record<string, unknown>]),

        /**
         * Puts back what `state()` and `files()` kept, before any page connects. A build that was still
         * running fails, as its export ended with the backend.
         *
         * @param saved - What `state()` returned, or nothing for storage that predates it.
         * @param files - The stored file fields, by id.
         */
        restore: (saved: Partial<Saved> | undefined, files: Map<number, Record<string, unknown>>) => {
            // storage isn't checked past its top level, so an entry it can't use is dropped
            const list = <T>(v: T[] | undefined) => (Array.isArray(v) ? v : []);
            for (const job of list(saved?.jobs)) {
                if (typeof job?.id === 'number') {
                    jobs.set(job.id, job);
                }
            }
            for (const build of list(saved?.builds)) {
                const job = jobs.get(build?.job_id);
                if (!job || typeof build.id !== 'number' || typeof build.settings?.name !== 'string') {
                    continue;
                }
                builds.set(build.id, build);
                const zip = files.get(-build.id)?.zip;
                if (zip instanceof ArrayBuffer) {
                    keep(build, zip);
                }
                if (build.status === 'running') {
                    settle(job, build, COULD_NOT_EXPORT);

                    // the time the page was closed isn't the export's
                    build.duration_ms = null;
                }
            }
        },

        /**
         * Keeps zips in memory only, as storage had no room for them. Each is reported held, as one
         * that didn't fit when it completed.
         *
         * @param ids - The builds, as `files()` names them but positive.
         */
        spill: (ids: number[]) => {
            for (const id of ids) {
                if (zips.has(id)) {
                    held.add(id);
                }
            }
            deps.hold(held.size > 0);
        }
    };
};
