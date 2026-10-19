import { expect } from 'chai';
import { describe, it } from 'mocha';

import { createBuilds } from '../../../src/backend/download/builds';
import type { Build, Job, Saved } from '../../../src/backend/download/builds';
import { ExportError } from '../../../src/backend/download/types';
import type { ExportInput } from '../../../src/backend/download/types';

const START = Date.UTC(2026, 9, 16, 12);
const STATIC = 'format: static downloads are not available in local mode';
const BODY = { project_id: 7, name: 'Demo', scenes: [1], format: 'npm' };

type Deferred = { resolve: (v: Uint8Array) => void; reject: (e: Error) => void };

type Page = { result: Build[]; pagination: { skip: number; limit: number; total: number } };

const iso = (s: number) => new Date(START + s * 1000).toISOString();

// lets the gather and run promises the reply kicked off settle
const flush = () => new Promise((resolve) => setTimeout(resolve));

// the builds a reload reads back, through the structured clone indexeddb stores them with
type Stored = { saved: Saved; files: Map<number, Record<string, unknown>>; id: number };

const setup = (gather?: () => Promise<never>, stored?: Stored) => {
    let id = stored?.id ?? 0;
    let t = 0;
    const space = { fits: true };
    const holds: boolean[] = [];
    let saves = 0;
    const sent: [string, unknown][] = [];
    const runs: Deferred[] = [];
    const gathered: [number[], ExportInput['options']][] = [];
    const builds = createBuilds({
        nextId: () => ++id,
        gather:
            gather ??
            (async (ids, options) => {
                gathered.push([ids, options]);
                return { input: { options } as ExportInput, image: null };
            }),
        run: () => new Promise<Uint8Array>((resolve, reject) => runs.push({ resolve, reject })),
        broadcast: (name, data) => sent.push([name, data]),
        room: async () => space.fits,
        hold: (on) => holds.push(on),
        save: () => saves++,
        now: () => new Date(START + t++ * 1000),
        scenes: () => [
            { id: 1, name: 'Main' },
            { id: 2, name: 'Level' }
        ],
        user: { id: 1, username: 'local', name: 'Local', superUser: false },
        branch: { id: 'lite', name: 'main' },
        project: { id: 7, ownerId: 1 }
    });
    const post = (body: unknown) => builds.download(JSON.stringify(body));
    const list = (query = '') => builds.list(`/api/projects/7/builds?limit=0&skip=0${query}`).body as Page;
    const url = (job: number) => (builds.job(job)?.body as Job).data.download_url;
    const bytes = (build: number) => [...new Uint8Array(builds.artifact(build).body as ArrayBuffer)];
    const ids = () => list().result.map((b) => [b.id, b.status]);

    // the worker keeps the id counter beside the builds, so a reload carries it too
    const store = (): Stored => ({
        saved: structuredClone(builds.state()),
        files: new Map(builds.files().map(([k, v]) => [k, structuredClone(v)])),
        id
    });
    if (stored) {
        builds.restore(stored.saved, stored.files);
    }
    return { builds, sent, runs, gathered, post, list, url, bytes, ids, store, space, holds, saves: () => saves };
};

describe('local download builds', () => {
    describe('validation', () => {
        const cases: [string, Record<string, unknown>, number, string][] = [
            ['missing project_id', { ...BODY, project_id: undefined }, 400, 'project_id: missing value'],
            ['non-numeric project_id', { ...BODY, project_id: 'x' }, 400, 'project_id: must be a number'],
            ['non-string branch_id', { ...BODY, branch_id: 1 }, 400, 'branch_id: must be a string'],
            ['missing name', { ...BODY, name: undefined }, 400, 'name: missing value'],
            ['long name', { ...BODY, name: 'a'.repeat(1001) }, 400, 'name: needs to be between [0, 1000]'],
            ['non-string name', { ...BODY, name: 5 }, 400, 'name: needs to be a string'],
            ['long version', { ...BODY, version: 'v'.repeat(21) }, 400, 'version: needs to be between [0, 20]'],
            ['non-boolean flag', { ...BODY, scripts_minify: 'yes' }, 400, 'scripts_minify: must be a boolean'],
            ['unknown format', { ...BODY, format: 'zip' }, 400, 'format: unsupported value'],
            ['non-string engine_version', { ...BODY, engine_version: 2 }, 400, 'engine_version: must be a string'],
            ['legacy web_lens flag', { ...BODY, web_lens: true }, 400, 'web_lens: use format instead'],
            ['legacy npm_project flag', { ...BODY, npm_project: true }, 400, 'npm_project: use format instead'],
            ['bad engine_version', { ...BODY, engine_version: '2.x' }, 400, 'engine_version: invalid version'],
            ['static format', { ...BODY, format: 'static' }, 400, STATIC],
            ['no format', { ...BODY, format: undefined }, 400, STATIC],
            ['web_lens format', { ...BODY, format: 'web_lens' }, 400, 'web_lens export available to super users only'],
            ['another project', { ...BODY, project_id: 8 }, 404, 'Not Found'],
            ['another branch', { ...BODY, branch_id: 'other' }, 404, 'Branch not found'],
            ['missing scenes', { ...BODY, scenes: undefined }, 400, 'scenes: missing value'],
            ['scenes not a list', { ...BODY, scenes: 1 }, 400, 'scenes: not a list'],
            ['empty scenes', { ...BODY, scenes: [] }, 400, 'scenes: should not be empty'],
            ['duplicate scenes', { ...BODY, scenes: [1, '1'] }, 400, 'scenes: cannot contain duplicate ids'],
            ['unknown scenes', { ...BODY, scenes: [1, 9, 8] }, 400, 'scenes: Scenes 9,8 do not exist for this project'],
            // hosted's order: the validator chain runs before the format default
            ['missing name and format', { ...BODY, name: undefined, format: undefined }, 400, 'name: missing value']
        ];
        for (const [title, body, status, error] of cases) {
            it(`rejects ${title}`, async () => {
                const { post, list, runs } = setup();
                const reply = await post(body);
                expect(reply).to.deep.equal({ status, body: { error } });
                await flush();
                expect(runs).to.have.length(0);
                expect(list().result).to.deep.equal([]);
            });
        }

        it('takes the first item of a list body, as hosted does', async () => {
            const { post } = setup();
            expect((await post([BODY, {}])).status).to.equal(201);
        });

        it('accepts an existing branch id, a stable engine and string scene ids', async () => {
            const { post } = setup();
            const reply = await post({ ...BODY, branch_id: 'lite', engine_version: 'stable', scenes: ['2', 1] });
            expect(reply.status).to.equal(201);
        });
    });

    it('replies 201 with the job, and lists the build as running', async () => {
        const { post, list, gathered } = setup();
        const reply = await post({
            ...BODY,
            description: 'A demo',
            scenes: [2, 1],
            scripts_concatenate: true,
            scripts_minify: true,
            optimize_scene_format: true,
            engine_version: '2.23.1'
        });

        expect(reply).to.deep.equal({
            status: 201,
            body: {
                id: 1,
                scope: { type: 'user', id: 1 },
                created_at: iso(0),
                modified_at: iso(0),
                status: 'running',
                messages: [],
                data: {
                    owner_id: 1,
                    project_id: 7,
                    branch_id: 'lite',
                    name: 'Demo',
                    scenes: ['2', '1'],
                    concatenate: true,
                    minify: true,
                    sourcemaps: false,
                    optimize_scene_format: true,
                    format: 'npm',
                    web_lens: false,
                    npm_project: true,
                    engineVersion: '2.23.1'
                }
            }
        });

        expect(list()).to.deep.equal({
            result: [
                {
                    id: 2,
                    project_id: 7,
                    app_id: null,
                    job_id: 1,
                    type: 'download',
                    status: 'running',
                    attempt: 1,
                    branch: { id: 'lite', name: 'main' },
                    actor: { id: 1, username: 'local', name: 'Local' },
                    source: { type: 'editor' },
                    settings: {
                        name: 'Demo',
                        description: 'A demo',
                        version: null,
                        release_notes: null,
                        image_s3_key: null,
                        scenes: [
                            { id: 2, name: 'Level' },
                            { id: 1, name: 'Main' }
                        ],
                        scripts_concatenate: true,
                        scripts_minify: true,
                        scripts_sourcemaps: false,
                        optimize_scene_format: true,
                        engine_version: '2.23.1',
                        format: 'npm'
                    },
                    artifacts: [],
                    message: null,
                    created_at: iso(1),
                    modified_at: iso(1),
                    completed_at: null,
                    duration_ms: null
                }
            ],
            pagination: { skip: 0, limit: 16, total: 1 }
        });

        await flush();
        expect(gathered).to.deep.equal([
            [[2, 1], { name: 'Demo', engineVersion: '2.23.1', optimizeSceneFormat: true }]
        ]);
    });

    it('completes the job and the build, and serves the zip', async () => {
        const { builds, post, list, runs, sent } = setup();
        await post(BODY);
        await flush();
        expect(builds.job(1)?.body).to.include({ status: 'running' });

        runs[0].resolve(new Uint8Array([1, 2, 3]));
        await flush();

        // hosted `jobs/show.ts` answers `job.render(false)`: no scope, and the db's null for an unsent engine
        const url = '/api/projects/7/builds/2/download/Demo.zip';
        expect(builds.job(1)).to.deep.equal({
            status: 200,
            body: {
                id: 1,
                created_at: iso(0),
                modified_at: iso(0),
                status: 'complete',
                messages: [],
                data: {
                    owner_id: 1,
                    project_id: 7,
                    branch_id: 'lite',
                    name: 'Demo',
                    scenes: ['1'],
                    concatenate: false,
                    minify: false,
                    sourcemaps: false,
                    optimize_scene_format: false,
                    format: 'npm',
                    web_lens: false,
                    npm_project: true,
                    engineVersion: null,
                    download_url: url
                }
            }
        });
        expect(sent).to.deep.equal([['job.update', { job: { id: 1 } }]]);

        const [build] = list().result;
        expect(build).to.include({ status: 'complete', message: null, completed_at: iso(2), modified_at: iso(2) });
        expect(build.settings).to.include({
            description: null,
            version: null,
            release_notes: null,
            image_s3_key: null,
            engine_version: null
        });
        expect(build.duration_ms).to.equal(1000);
        expect(build.artifacts).to.deep.equal([{ type: 'download', url, bytes: 3 }]);

        const file = builds.artifact(2);
        expect(file.status).to.equal(200);
        expect(file.type).to.equal('application/zip');
        expect(file.disposition).to.equal("attachment;filename*=utf-8''Demo.zip");
        expect([...new Uint8Array(file.body as ArrayBuffer)]).to.deep.equal([1, 2, 3]);
        expect(builds.artifact(9).status).to.equal(404);
        expect(builds.job(9)).to.equal(null);
    });

    it('reports an export error with its message', async () => {
        const { builds, post, list, runs, sent } = setup();
        await post(BODY);
        await flush();
        runs[0].reject(new ExportError('Import Map does not exist'));
        await flush();

        expect(builds.job(1)?.body).to.deep.include({ status: 'error', messages: ['Import Map does not exist'] });
        expect(sent).to.deep.equal([['job.update', { job: { id: 1 } }]]);
        const [build] = list().result;
        expect(build).to.include({ status: 'error', message: 'Import Map does not exist', completed_at: iso(2) });
        expect(build.artifacts).to.deep.equal([]);
        expect(builds.artifact(2).status).to.equal(404);
    });

    it('reports any other error as Could not export, and logs it', async () => {
        const { builds, post, list, runs } = setup();
        await post(BODY);
        await flush();
        const err = new TypeError('boom');
        const logged: unknown[][] = [];
        const error = console.error;
        console.error = (...args: unknown[]) => logged.push(args);
        runs[0].reject(err);
        await flush();
        console.error = error;

        expect(logged).to.deep.equal([['local download failed', err]]);
        expect(builds.job(1)?.body).to.deep.include({ status: 'error', messages: ['Could not export'] });
        expect(list().result[0]).to.include({ status: 'error', message: 'Could not export' });
    });

    it('fails the job with hosted message when a scene is gone by gather', async () => {
        const { builds, post, list, sent } = setup(() => Promise.reject(new ExportError('No scenes found')));
        expect((await post(BODY)).status).to.equal(201);
        await flush();

        expect(builds.job(1)?.body).to.deep.include({ status: 'error', messages: ['No scenes found'] });
        expect(list().result[0]).to.include({ status: 'error', message: 'No scenes found' });
        expect(sent).to.deep.equal([['job.update', { job: { id: 1 } }]]);
    });

    it('leaves the newest complete build of concurrent downloads, whichever completes first', async () => {
        const { builds, post, runs, sent, url, bytes, ids } = setup();
        await post({ ...BODY, name: 'One' });
        await post({ ...BODY, name: 'Two' });
        await flush();
        expect(runs).to.have.length(2);

        // the newer one completes first, dropping the older one still running
        runs[1].resolve(new Uint8Array([2, 2]));
        await flush();
        expect(ids()).to.deep.equal([[4, 'complete']]);
        runs[0].resolve(new Uint8Array([1]));
        await flush();

        expect(sent).to.deep.equal([
            ['build_job.delete', { build_job: { id: 2 } }],
            ['job.update', { job: { id: 3 } }],
            ['job.update', { job: { id: 1 } }]
        ]);
        expect(url(1)).to.equal('/api/projects/7/builds/2/download/One.zip');
        expect(url(3)).to.equal('/api/projects/7/builds/4/download/Two.zip');
        expect(builds.artifact(2).status).to.equal(404);
        expect(bytes(4)).to.deep.equal([2, 2]);
        expect(ids()).to.deep.equal([[4, 'complete']]);

        // in order, the older completes, then the newer drops it
        const next = setup();
        await next.post({ ...BODY, name: 'One' });
        await next.post({ ...BODY, name: 'Two' });
        await flush();
        next.runs[0].resolve(new Uint8Array([1]));
        await flush();
        expect(next.ids()).to.deep.equal([
            [4, 'running'],
            [2, 'complete']
        ]);
        next.runs[1].resolve(new Uint8Array([2]));
        await flush();
        expect(next.ids()).to.deep.equal([[4, 'complete']]);
        expect(next.sent.at(-2)).to.deep.equal(['build_job.delete', { build_job: { id: 2 } }]);
    });

    it('deletes a running build, whose job still completes as on hosted, without keeping its zip', async () => {
        const { builds, post, list, runs, sent, url } = setup();
        await post(BODY);
        await flush();

        const reply = builds.remove(2);
        expect(reply.status).to.equal(202);
        expect(reply.body).to.include({ id: 2, status: 'running', type: 'download' });
        expect(sent).to.deep.equal([['build_job.delete', { build_job: { id: 2 } }]]);
        expect(list().result).to.deep.equal([]);
        expect(builds.job(1)?.body).to.include({ status: 'running' });

        runs[0].resolve(new Uint8Array([1]));
        await flush();
        expect(sent).to.deep.equal([
            ['build_job.delete', { build_job: { id: 2 } }],
            ['job.update', { job: { id: 1 } }]
        ]);
        expect(builds.job(1)?.status).to.equal(200);
        expect(builds.job(1)?.body).to.include({ status: 'complete' });
        expect(url(1)).to.equal('/api/projects/7/builds/2/download/Demo.zip');

        // the artifact route reads the kept zips only, so a 404 means no bytes were kept
        expect(builds.artifact(2)).to.deep.equal({ status: 404, body: { error: 'Not Found' } });
        expect(list().result).to.deep.equal([]);
        expect(builds.remove(2)).to.deep.equal({ status: 404, body: { error: 'Not Found' } });
    });

    it('fails a deleted running build job with its error, as on hosted', async () => {
        const { builds, post, runs, sent } = setup();
        await post(BODY);
        await flush();
        builds.remove(2);
        runs[0].reject(new ExportError('No scenes found'));
        await flush();

        expect(builds.job(1)?.body).to.deep.include({ status: 'error', messages: ['No scenes found'] });
        expect(sent.at(-1)).to.deep.equal(['job.update', { job: { id: 1 } }]);
    });

    it('deletes a complete build and its zip', async () => {
        const { builds, post, list, runs, sent } = setup();
        await post(BODY);
        await flush();
        runs[0].resolve(new Uint8Array([1]));
        await flush();

        const reply = builds.remove(2);
        expect(reply.status).to.equal(202);
        expect(reply.body).to.include({ id: 2, status: 'complete' });
        expect(sent.at(-1)).to.deep.equal(['build_job.delete', { build_job: { id: 2 } }]);
        expect(list().result).to.deep.equal([]);
        expect(builds.artifact(2).status).to.equal(404);
    });

    it('names a unicode download so it decodes back', async () => {
        const { builds, post, runs, url } = setup();
        await post({ ...BODY, name: 'Café 世界 demo' });
        await flush();
        runs[0].resolve(new Uint8Array([1]));
        await flush();

        const link = url(1) as string;
        expect(link).to.equal(`/api/projects/7/builds/2/download/${encodeURIComponent('Café 世界 demo')}.zip`);
        expect(decodeURIComponent(link.slice(link.lastIndexOf('/') + 1))).to.equal('Café 世界 demo.zip');
        const disposition = builds.artifact(2).disposition!;
        expect(decodeURIComponent(disposition.slice("attachment;filename*=utf-8''".length))).to.equal(
            'Café 世界 demo.zip'
        );
    });

    it('sanitizes the zip name as hosted names its archive', async () => {
        const { post, runs, url } = setup();
        await post({ ...BODY, name: 'a/b?c#d' });
        await flush();
        runs[0].resolve(new Uint8Array([1]));
        await flush();
        expect(url(1)).to.equal('/api/projects/7/builds/2/download/a_b_c_d.zip');
    });

    it('filters and pages the list as hosted does', async () => {
        const { builds, post, list, runs } = setup();
        await post(BODY);
        await post(BODY);
        await post(BODY);
        await flush();
        runs[0].resolve(new Uint8Array([1]));
        await flush();

        const ids = (query: string) => list(query).result.map((b) => b.id);
        expect(ids('')).to.deep.equal([6, 4, 2]);
        expect(ids('&order=1')).to.deep.equal([2, 4, 6]);
        const page = builds.list('/api/projects/7/builds?limit=1&skip=1').body as Page;
        expect(page.result.map((b) => b.id)).to.deep.equal([4]);
        expect(page.pagination).to.deep.equal({ skip: 1, limit: 1, total: 3 });
        expect(ids('&status=complete')).to.deep.equal([2]);
        expect(ids('&status=running')).to.deep.equal([6, 4]);
        expect(ids('&type=download&format=npm&branch=main&actor=1')).to.deep.equal([6, 4, 2]);
        expect(ids('&type=publish')).to.deep.equal([]);
        expect(ids('&format=static')).to.deep.equal([]);
        expect(ids('&branch=other')).to.deep.equal([]);
        expect(ids('&actor=2')).to.deep.equal([]);
        expect(list('&type=other')).to.deep.equal({ error: 'type: unsupported value' });
        expect(builds.list('/api/projects/7/builds?actor=x')).to.deep.equal({
            status: 400,
            body: { error: 'actor: must be a number' }
        });
    });

    describe('stored builds', () => {
        it('replaces the previous complete build once a new one completes', async () => {
            const { builds, post, runs, sent, bytes, ids, saves } = setup();
            await post({ ...BODY, name: 'One' });
            await flush();
            runs[0].resolve(new Uint8Array([1]));
            await flush();
            expect(saves()).to.equal(1);

            // kept while the new one runs
            await post({ ...BODY, name: 'Two' });
            await flush();
            expect(ids()).to.deep.equal([
                [4, 'running'],
                [2, 'complete']
            ]);
            expect(bytes(2)).to.deep.equal([1]);

            runs[1].resolve(new Uint8Array([2]));
            await flush();
            expect(sent.slice(1)).to.deep.equal([
                ['build_job.delete', { build_job: { id: 2 } }],
                ['job.update', { job: { id: 3 } }]
            ]);
            expect(saves()).to.equal(2);
            expect(ids()).to.deep.equal([[4, 'complete']]);
            expect(builds.artifact(2).status).to.equal(404);
            expect(bytes(4)).to.deep.equal([2]);

            // the old job stays readable for the session, but only the stored build's is kept
            expect(builds.job(1)?.body).to.include({ status: 'complete' });
            const saved = builds.state();
            expect(saved.builds.map((b) => b.id)).to.deep.equal([4]);
            expect(saved.jobs.map((j) => j.id)).to.deep.equal([3]);
            expect(builds.files().map(([k]) => k)).to.deep.equal([-4]);
        });

        it('keeps the previous complete build when a new one fails, until the next starts', async () => {
            const { builds, post, runs, sent, bytes, ids } = setup();
            await post(BODY);
            await flush();
            runs[0].resolve(new Uint8Array([1]));
            await flush();
            await post(BODY);
            await flush();
            runs[1].reject(new ExportError('No scenes found'));
            await flush();

            expect(ids()).to.deep.equal([
                [4, 'error'],
                [2, 'complete']
            ]);
            expect(bytes(2)).to.deep.equal([1]);
            expect(builds.state().builds.map((b) => b.id)).to.deep.equal([2, 4]);
            expect(builds.files().map(([k]) => k)).to.deep.equal([-2]);

            await post(BODY);
            expect(sent.at(-1)).to.deep.equal(['build_job.delete', { build_job: { id: 4 } }]);
            expect(ids()).to.deep.equal([
                [6, 'running'],
                [2, 'complete']
            ]);
        });

        it('restores the list, jobs and zip after a reload, failing a build cut off running', async () => {
            const first = setup();
            await first.post({ ...BODY, name: 'One' });
            await flush();
            first.runs[0].resolve(new Uint8Array([1, 2, 3]));
            await flush();
            await first.post({ ...BODY, name: 'Two' });
            await flush();
            const before = first.list();
            const job = first.builds.job(1);

            const { builds, list, bytes, post, store } = setup(undefined, first.store());
            const after = list();
            expect(after.pagination).to.deep.equal(before.pagination);
            expect(after.result[1]).to.deep.equal(before.result[1]);
            expect(builds.job(1)).to.deep.equal(job);
            expect(bytes(2)).to.deep.equal([1, 2, 3]);
            expect(builds.artifact(2).disposition).to.equal("attachment;filename*=utf-8''One.zip");

            expect(after.result[0]).to.deep.equal({
                ...before.result[0],
                status: 'error',
                message: 'Could not export',
                modified_at: iso(0),
                completed_at: iso(0),
                duration_ms: null
            });
            expect(builds.job(3)?.body).to.deep.include({ status: 'error', messages: ['Could not export'] });

            // storage reads the same buffer back, so a flush finds nothing to rewrite
            const files = builds.files();
            expect(files.map(([k]) => k)).to.deep.equal([-2]);
            expect(files[0][1].zip).to.equal(builds.artifact(2).body);

            // ids carry on from the stored counter
            expect((await post(BODY)).body).to.include({ id: 5 });
            expect(store().id).to.equal(6);
        });

        it('restores nothing from storage that predates stored builds', () => {
            const { builds, list } = setup();
            builds.restore(undefined, new Map([[3, { part: {} }]]));
            expect(list().result).to.deep.equal([]);
            expect(builds.state()).to.deep.equal({ builds: [], jobs: [] });
        });

        it('drops what malformed storage holds instead of throwing', async () => {
            const first = setup();
            await first.post(BODY);
            await flush();
            first.runs[0].resolve(new Uint8Array([1]));
            await flush();
            const { saved } = first.store();
            const [build] = saved.builds;
            const bad = { ...build, id: 9, settings: undefined };
            const files = new Map<number, Record<string, unknown>>([
                [-9, { zip: 'garbage' }],
                [-build.id, { zip: 'garbage' }]
            ]);

            for (const junk of [
                { builds: 1, jobs: {} },
                { builds: [null, 3, bad], jobs: [null, 'x', ...saved.jobs] }
            ]) {
                const { builds, list } = setup();
                expect(() => builds.restore(junk as never, files)).to.not.throw();
                expect(list().result).to.deep.equal([]);
            }

            // a usable build still comes back, without its garbage zip
            const { builds, list } = setup();
            builds.restore({ builds: [bad as never, build], jobs: saved.jobs }, files);
            expect(list().result.map((b) => b.id)).to.deep.equal([build.id]);
            expect(builds.files()).to.deep.equal([]);
        });

        it('spills a zip storage had no room for, keeping it for the session only', async () => {
            const { builds, post, runs, bytes, holds } = setup();
            await post(BODY);
            await flush();
            runs[0].resolve(new Uint8Array([1]));
            await flush();

            builds.spill([2, 99]);
            expect(holds.at(-1)).to.equal(true);
            expect(bytes(2)).to.deep.equal([1]);
            expect(builds.files()).to.deep.equal([]);
            expect(builds.state()).to.deep.equal({ builds: [], jobs: [] });
        });

        it('keeps a zip with no room in memory only, reporting it held until it goes', async () => {
            const { builds, post, runs, bytes, ids, space, holds } = setup();
            await post(BODY);
            await flush();
            runs[0].resolve(new Uint8Array([1]));
            await flush();

            space.fits = false;
            await post(BODY);
            await flush();
            runs[1].resolve(new Uint8Array([2]));
            await flush();

            // it still replaces the stored one, and serves its zip for the session
            expect(ids()).to.deep.equal([[4, 'complete']]);
            expect(bytes(4)).to.deep.equal([2]);
            expect(holds.at(-1)).to.equal(true);
            expect(builds.state()).to.deep.equal({ builds: [], jobs: [] });
            expect(builds.files()).to.deep.equal([]);

            builds.remove(4);
            expect(holds.at(-1)).to.equal(false);
        });
    });
});
