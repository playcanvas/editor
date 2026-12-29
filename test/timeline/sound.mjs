/* global window */
import assert from 'node:assert/strict';

import { launchBrowser, serve } from './environment.mjs';
import { timelinePanel, replaceDocument } from './panel.mjs';
import { observe, populateSound, suspendOnStart } from './sound-fixture.mjs';

const server = await serve();
const base = server.resolvedUrls.local[0];
const requireGesture = process.argv.includes('--activation');
const browser = await launchBrowser([
    '--mute-audio',
    ...(requireGesture ? ['--autoplay-policy=document-user-activation-required'] : [])
]);
async function openLauncher(page) {
    await page.goto(base + '1');
    await page.waitForFunction(() => window['soundReport']().starts.length, null, { timeout: 12000 });
}
const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    deviceScaleFactor: process.argv.includes('--hidpi') ? 2 : 1
});
await context.addInitScript(observe);
const errors = [];
context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
const report = (page) => page.evaluate(() => window['soundReport']());
const TPS = 240000;
const audio = (time, slot, duration, options = {}) => ({
    tick: Math.round(time * TPS),

    sound: { slot, durationTick: Math.round(duration * TPS), ...options }
});

async function checkOutput(page, label) {
    await page.waitForFunction(() => window['soundReport']().starts.some((s) => s.duration === 1), null, {
        timeout: 10000
    });
    await page.waitForTimeout(410);
    const { edges, rate, starts, state, max, now } = await report(page);
    console.log(label, { edges, rate, starts, state });
    assert.equal(state, 'running');
    assert.equal(edges.length, 4);
    const onset = now - (32768 - edges[0]) / rate - starts.find((s) => s.duration === 1).time;
    console.log('pulse onset (s), peak', onset, max);
    assert.ok(Math.abs(onset - 0.05) < 0.012);
    assert.ok(Math.abs(max - 0.25) < 0.002);
    assert.equal(starts.filter((s) => s.duration === 1).length, 1);
    const pulse = starts.find((s) => s.duration === 1);
    assert.equal(pulse.offset, 0.05);
    assert.ok(Math.abs(pulse.until - pulse.time - 0.5) < 1e-6);
    for (const [i, elapsed] of [0, 0.05, 0.2, 0.25].entries()) {
        assert.ok(Math.abs(edges[i] - edges[0] - rate * elapsed) <= 2);
    }
    assert.equal(starts.filter((s) => s.duration > 90).length, 0, 'No distant reservations');
    const origin = starts.find((s) => s.duration === 1).time;
    for (const time of [1.55, 2.55, 3.55]) {
        await page.waitForFunction(
            (t) => window.editor.call('viewport:app').soundManager.context.currentTime >= t,
            origin + time
        );
        const level = (await report(page)).peak;
        console.log('BGM', time, level);
        assert.ok(level > 0.0001);
    }
    const bgm = (await report(page)).starts.filter((s) => s.duration > 90);
    assert.equal(bgm.length, 3);
    assert.ok(bgm[0].duration < bgm[1].duration && bgm[0].duration === bgm[2].duration);
    assert.ok(Math.abs(bgm[1].time - bgm[0].time - 1) < 0.017);
}

async function silent(page) {
    await page.waitForTimeout(120);
    assert.equal((await report(page)).peak, 0);
}

async function run() {
    const page = await context.newPage();
    await page.goto(base + 'editor/scene/1?disableBubbles=true');
    await page.waitForFunction(() =>
        window.editor?.api?.globals.entities?.list().some((e) => e.viewportEntity && e.get('name') === 'Box')
    );
    await populateSound(page);
    const ui = timelinePanel(page);
    await ui.toggle();
    for (const name of ['Box', 'Actor']) {
        await ui.select(name);
        await ui.click('Add instance');
    }
    if (process.argv.includes('--edit')) {
        page.setDefaultTimeout(5500);
        const { editSound } = await import('./sound-edit.mjs');
        try {
            await editSound(page, ui, context, openLauncher, report);
            assert.deepEqual(errors, []);
        } catch (error) {
            console.log('Errors', errors, await ui.panel.innerText());
            await page.screenshot({ path: 'test-results/timeline/sound-failed.png' });
            throw error;
        }
        return;
    }
    const saved = await ui.save();
    saved.data.instances[0].keys = [
        audio(0, 'pulse', 0.5, { clipInTick: 12000 }),
        audio(1, 'toneA', 1, {
            clipInTick: 10 * TPS,
            fadeInTick: 12000,
            fadeOutTick: 24000,
            pan: 0.1,
            pitch: 1,
            volume: 1,
            loop: false
        }),
        audio(2, 'toneB', 1, { clipInTick: 10 * TPS }),
        audio(3, 'toneA', 1, { clipInTick: 10 * TPS })
    ];
    saved.data.instances[1].keys = [
        { tick: 0, anim: { layer: 'Base', state: 'Run', speed: 1, clipInTick: 0, loop: true } },
        audio(4, 'effectA', 2, { loop: true }),
        audio(4.5, 'effectB', 0.4)
    ];
    const long = process.argv.includes('--long');
    if (long) {
        saved.data.instances.length = 1;
        saved.data.loop = true;
        saved.data.fps = 60;
        saved.data.endTick = TPS;
        saved.data.instances[0].keys = [
            { ...audio(0, 'pulse', 0.5), transform: { position: { x: 0 } } },
            { tick: TPS, transform: { position: { x: 1 } } }
        ];
    }
    await replaceDocument(page, saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
    assert.deepEqual(await ui.save(), saved);
    if (requireGesture) {
        for (const action of ['continue', 'pause', 'stop', 'seek']) {
            const player = await context.newPage();
            await suspendOnStart(player);
            await player.goto(base + '1');
            await player.waitForFunction(
                (tick) => {
                    const group = window.editor?.call('viewport:app')?.root.findByName('Timeline')
                        ?.script?.timelineGroup;
                    return group?.clock?.playing && group.clock.tick >= tick;
                },
                TPS * (action === 'continue' ? 1.2 : 0.1),
                { timeout: 12000 }
            );
            assert.equal(await player.getByText(/Play with sound|Play muted/).count(), 0);
            assert.equal((await report(player)).starts.length, 0);
            if (action !== 'continue')
                await player.evaluate((name) => {
                    window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup[name](0);
                }, action);
            await player.mouse.click(20, 20);
            await player.waitForFunction(
                () => window.editor.call('viewport:app').soundManager.context.state === 'running',
                null,
                { timeout: 4000 }
            );
            await player.waitForTimeout(180);
            const { starts, peak } = await report(player);
            if (action === 'continue') {
                assert.equal(starts.length, 1);
                assert.ok(starts[0].offset >= 10.19 && starts[0].offset < 11 && peak > 0);
            } else assert.equal(starts.length, 0);
            console.log('Audio unlock', action, starts);
            await player.close();
        }
        assert.deepEqual(errors, []);
    } else if (process.argv.includes('--stress')) {
        const ids = await page.evaluate(() => {
            const api = window.editor.api.globals;
            const box = api.entities.list().find((e) => e.get('name') === 'Box');
            const slots = box.get('components.sound.slots');
            return Array.from({ length: 10 }, (_, i) => {
                const entity = api.entities.create();
                entity.set('name', 'Emitter ' + i);
                entity.addComponent('sound', { positional: false, slots: structuredClone(slots) });
                return entity.get('resource_id');
            });
        });
        for (const count of [1, 5, 10]) {
            saved.data.instances = ids.slice(0, count).map((targetGuid, i) => ({
                targetGuid,
                name: 'Emitter ' + i,
                keys: [audio(0, 'toneA', 5, { volume: 0.05 })]
            }));
            await replaceDocument(page, saved);
            await ui.click('Reload');
            await ui.status('Loaded #');
            assert.deepEqual(await ui.save(), saved);
            const runner = await context.newPage();
            await openLauncher(runner);
            await runner.waitForFunction((n) => window['voices']()[0] === n, count, { timeout: 8000 });
            const stats = await runner.evaluate(async (count) => {
                const group = window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup;
                const times = [];
                const frames = [];
                const seeks = [];
                const frame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));
                group.stop();
                for (let i = 0; i < 50; i++) {
                    const start = performance.now();
                    group.play();
                    group.play();
                    await new Promise((resolve) => setTimeout(resolve, 0));
                    times.push(performance.now() - start);
                    const [sources, buffers] = window['voices']();
                    if (sources !== count || buffers !== 1) throw Error('Unexpected voices ' + [sources, buffers]);
                    const t = await frame();
                    frames.push((await frame()) - t);
                    const seek = performance.now();
                    group.seek(240000);
                    seeks.push(performance.now() - seek);
                    group.stop();
                    if (window['voices']()[0]) throw Error('Retained source');
                }
                const metrics = (values) => {
                    values.sort((a, b) => a - b);
                    return [values[24], values[47]];
                };
                return { count, prepareMs: metrics(times), frameMs: metrics(frames), seekMs: metrics(seeks) };
            }, count);
            console.log(stats);
            const total = (await report(runner)).starts.length;
            await runner.waitForTimeout(160);
            assert.equal((await report(runner)).starts.length, total);
            await runner.close();
        }
        await page.evaluate(async (data) => {
            const api = window.editor.api.globals;
            const other = api.entities.create();
            other.set('name', 'Second Timeline');
            data.ownerGuid = other.get('resource_id');
            data.instances.length = 1;
            const asset = await api.assets.createJson({ name: 'second.json', json: data, spaces: 2, preload: true });
            await other.addScript('timelineGroup', { attributes: { timeline: asset.get('id') } });
        }, saved.data);
        const clash = await context.newPage();
        const rejected = clash.waitForEvent('console', (message) =>
            message.text().includes('Sound slot already controlled')
        );
        await openLauncher(clash);
        await rejected;
        await clash.waitForFunction(() => window['voices']()[0] > 0);
        const active = await clash.evaluate(() => {
            const root = window.editor.call('viewport:app').root;
            const groups = ['Timeline', 'Second Timeline'].map((name) => root.findByName(name).script.timelineGroup);
            const owner = groups.find((g) => g.clock.playing);
            if (groups.filter((g) => g.clock.playing).length !== 1) throw Error('Duplicate ownership');
            const expected = owner.documents.length;
            owner.stop();
            groups.find((g) => g !== owner).play();
            return expected;
        });
        await clash.waitForFunction((n) => window['voices']()[0] === n, 11 - active, { timeout: 4000 });
        await clash.close();
        console.log('Competing timelines rejected and ownership transferred after stop');
        assert.deepEqual(errors, []);
    } else if (long) {
        const launcher = await context.newPage();
        await openLauncher(launcher);
        await launcher.waitForFunction(() => window['soundReport']().starts.length > 0);
        const result = await launcher.evaluate(
            () =>
                new Promise((resolve, reject) => {
                    const app = window.editor.call('viewport:app');
                    const box = app.root.findByName('Box');
                    const group = app.root.findByName('Timeline').script.timelineGroup;
                    const ctx = app.soundManager.context;
                    const samples = [];
                    let marker;
                    let last = -1;
                    const timeout = setTimeout(
                        () => reject(Error('Timed out: ' + samples.length + ' markers')),
                        195000
                    );
                    app.on('frameend', () => {
                        const x = box.getLocalPosition().x;
                        if (last !== group.clock.cycle) {
                            last = group.clock.cycle;
                            marker = undefined;
                        }
                        if (x >= 0.099 && marker === undefined) marker = ctx.currentTime;
                        if (x < 0.4 || !marker) return;
                        const { now, edges, rate, starts } = window['soundReport']();
                        if (edges.length !== 4) return;
                        samples.push((marker - now + (32768 - edges[0]) / rate) * 1000);
                        marker = null;
                        if (samples.length === 180) {
                            clearTimeout(timeout);
                            group.stop();
                            resolve({ samples, starts: starts.length });
                        }
                    });
                })
        );
        const sorted = result.samples.map(Math.abs).sort((a, b) => a - b);
        console.log(
            '180 pulse markers',
            result.starts,
            'p95 ms',
            sorted[170],
            'drift ms',
            result.samples.at(-1) - result.samples[0]
        );
        console.log('First markers (ms)', result.samples.slice(0, 10), 'median absolute difference', sorted[89]);
        assert.equal(result.starts, 180);
        assert.ok(sorted[170] <= 1000 / 60);
        assert.ok(Math.abs(result.samples.at(-1) - result.samples[0]) <= 1000 / 60);
    } else {
        await ui.seek(0);
        const snapshot = () =>
            page.evaluate(() => {
                const api = window.editor.api.globals;
                return JSON.stringify(api.entities.list().map((e) => e.json()));
            });
        const before = await snapshot();
        await ui.click('Play');
        await page.waitForTimeout(160);
        await ui.click('Pause');
        assert.equal((await report(page)).starts.length, 0, 'Ordinary Editor Play must be silent');
        await ui.seek(0);
        await page.evaluate(async () => {
            const api = window.editor.api.globals;
            window['actions'] = 0;
            api.history.on('add', () => window['actions']++);
            await window.editor.call('viewport:app').soundManager.context.suspend();
        });
        const play = () => ui.panel.getByRole('button', { name: 'Play', exact: true }).click({ modifiers: ['Alt'] });
        await play();
        await checkOutput(page, 'Editor');
        await ui.click('Pause');
        await silent(page);
        // Start an independent real SoundSlot after capturing the pulse. It must
        // keep its instance and advance across subsequent Timeline commands.
        const normal = await page.evaluateHandle(() => {
            const slot = window.editor.call('viewport:app').root.findByName('Box').sound.slot('toneB');
            const instance = slot.play();
            return { slot, instance };
        });
        await ui.seek(2.25);
        await play();
        await page.waitForTimeout(220);
        const resumed = await report(page);
        assert.ok(resumed.peak > 0);
        assert.equal(resumed.starts.filter((s) => s.duration > 120).at(-1).offset, 10.25);
        await ui.seek(4.25);
        await silent(page);
        await play();
        await page.waitForTimeout(420);
        const mixed = await report(page);
        assert.ok(mixed.peak > 0);
        assert.equal(mixed.starts.at(-2).offset, 0.25);
        assert.ok(mixed.starts.at(-1).duration < 0.5);
        await ui.toggle();
        await silent(page);
        const continuity = await normal.evaluate(({ slot, instance }) => {
            const state = [
                slot.instances.length,
                slot.instances[0] === instance,
                instance.isPlaying,
                instance.currentTime
            ];
            instance.stop();
            return state;
        });
        await normal.dispose();
        console.log('independent slot', continuity);
        assert.deepEqual(continuity.slice(0, 3), [1, true, true]);
        assert.ok(continuity[3] > 0.6);
        assert.equal(await snapshot(), before);
        assert.equal(await page.evaluate(() => window['actions']), 0);
        console.log('Editor seek, pause, resume, stop and scene isolation passed');
        const enableTimeline = (enabled) =>
            page.evaluate((value) => {
                window.editor.api.globals.entities
                    .list()
                    .find((e) => e.get('name') === 'Timeline')
                    .set('enabled', value);
            }, enabled);
        // The observer also sees the independent PlayCanvas SoundSlot used above.
        const baselineVoices = await page.evaluate(() => window['voices']()[0]);
        await ui.toggle();
        await ui.seek(1.25);
        await play();
        await page.waitForFunction((n) => window['voices']()[0] > n, baselineVoices);
        await enableTimeline(false);
        await silent(page);
        await ui.seek(2.25);
        await enableTimeline(true);
        await silent(page);
        assert.equal(await page.evaluate(() => window['voices']()[0]), baselineVoices);
        await ui.toggle();
        const player = await context.newPage();
        await openLauncher(player);
        await checkOutput(player, 'Launcher');
        const command = (action, tick = 0) =>
            player.evaluate(
                ({ action, tick }) =>
                    window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup[action](tick),
                { action, tick }
            );
        await command('pause');
        await silent(player);
        const pausedCount = (await report(player)).starts.length;
        await player.evaluate(() => {
            const group = window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup;
            for (let i = 0; i < 100; i++) group.seek(i % 2 ? 504000 : 456000);
        });
        assert.equal((await report(player)).starts.length, pausedCount);
        await command('seek', 2.25 * TPS);
        await silent(player);
        await command('play');
        await player.waitForTimeout(200);
        const replay = await report(player);
        assert.equal(replay.starts.filter((s) => s.duration > 120).at(-1).offset, 10.25);
        assert.equal(replay.state, 'running');
        assert.ok(replay.peak > 0);
        await command('pause');
        const held = await player.evaluate(
            () => window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup.clock.tick
        );
        await command('play');
        await player.waitForTimeout(130);
        const continued = await report(player);
        assert.ok(Math.abs(continued.starts.filter((s) => s.duration > 120).at(-1).offset - (8 + held / TPS)) < 1e-6);
        await command('seek', 4.25 * TPS);
        await command('play');
        await player.waitForTimeout(400);
        const fx = await report(player);
        assert.equal(fx.starts.at(-2).offset, 0.25);
        assert.ok(fx.peak > 0);
        const setEnabled = (value) =>
            player.evaluate((enabled) => {
                window.editor.call('viewport:app').root.findByName('Timeline').enabled = enabled;
            }, value);
        await setEnabled(false);
        await silent(player);
        assert.equal(await player.evaluate(() => window['voices']()[0]), 0);
        const stoppedCount = (await report(player)).starts.length;
        await setEnabled(true);
        await player.waitForFunction((n) => window['soundReport']().starts.length > n, stoppedCount);
        assert.equal((await report(player)).starts[stoppedCount].offset, 0.05);
        await command('stop');
        await silent(player);
        // Cancel a pending Play in the same task. A late unlock must never start a new source.
        const count = (await report(player)).starts.length;
        await player.evaluate(() => {
            const group = window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup;
            group.play();
            group.stop();
        });
        await silent(player);
        assert.equal((await report(player)).starts.length, count);
        assert.deepEqual(errors, []);
        console.log('Launcher seek, pause, resume and stop passed');
        const pulse = (await report(player)).starts.find((s) => s.duration === 1);
        await player.close();
        // Render the observed reservation with a known sustained test step in an isolated blank tab.
        const offline = await browser.newPage();
        const boundaries = await offline.evaluate(async (pulse) => {
            const results = [];
            for (const rate of [44100, 48000]) {
                const ctx = new window.OfflineAudioContext(1, rate, rate);
                const source = ctx.createBufferSource();
                source.buffer = ctx.createBuffer(1, rate, rate);
                source.buffer.getChannelData(0).fill(0.25, rate * 0.1);
                source.connect(ctx.destination);
                source.start(0, pulse.offset);
                source.stop(pulse.until - pulse.time);
                const data = (await ctx.startRendering()).getChannelData(0);
                results.push([rate, data.findIndex((v) => v > 0.1), data.findLastIndex((v) => v > 0.1) + 1]);
            }
            return results;
        }, pulse);
        await offline.close();
        for (const [rate, first, last] of boundaries) {
            assert.ok(Math.abs(first - rate * 0.05) <= 1 && Math.abs(last - rate * 0.5) <= 1);
        }
        console.log('Offline pulse edges', boundaries);
        await page.bringToFront();
        await ui.toggle();
        const reload = async () => {
            await replaceDocument(page, saved);
            await ui.click('Reload');
            await ui.status('Loaded #');
            assert.deepEqual(await ui.save(), saved);
        };
        saved.data.instances.length = 1;
        saved.data.endTick = 30 * TPS;
        saved.data.instances[0].keys = [
            audio(0, 'toneA', 11, { fadeOutTick: 2 * TPS }),
            audio(9, 'toneB', 21, { fadeInTick: 2 * TPS })
        ];
        await reload();
        await ui.seek(10);
        await play();
        await page.waitForTimeout(140);
        const cross = await report(page);
        assert.deepEqual(
            cross.starts.slice(-2).map((s) => s.offset),
            [10, 1]
        );
        assert.ok(cross.gains.every((g) => g > 0.25 && g < 0.75));
        assert.ok(Math.abs(cross.gains[0] + cross.gains[1] - 1) < 0.005);
        assert.ok(cross.peak > 0);
        console.log('Crossfade', cross.gains);
        await ui.click('Pause');
        const holdBgm = () =>
            page.evaluateHandle(() => {
                const app = window.editor.call('viewport:app');
                const asset = app.assets.get(app.root.findByName('Box').sound.slot('toneB').asset);
                const sound = asset.resource;
                asset.resource = null;
                asset.loading = true;
                asset.loaded = false;
                return (failed) => {
                    asset.loading = false;
                    asset.loaded = true;
                    asset.resource = sound;
                    if (failed) asset.fire('error', 'BGM load failure');
                    else asset.fire('load', asset);
                };
            });
        for (const failure of [false, true]) {
            await ui.seek(10);
            const pending = await holdBgm();
            const count = (await report(page)).starts.length;
            await play();
            await page.waitForTimeout(120);
            assert.equal(Number(await ui.panel.getByLabel('Time (s)', { exact: true }).inputValue()), 10);
            if (!failure) await ui.toggle();
            await pending.evaluate((done, error) => done(error), failure);
            await pending.dispose();
            if (failure) await ui.status('BGM load failure');
            else await ui.toggle();
            await silent(page);
            assert.equal((await report(page)).starts.length, count);
        }
        await ui.seek(10);
        await play();
        await page.waitForTimeout(200);
        assert.ok((await report(page)).peak > 0);
        await ui.click('Pause');
        console.log('BGM delayed completion, failed load and retry passed');
        saved.data.instances[0].keys = [audio(0, 'toneA', 9), audio(11, 'toneB', 19)];
        await reload();
        await ui.seek(10);
        const gapCount = (await report(page)).starts.length;
        await play();
        await page.waitForTimeout(300);
        await silent(page);
        assert.equal((await report(page)).starts.length, gapCount);
        await page.waitForTimeout(780);
        assert.equal((await report(page)).starts.length, gapCount + 1);
        await ui.click('Pause');
        if (process.argv.includes('--bgm')) {
            saved.data.loop = true;
            saved.data.instances[0].keys = [audio(0, 'toneA', 10), audio(10, 'toneB', 10), audio(20, 'toneA', 10)];
            await reload();
            const bgmPage = await context.newPage();
            await openLauncher(bgmPage);
            await bgmPage.waitForFunction(() => window['soundReport']().starts.length >= 4, null, {
                timeout: 45000,
                polling: 200
            });
            const { starts } = await report(bgmPage);
            assert.equal(starts.length, 4);
            assert.deepEqual(
                starts.map((s) => s.duration > 120),
                [false, true, false, false]
            );
            for (const [i, s] of starts.entries()) {
                assert.equal(s.offset, 0);
                assert.ok(Math.abs(s.time - starts[0].time - i * 10) < 0.017);
            }
            console.log('30s BGM loop', starts);
            await bgmPage.close();
            saved.data.loop = false;
        }
        await page.evaluate(() => {
            const entities = window.editor.api.globals.entities.list();
            entities.find((e) => e.get('name') === 'Box').set('components.sound.positional', true);
            const camera = entities.find((e) => e.get('name') === 'Camera');
            if (!camera.get('components.audiolistener')) camera.addComponent('audiolistener');
        });
        saved.data.instances[0].keys = [
            { ...audio(0, 'toneA', 4, { clipInTick: 10 * TPS }), transform: { enabled: true, position: { x: 0 } } },
            { tick: TPS, transform: { enabled: false } },
            { tick: 2 * TPS, transform: { enabled: true, position: { x: 2 } } }
        ];
        await reload();
        await ui.seek(0);
        const listener = () =>
            page.evaluate(() => {
                const l = window.editor.call('viewport:app').soundManager.context.listener;
                return [
                    l.positionX.value,
                    l.positionY.value,
                    l.positionZ.value,
                    l.forwardX.value,
                    l.forwardY.value,
                    l.forwardZ.value
                ];
            });
        const beforeListener = await listener();
        await play();
        await page.waitForTimeout(380);
        const spatial = await report(page);
        console.log('Editor 3D', spatial.spatial, spatial.peak);
        assert.ok(spatial.spatial.length && spatial.peak > 0);
        assert.deepEqual(await listener(), beforeListener);
        await page.waitForTimeout(900);
        await silent(page);
        await page.waitForTimeout(950);
        const enabled = await report(page);
        assert.ok(enabled.peak > 0);
        assert.equal(enabled.starts.at(-1).offset, 12);
        assert.notDeepEqual(spatial.spatial.at(-1), enabled.spatial.at(-1));
        await ui.click('Pause');
        const launch3d = await context.newPage();
        await openLauncher(launch3d);
        await launch3d.waitForFunction(() => window['soundReport']().spatial.length > 0, null, { timeout: 8000 });
        await launch3d.waitForTimeout(320);
        const world = await report(launch3d);
        console.log('Launcher 3D', world.spatial, world.peak);
        assert.ok(world.spatial[0][0] > 0 && world.peak > 0);
        await launch3d.evaluate(() => window.editor.call('viewport:app').soundManager.context.suspend());
        await launch3d.waitForTimeout(180);
        assert.equal((await report(launch3d)).starts.length, world.starts.length);
        assert.equal(
            await launch3d.evaluate(
                () => window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup.clock.playing
            ),
            true
        );
        await launch3d.close();
        await page.bringToFront();
        await ui.seek(0);
        await play();
        await page.waitForTimeout(200);
        assert.ok((await report(page)).peak > 0);
        const rename = (name) =>
            page.evaluate(
                (value) =>
                    window.editor.api.globals.entities
                        .list()
                        .find((e) => e.get('name') === 'Box')
                        .set('components.sound.slots.1.name', value),
                name
            );
        await rename('renamed');
        await silent(page);
        await play();
        await ui.status('Check Sound slot');
        await silent(page);
        await rename('toneA');
        await ui.seek(0);
        await play();
        await page.waitForTimeout(230);
        assert.ok((await report(page)).peak > 0);
        await ui.click('Pause');
        console.log('Sound slot rename, rejection and reassignment passed');
        assert.deepEqual(errors, []);
        console.log('3D, enabled intervals, context interruption and silent continuation passed');
    }
}

try {
    await run();
} finally {
    await browser.close();
    await server.close();
}
