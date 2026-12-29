/* global window */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { authorCurves, graphSamples } from './graph-distribution.mjs';
import { timelinePanel, readAsset, replaceDocument } from './panel.mjs';
import { observe, populateSound, suspendOnStart } from './sound-fixture.mjs';

const T = 240000;
const clip = (slot, seconds, options = {}) => ({ slot, durationTick: Math.round(seconds * T), ...options });
const key = (at, sound, extra = {}) => ({
    tick: at * T,

    ...(sound ? { sound } : {}),
    ...extra
});
const motion = (state) => ({ layer: 'Base', state, speed: 1, clipInTick: 0, loop: true });

async function create(page) {
    await populateSound(page);
    const emitters = await page.evaluate(() => {
        const api = window.editor.api.globals;
        const entities = api.entities.list();
        const find = (name) => entities.find((e) => e.get('name') === name);
        const box = find('Box');
        box.set('name', 'BGM');
        box.set('components.render.enabled', false);
        const camera = find('Camera');
        if (!camera.get('components.audiolistener')) camera.addComponent('audiolistener');
        const actor = find('Actor');
        actor.set('components.sound.positional', true);
        const source = actor.get('components.sound.slots.0');
        return Array.from({ length: 9 }, (_, i) => {
            const e = api.entities.create();
            const name = 'Emitter ' + (i + 2);
            e.set('name', name);
            e.addComponent('sound', { positional: false, slots: { 0: structuredClone(source) } });
            return { name, targetGuid: e.get('resource_id') };
        });
    });
    const ui = timelinePanel(page);
    await ui.toggle();
    for (const name of ['BGM', 'Actor']) {
        await ui.select(name);
        await ui.click('Add instance');
    }
    const saved = await ui.save();
    const data = saved.data;
    Object.assign(data, { endTick: 30 * T, fps: 60, loop: true });
    data.instances[0].keys = [
        key(0, clip('pulse', 0.5, { clipInTick: 12000 })),
        key(1, clip('toneA', 10, { clipInTick: 10 * T, fadeOutTick: 2 * T })),
        key(9, clip('toneB', 11, { clipInTick: 10 * T, fadeInTick: 2 * T })),
        key(20, clip('toneA', 10, { clipInTick: 10 * T, pan: 0.2 }))
    ];
    data.instances[1].keys = [
        key(0, undefined, { anim: motion('Walk'), transform: { position: { x: 0 } } }),
        key(1, clip('effectA', 4, { loop: true, volume: 0.5 }), {
            anim: motion('Run'),
            transform: {
                position: { x: -1, y: 0, z: 0 },
                curves: { position: { x: { out: { weight: 0.125, slope: 0 } } } }
            }
        }),
        key(2, clip('effectB', 0.408)),
        key(4, clip('effectB', 0.408)),
        key(5, undefined, {
            anim: motion('Walk'),
            transform: {
                position: { x: 1, y: 0.5, z: 1 },
                curves: { position: { x: { in: { weight: 0.375, slope: 0 } } } }
            }
        }),
        key(24, clip('effectA', 3, { loop: true, volume: 0.05 }), { anim: motion('Run') })
    ];
    for (const [i, emitter] of emitters.entries())
        data.instances.push({
            ...emitter,
            keys: [key(i < 4 ? 22 : 24, clip('effectA', i < 4 ? 5 : 3, { loop: true, volume: 0.05 }))]
        });
    // Add another effect to the actor in the five-emitter interval.
    data.instances[1].keys.splice(-1, 0, key(22, clip('effectA', 2, { loop: true, volume: 0.05 })));
    await replaceDocument(page, saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
    await authorCurves(page, saved);
    return data;
}

const report = (page) => page.evaluate(() => window['soundReport']());
async function pulse(page, label) {
    await page.waitForFunction(() => window['soundReport']().starts.some((s) => s.duration === 1), null, {
        timeout: 12000
    });
    await page.waitForTimeout(400);
    const { starts, edges, max, rate, now } = await report(page);
    const start = starts.find((s) => s.duration === 1);
    const onset = now - (32768 - edges[0]) / rate - start.time;
    console.log(label, 'pulse', onset, max, edges);
    assert.equal(edges.length, 4);
    assert.ok(Math.abs(onset - 0.05) < 0.012 && Math.abs(max - 0.25) < 0.002);
    assert.deepEqual(
        edges.map((x) => x - edges[0]),
        [0, 0.05, 0.2, 0.25].map((x) => Math.round(rate * x))
    );
}
async function mix(page, label) {
    await page.waitForFunction(() => window['voices']()[0] === 2, null, { timeout: 6000 });
    await page.waitForTimeout(180);
    const result = await page.evaluate(() => window['mixError']());
    console.log(label, 'mix', result);
    assert.equal(result.voices, 2);
    assert.ok(result.energy > 0 && result.relative < 0.01);
}

async function editorCheck(page, data, label) {
    const ui = timelinePanel(page);
    assert.deepEqual((await readAsset(page)).data, data);
    if (!(await ui.panel.getByLabel('Time (s)', { exact: true }).isVisible())) await ui.toggle();
    if (!(await ui.panel.locator('.tl-track').count())) await ui.select('Timeline');
    await ui.panel.locator('.tl-track').first().waitFor();
    const poses = await graphSamples(page, label, true);
    await ui.panel.locator('.tl-expand').first().click();
    const strip = ui.panel.locator('.tl-sounds').first();
    await strip.waitFor();
    await ui.seek(0);
    await ui.click('Audio preview');
    await ui.click('Play');
    await pulse(page, label);
    await ui.click('Pause');
    await ui.seek(10);
    await ui.click('Play');
    await mix(page, label);
    await ui.click('Pause');
    assert.ok(
        await strip.evaluate((c) => {
            const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            return data.some((v, i) => i % 4 === 0 && v === 119 && data[i + 1] === 203 && data[i + 2] === 188);
        })
    );
    await ui.seek(0);
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => window['voices']()), [0, 0]);
    return poses;
}

async function sceneChange(page) {
    const ui = timelinePanel(page);
    const id = await page.evaluate(async () => {
        const other = await new Promise((resolve, reject) =>
            window.editor.call('scenes:new', 'Empty', resolve, reject)
        );
        return other.uniqueId;
    });
    await ui.seek(10);
    await ui.click('Play');
    await mix(page, 'before scene switch');
    await page.evaluate(
        (id) =>
            new Promise((resolve) => {
                window.editor.once('entities:load', () => resolve(true));
                window.editor.call('scene:load', id);
            }),
        id
    );
    await page.waitForTimeout(250);
    assert.deepEqual(await page.evaluate(() => window['voices']()), [0, 0]);
    assert.equal((await report(page)).peak, 0);
    console.log('Scene change released audio');
}

export async function distributeSound({
    openEditor,
    download,
    importProject,
    standalone,
    base,
    monitor,
    out,
    errors,
    recheck
}) {
    const metrics = [];
    async function verify(page, url, deployed = false) {
        const label = deployed ? 'Standalone' : 'Launcher';
        monitor(page);
        await page.addInitScript(observe);
        await page.goto(url);
        if (deployed) assert.equal(await page.evaluate(() => !!window.editor), false);
        await pulse(page, label);
        if (deployed) {
            // Let the exported clock run unassisted through a complete traversal.
            const initial = (await report(page)).starts[0].time;
            for (const [seconds, voices] of [
                [2.15, 3],
                [10, 2],
                [22.5, 6],
                [25, 11],
                [30.38, 1]
            ]) {
                await page.waitForFunction(
                    (t) => window.pc.Application.getApplication().soundManager.context.currentTime >= t,
                    initial + seconds
                );
                const active = await page.evaluate(() => window['voices']()[0]);
                assert.equal(active, voices);
                if (seconds === 10) await mix(page, 'Continuous crossfade');
                if (seconds === 25) assert.ok((await report(page)).peak > 0);
            }
            // The analyser also holds the previous lap's BGM. Only count new pulse edges.
            const { starts, edges, rate, now } = await page.evaluate((t) => window['soundReport'](t), initial + 30.02);
            const pulses = starts.filter((s) => s.duration === 1);
            assert.equal(pulses.length, 2);
            const drift = now - (32768 - edges[0]) / rate - initial - 30.05;
            console.log('Standalone 30s loop: starts, drift (ms)', starts.length, drift * 1000);
            assert.equal(starts.length, 19);
            assert.equal(edges.length, 4);
            assert.ok(Math.abs(drift) <= 1 / 60);
            await page.evaluate(() => window.pc.Application.getApplication().soundManager.context.suspend());
            await page.waitForFunction(() => window['voices']()[0] === 0);
            assert.deepEqual(await page.evaluate(() => window['voices']()), [0, 0]);
            await page.evaluate(() => window.pc.Application.getApplication().soundManager.context.resume());
            await page.waitForFunction(
                () =>
                    window.pc.Application.getApplication().soundManager.context.state === 'running' &&
                    window['voices']()[0] > 0
            );
        }
        const poses = await graphSamples(page, label);
        const state = await page.evaluate(() => {
            const app = window.editor?.call('viewport:app') ?? window.pc.Application.getApplication();
            const group = app.root.findByName('Timeline').script.timelineGroup;
            const bindings = group.documents.flatMap((doc) =>
                doc.keys.flatMap((k) =>
                    (k.sound ? [k.sound] : []).map((clip) => {
                        const target = app.root.findByGuid(doc.targetGuid);
                        const asset = app.assets.get(target.sound.slot(clip.slot).asset);
                        if (asset.type !== 'audio' || !asset.resource?.buffer || !asset.name.startsWith(clip.slot))
                            throw Error('Invalid binding ' + clip.slot);
                        return [target.name, clip.slot, asset.resource.buffer.length];
                    })
                )
            );
            group.pause();
            const n = window['soundReport']().starts.length;
            for (let i = 0; i < 100; i++) group.seek((i % 2 ? 9.9 : 10.1) * 240000);
            if (window['soundReport']().starts.length !== n) throw Error('Seek emitted audio');
            group.seek(2400000);
            group.play();
            group.play();
            return bindings;
        });
        await mix(page, label);
        const stats = await page.evaluate(async () => {
            const app = window.editor?.call('viewport:app') ?? window.pc.Application.getApplication();
            const group = app.root.findByName('Timeline').script.timelineGroup;
            const actor = app.root.findByName('Actor');
            const active = [];
            const frame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));
            for (let i = 0; i < 50; i++) {
                const time = [1.2, 22.2, 24.2, 2.1, 20.2][i % 5];
                group.seek(Math.round(time * 240000));
                const before = performance.now();
                group.play();
                await new Promise((resolve) => setTimeout(resolve, 0));
                const ready = performance.now() - before;
                const stamp = await frame();
                const delta = (await frame()) - stamp;
                const [nodes, buffers] = window['voices']();
                active.push({ time, nodes, buffers, ready, delta, x: actor.getLocalPosition().x });
                group.stop();
                if (window['voices']()[0]) throw Error('Retained voices');
            }
            return active;
        });
        for (const [i, s] of stats.entries()) {
            assert.equal(s.nodes, [2, 6, 11, 3, 1][i % 5]);
            assert.equal(s.buffers, [2, 2, 2, 3, 1][i % 5]);
        }
        assert.notEqual(stats[0].x, stats[3].x);
        const tail = await report(page);
        assert.ok(tail.spatial.length > 0);
        await page.waitForTimeout(170);
        assert.equal((await report(page)).starts.length, tail.starts.length);
        assert.equal((await report(page)).peak, 0);
        metrics.push({ label, stats });
        console.log(label, 'resolved', state.length, 'bindings; 50 cycles passed');
        if (deployed) {
            await suspendOnStart(page);
            await page.reload();
            await page.waitForFunction(() => {
                const app = window.editor?.call('viewport:app') ?? window.pc?.Application.getApplication();
                return app?.root.findByName('Timeline')?.script?.timelineGroup?.clock?.tick > 144000;
            });
            assert.equal((await report(page)).starts.length, 0);
            await page.mouse.click(20, 20);
            await page.waitForFunction(() => window['voices']()[0] > 0, null, { timeout: 5000 });
            assert.ok((await report(page)).starts.every((s) => s.duration !== 1));
            console.log('Standalone resumed after click without replaying the pulse');
        }
        await page.close();
        return { state, poses };
    }
    if (recheck) {
        const prior = JSON.parse(await readFile(out + 'sound-distribution.json', 'utf8'));
        assert.deepEqual(await recheck(verify), prior.reference);
        assert.deepEqual(errors, []);
        await writeFile(out + 'sound-standalone.json', JSON.stringify(metrics, null, 2));
        return;
    }
    const page = await openEditor();
    await page.evaluate(observe);
    const data = await create(page);
    const preview = await editorCheck(page, data, 'Editor');
    const reference = await verify(await page.context().newPage(), base + '1');
    assert.deepEqual(reference.poses, preview);
    const zip = await download(page, false);
    const archive = out + 'sound-project.zip';
    await writeFile(archive, zip);
    console.log('Exported', zip.length);
    await sceneChange(page);
    await page.context().close();
    const fresh = await openEditor();
    await fresh.addInitScript(observe);
    await importProject(fresh, await readFile(archive));
    assert.deepEqual(await editorCheck(fresh, data, 'Reimport'), preview);
    assert.deepEqual(await verify(await fresh.context().newPage(), base + '1'), reference);
    const npm = await download(fresh, true);
    await writeFile(out + 'sound-npm.zip', npm);
    await fresh.context().close();
    assert.deepEqual(await standalone(npm, verify), reference);
    assert.deepEqual(errors, []);
    await writeFile(out + 'sound-distribution.json', JSON.stringify({ reference, metrics }, null, 2));
}
