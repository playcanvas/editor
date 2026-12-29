/* global window, FileReader */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

import { unzipSync } from 'fflate';
import { build } from 'vite';

import { addActor } from './actor.mjs';
import { launchBrowser, serve } from './environment.mjs';
import { loadSparseTracks, readAsset, replaceDocument, timelinePanel } from './panel.mjs';

const out = 'test-results/timeline/';
await mkdir(out, { recursive: true });
const browser = await launchBrowser(['--mute-audio']);
const server = await serve();
const base = server.resolvedUrls.local[0];
const errors = [];
function monitor(page) {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
        if (m.type() === 'error') {
            console.error(m.text().slice(0, 200));
            errors.push(m.text().slice(0, 200));
        }
    });
}
async function openEditor() {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    monitor(page);
    await page.goto(base + 'editor/scene/1?disableBubbles=true');
    await page.waitForFunction(() => window.editor?.api?.globals.entities.list().some((e) => e.viewportEntity));
    return page;
}

async function download(page, npm) {
    const data = await page.evaluate(async (npm) => {
        const e = window.editor,
            api = e.api.globals;
        await new Promise((done) => api.realtime.scenes.current.whenNothingPending(done));
        const project = window.config.project.id;
        const job = npm
            ? await api.rest.apps
                  .appDownload({
                      project_id: project,
                      branch_id: window.config.self.branch.id,
                      name: 'Actor Timeline',
                      scenes: [1],
                      format: 'npm',
                      engine_version: '2.24.4'
                  })
                  .promisify()
            : await new Promise((resolve, reject) => e.call('projects:export', project, undefined, resolve, reject));
        for (let i = 0; i < 300; i++) {
            const result = await e.call('projects:getJobStatus', job.id);
            if (result.status === 'error') throw Error(JSON.stringify(result.messages));
            if (result.status === 'complete') {
                const res = await api.transport.fetch(npm ? result.data.download_url : result.data.url);
                if (!res.ok) throw Error('Download failed ' + res.status);
                const blob = await res.blob();
                return new Promise((resolve) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result).split(',')[1]);
                    reader.readAsDataURL(blob);
                });
            }
            await new Promise((done) => setTimeout(done, 100));
        }
        throw Error('Download timeout');
    }, npm);
    return Buffer.from(data, 'base64');
}

async function importProject(page, zip) {
    await page.evaluate(async (data) => {
        const e = window.editor;
        const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'Actor.zip', {
            type: 'application/zip'
        });
        const upload = await e.call('projects:uploadExport', file, () => undefined);
        const job = await e.call('projects:importNew', upload.s3Key, window.config.self.id);
        const result = await e.call('projects:getJobStatus', job.id);
        if (result.status !== 'complete') throw Error(JSON.stringify(result.messages));
        const response = await e.call('projects:openStaged', result.data.project_id);
        if (!response.ok) throw Error('Open failed');
    }, zip.toString('base64'));
    await page.waitForFunction(() =>
        window.editor?.api?.globals.entities.list().some((e) => e.viewportEntity && e.get('name') === 'Timeline')
    );
}

const ticks = [0, 120000, 240000, 480000, 504000, 960000, 1200000, 1440000, 1680000, 1920000, 504000];
async function sample(page, url, standalone = false) {
    monitor(page);
    await page.goto(url);
    await page.waitForFunction(
        () => {
            const app = window.editor?.call('viewport:app') ?? window['pc']?.Application.getApplication();
            const group = app?.root.findByName('Timeline')?.script?.timelineGroup;
            return (
                group?.clock?.tick > 0 &&
                group.clock.playing &&
                app.root
                    .findByName('Actor')
                    .findComponents('render')
                    .some((r) => r.meshInstances[0]?.skinInstance)
            );
        },
        null,
        { timeout: 15000 }
    );
    const samples = await page.evaluate(
        ({ ticks, standalone }) => {
            if (standalone && window.editor) throw Error('Unexpected Editor');
            const app = window.editor?.call('viewport:app') ?? window['pc'].Application.getApplication();
            const root = app.root;
            const group = root.findByName('Timeline').script.timelineGroup;
            const actor = root.findByName('Actor');
            const bones = actor.findComponents('render').find((r) => r.meshInstances[0]?.skinInstance).meshInstances[0]
                .skinInstance.bones;
            if (bones.length !== 23 || root.findByName('Clips')) throw Error('Unexpected skeleton');
            return ticks.map((tick) => {
                group.seek(tick);
                return {
                    enabled: actor.enabled,
                    x: actor.getLocalPosition().x,
                    pose: bones.flatMap((b) => [
                        ...b.getLocalPosition().toArray(),
                        ...b.getLocalRotation().toArray(),
                        ...b.getLocalScale().toArray(),
                        ...b.getPosition().toArray()
                    ])
                };
            });
        },
        { ticks, standalone }
    );
    assert.deepEqual(
        samples.map((s) => s.enabled),
        [false, false, true, true, true, false, false, true, true, true, true]
    );
    assert.equal(samples[3].x, -1);
    assert.equal(samples[7].x, 1);
    assert.notDeepEqual(samples[3].pose, samples[4].pose);
    assert.deepEqual(samples.at(-1), samples[4]);
    await page.screenshot({ path: out + (standalone ? 'standalone' : 'launcher') + '.png' });
    await page.close();
    return samples;
}

async function standalone(zip, verify = sample) {
    const root = await mkdtemp(resolve(out, 'standalone-'));
    console.log('Building', root);
    for (const [name, contents] of Object.entries(unzipSync(zip))) {
        if (name.endsWith('/')) continue;
        const path = resolve(root, name);
        assert.ok(path.startsWith(root + sep));
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, contents, { flag: 'wx' });
    }
    await build({ root, logLevel: 'error' });
    return verifyBuild(root, verify);
}

async function verifyBuild(root, verify = sample) {
    const web = await serve(root);
    try {
        const context = await browser.newContext();
        const app = await context.newPage();
        const url = web.resolvedUrls.local[0];
        await app.route(/^https?:/, (route) => {
            const request = route.request().url();
            if (request.startsWith(url)) return route.continue();
            errors.push(request);
            return route.abort();
        });
        app.on('response', (r) => {
            if (r.status() >= 400) errors.push(r.url());
        });
        return await verify(app, url, true);
    } finally {
        await web.close();
    }
}

async function roundTrip() {
    const archive = out + 'actor-project.zip';
    const page = await openEditor();
    await addActor(page);
    await page.evaluate(() =>
        window.editor.api.globals.entities
            .list()
            .find((e) => e.get('name') === 'Box')
            .set('enabled', false)
    );
    const motion = (state, speed, clipInTick, loop) => ({ layer: 'Base', state, speed, clipInTick, loop });
    const keys = [
        { tick: 240000, transform: { enabled: true, position: { x: -1 } } },
        { tick: 480000, transform: { position: { x: -1 } }, anim: motion('Walk', 0.5, 24000, true) },
        { tick: 960000, transform: { enabled: false, position: { x: 0 }, rotation: { y: 720 } } },
        { tick: 1440000, transform: { enabled: true, position: { x: 1 } }, anim: motion('Run', 2, 0, false) }
    ];
    const saved = await loadSparseTracks(page, ['Actor'], keys);
    Object.assign(saved.data, { endTick: 1920000, loop: true });
    await replaceDocument(page, saved);
    const ui = timelinePanel(page);
    await ui.click('Reload');
    await ui.status('Loaded #');
    const end = ui.panel.getByLabel('End (s)', { exact: true });
    await end.fill('9');
    await end.press('Enter');
    await page.evaluate(() => window.editor.api.globals.history.undo());
    assert.deepEqual(await ui.save(), saved);
    const reference = await sample(await page.context().newPage(), base + '1');
    const zip = await download(page, false);
    await writeFile(archive, zip);
    console.log('Exported', zip.length);
    await page.context().close();
    const fresh = await openEditor();
    await importProject(fresh, await readFile(archive));
    assert.deepEqual((await readAsset(fresh)).data, saved.data);
    assert.deepEqual(await sample(await fresh.context().newPage(), base + '1'), reference);
    console.log('Reimport passed');
    const npm = await download(fresh, true);
    await writeFile(out + 'actor-npm.zip', npm);
    await fresh.context().close();
    await server.close();
    const deployed = await standalone(npm);
    assert.deepEqual(deployed, reference);
    assert.deepEqual(errors, []);
    await writeFile(out + 'distribution.json', JSON.stringify({ ticks, reference, deployed, errors }));
}

try {
    const verify = process.argv.indexOf('--verify-built');
    if (process.argv.includes('--sound')) {
        const { distributeSound } = await import('./sound-distribution.mjs');
        await distributeSound({
            openEditor,
            download,
            importProject,
            standalone,
            base,
            monitor,
            out,
            errors,
            recheck: verify === -1 ? undefined : (test) => verifyBuild(resolve(process.argv[verify + 1]), test)
        });
    } else if (verify === -1) {
        await roundTrip();
    } else {
        await server.close();
        const report = JSON.parse(await readFile(out + 'distribution.json', 'utf8'));
        assert.deepEqual(report.ticks, ticks);
        assert.deepEqual(await verifyBuild(resolve(process.argv[verify + 1])), report.reference);
        assert.deepEqual(errors, []);
    }
    console.log('Standalone passed');
} finally {
    await browser.close();
    if (server.httpServer.listening) await server.close();
}
