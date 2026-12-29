/* global window, requestAnimationFrame, document, HTMLElement */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';

import { addActor } from './actor.mjs';
import { launchBrowser, serve } from './environment.mjs';
import { loadSparseTracks, replaceDocument, timelinePanel } from './panel.mjs';

const out = 'test-results/timeline/';
await mkdir(out, { recursive: true });
const server = await serve();
const base = server.resolvedUrls.local[0];
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const errors = [];
async function open(url) {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (m) => {
        if (m.type() === 'error') {
            errors.push(m.text().slice(0, 160));
            console.error(errors.at(-1));
        }
    });
    await page.goto(base + url);
    return page;
}

async function measure(count) {
    const player = await open('1');
    await player.waitForFunction((count) => {
        const root = window.editor?.call('viewport:app')?.root;
        const group = root?.findByName('Timeline')?.script?.timelineGroup;
        return (
            group?.clock?.playing &&
            group.clock.tick > 0 &&
            root.findComponents('render').filter((r) => r.meshInstances[0]?.skinInstance?.bones.length === 23)
                .length ===
                9 * count
        );
    }, count);
    const cdp = await context.newCDPSession(player);
    async function heap() {
        await cdp.send('HeapProfiler.collectGarbage');
        return Math.round(((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576) * 100) / 100;
    }
    const heapActiveMiB = await heap();
    const stats = await player.evaluate(async (count) => {
        const app = window.editor.call('viewport:app');
        const root = app.root;
        const group = root.findByName('Timeline').script.timelineGroup;
        const chars = Array.from({ length: count }, (_, i) => root.findByName(i ? 'Actor' + i : 'Actor'));
        const systems = () => Object.keys(app.systems.anim.store).length;
        const active = systems();
        group.stop();
        const stopped = systems();
        const prepare = [];
        for (let i = 0; i < 7; i++) {
            const t = performance.now();
            group.play();
            prepare.push(performance.now() - t);
            group.stop();
        }
        const seek = [];
        group.seek(0);
        if (
            chars.length > 1 &&
            chars[0].findByName('hips').getLocalPosition().equals(chars[1].findByName('hips').getLocalPosition())
        )
            throw Error('Shared clip offsets not applied');
        for (let i = 0; i < 20; i++) {
            const t = performance.now();
            for (let n = 0; n < 10; n++) group.seek((((10 * i + n) * 37) % 180) * 8000);
            seek.push((performance.now() - t) / 10);
        }
        group.seek(0);
        group.play();
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        let last = await frame();
        const frames = [];
        for (let i = 0; i < 90; i++) {
            const now = await frame();
            frames.push(now - last);
            last = now;
        }
        if (!group.clock.playing) throw Error('Unexpected playback stop');
        group.stop();
        const summary = (values) => {
            values.sort((a, b) => a - b);
            const percentile = (q) => Math.round(values[Math.ceil(values.length * q) - 1] * 1000) / 1000;
            return { median: percentile(0.5), p95: percentile(0.95) };
        };
        return { count, active, stopped, prepareMs: summary(prepare), seekMs: summary(seek), frameMs: summary(frames) };
    }, count);
    assert.equal(stats.active - stats.stopped, count * 2);
    if (count === 10 && process.argv.includes('--stress')) {
        // Sample a full hour at 30 fps in batches without waiting an hour for display refreshes.
        const stress = await player.evaluate(async () => {
            const app = window.editor.call('viewport:app');
            const group = app.root.findByName('Timeline').script.timelineGroup;
            const hips = app.root.findByName('Actor').findByName('hips');
            const begin = performance.now();
            group.seek(0);
            const original = hips.getLocalPosition().clone();
            const steps = 3600 * 30;
            for (let i = 1; i <= steps; i++) {
                group.seek((i % 180) * 8000);
                if (i % 180 === 0 && !original.equals(hips.getLocalPosition())) throw Error('Pose drift');
                if (i % 1800 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
            }
            if (!group.player || !group.instances.length) throw Error('Playback interrupted');
            group.stop();
            return {
                steps,
                elapsedMs: Math.round(performance.now() - begin),
                remaining: Object.keys(app.systems.anim.store).length
            };
        });
        assert.equal(stress.remaining, stats.stopped);
        console.log('Stress', JSON.stringify(stress));
        await writeFile(out + 'stress.json', JSON.stringify(stress));
    }
    const heapStoppedMiB = await heap();
    await player.close();
    return { ...stats, heapActiveMiB, heapStoppedMiB };
}

try {
    const page = await open('editor/scene/1?disableBubbles=true');
    await page.waitForFunction(() => window.editor?.api?.globals.entities.list().some((e) => e.viewportEntity));
    const first = await addActor(page);
    const ids = [first];
    const ui = timelinePanel(page);
    const anim = (state) => ({ state, layer: 'Base', speed: 1, loop: true, clipInTick: 0 });
    const keys = [
        { tick: 0, transform: { rotation: { y: 0 } }, anim: anim('Walk') },
        { tick: 720000, transform: { rotation: { y: 720 } }, anim: anim('Run') }
    ];
    const fixture = await loadSparseTracks(page, ['Actor'], keys);
    const results = [];
    for (const count of [1, 5, 10]) {
        while (ids.length < count) {
            const id = await page.evaluate(
                async ({ first, i }) => {
                    const api = window.editor.api.globals;
                    const asset = api.assets
                        .list()
                        .find((a) => a.get('name') === 'Actor' && a.get('type') === 'template');
                    const [copy] = await api.assets.instantiateTemplates([asset], api.entities.root);
                    copy.set('name', 'Actor' + i);
                    copy.set('position', [(i % 5) - 2, 0, -1 - Math.floor(i / 5)]);
                    const source = api.entities.get(first);
                    copy.addComponent('anim', {
                        activate: false,
                        stateGraphAsset: source.get('components.anim.stateGraphAsset'),
                        animationAssets: source.get('components.anim.animationAssets')
                    });
                    return copy.get('resource_id');
                },
                { first, i: ids.length }
            );
            ids.push(id);
        }
        await page.waitForFunction(
            (ids) =>
                ids.every((id) =>
                    window.editor.api.globals.entities.get(id).viewportEntity.anim?.baseLayer?.states.includes('Walk')
                ),
            ids
        );
        fixture.data.loop = true;
        fixture.data.instances = ids.map((targetGuid, i) => ({
            targetGuid,
            rotationBase: fixture.data.instances[0].rotationBase,
            keys: keys.map((k) => ({ ...k, anim: { ...k.anim, clipInTick: i * 8000 } }))
        }));
        await replaceDocument(page, fixture);
        await ui.click('Reload');
        await ui.status('Loaded #');
        assert.deepEqual((await ui.save()).data, fixture.data);
        const result = await measure(count);
        console.log(JSON.stringify(result));
        results.push(result);
    }
    await ui.toggle();
    const cleanup = await page.evaluate((ids) => {
        const app = window.editor.call('viewport:app');
        const api = window.editor.api.globals;
        const header = document.querySelector('#layout-timeline .pcui-panel-header');
        if (!(header instanceof HTMLElement)) throw Error('Timeline header not found');
        const listeners = (obj) =>
            Array.from(obj._callbacks.values()).reduce((n, callbacks) => n + callbacks.length, 0);
        const registry = () => ({
            anim: Object.keys(app.systems.anim.store).length,
            entities: Object.keys(app._entityIndex).length,
            assets: app.assets.list().reduce((n, a) => n + listeners(a), 0),
            nodes: ids.reduce(
                (n, id) =>
                    n +
                    api.entities
                        .get(id)
                        .viewportEntity.find(() => true)
                        .reduce((sum, e) => sum + listeners(e), 0),
                0
            ),
            observers: api.entities
                .list()
                .reduce((n, e) => n + Object.values(e.observer._events).reduce((sum, list) => sum + list.length, 0), 0)
        });
        const before = registry();
        for (let i = 0; i < 50; i++) {
            header.click();
            if (Object.keys(app.systems.anim.store).length !== before.anim + 2 * ids.length)
                throw Error('Incomplete preview at cycle ' + i);
            header.click();
        }
        return { before, after: registry() };
    }, ids);
    console.log(JSON.stringify(cleanup));
    assert.deepEqual(cleanup.before, cleanup.after);
    assert.deepEqual(errors, []);
    await writeFile(
        out + 'performance.json',
        JSON.stringify({ browser: browser.version(), results, cleanup }, null, 2)
    );
} finally {
    await browser.close();
    await server.close();
}
