/* global window, requestAnimationFrame */
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';

import { generatedScript } from '../../src/editor/timeline/runtime-script.ts';

import { addActor } from './actor.mjs';
import { testAnimEditing } from './anim-edit.mjs';
import { launchBrowser, serve } from './environment.mjs';
import { loadSparseTracks, readAsset, replaceDocument, timelinePanel } from './panel.mjs';

const out = 'test-results/timeline/';
await mkdir(out, { recursive: true });
const server = await serve();
const base = server.resolvedUrls.local[0];
const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 300));
    if (['error', 'warning', 'log'].includes(m.type())) console.log(m.text().slice(0, 160));
});
try {
    await page.goto(base + 'editor/scene/1?disableBubbles=true');
    await page.waitForFunction(() =>
        window.editor?.api?.globals.entities?.list().some((e) => e.viewportEntity && e.get('name') === 'Box')
    );
    const id = await addActor(page);
    const snapshot = (seconds) => {
        const app = window.editor.call('viewport:app'),
            root = app.root;
        const actor = root.findByName('Actor');
        if (seconds !== null) root.findByName('Timeline').script.timelineGroup.seek(Math.round(seconds * 240000));
        const bones = actor.findComponents('render').find((r) => r.meshInstances[0]?.skinInstance).meshInstances[0]
            .skinInstance.bones;
        return bones.map((b) =>
            [
                b.getLocalPosition(),
                b.getLocalRotation(),
                b.getLocalScale(),
                b.getPosition(),
                b.getRotation(),
                b.getScale()
            ].map((v) => v.toArray())
        );
    };

    await page.evaluate(() => {
        const api = window.editor.api.globals;
        api.entities
            .list()
            .find((e) => e.get('name') === 'Box')
            .set('enabled', false);
        window.editor.call(
            'camera:focus',
            api.entities.root.viewportEntity.getLocalPosition().clone().set(0, 1, 0),
            5.2
        );
    });
    const reference = await page.evaluate(() => {
        const root = window.editor.call('viewport:app').root;
        const actor = root.findByName('Actor'),
            anim = actor.anim;
        const skins = actor.findComponents('render').map((r) => r.meshInstances[0].skinInstance);
        if (skins.length !== 9 || skins.some((s) => s.bones.length !== 23) || root.findByName('Clips'))
            throw Error('Unexpected model');
        const bones = skins[0].bones;
        const poses = [];
        for (const state of ['Walk', 'Run']) {
            anim.baseLayer.play(state);
            for (let i = 0; i <= 30; i++) {
                anim.update(i ? 1 / 60 : 0);
                poses.push(
                    bones.map((b) =>
                        [
                            b.getLocalPosition(),
                            b.getLocalRotation(),
                            b.getLocalScale(),
                            b.getPosition(),
                            b.getRotation(),
                            b.getScale()
                        ].map((v) => v.toArray())
                    )
                );
            }
        }
        anim.playing = false;
        return poses;
    });
    const metrics = {};
    function compare(label, actual, expected) {
        const m = (metrics[label] ??= { samples: 0, position: 0, degrees: 0, scale: 0 });
        m.samples++;
        assert.equal(actual.length, 23);
        for (const [i, bone] of actual.entries())
            for (const [j, v] of bone.entries()) {
                const ref = expected[i][j],
                    kind = ['position', 'degrees', 'scale'][j % 3];
                const error =
                    j % 3 === 1
                        ? (2 *
                              Math.acos(
                                  Math.min(
                                      1,
                                      Math.abs(v.reduce((s, x, k) => s + x * ref[k], 0)) /
                                          (Math.hypot(...v) * Math.hypot(...ref))
                                  )
                              ) *
                              180) /
                          Math.PI
                        : Math.hypot(...v.map((x, k) => x - ref[k]));
                m[kind] = Math.max(m[kind], error);
                assert.ok(
                    error <= (j % 3 === 1 ? 0.1 : 0.0001),
                    label + ' sample ' + m.samples + ' bone ' + i + ' channel ' + j + ' error ' + error
                );
            }
    }
    const before = await page.evaluate(snapshot, null);
    const ui = timelinePanel(page);
    const key = (s, state) => ({
        tick: s * 240000,

        anim: { layer: 'Base', state, clipInTick: 0, speed: 1, loop: true }
    });
    // Walk comes from START until the first explicit state. A non-Anim key
    // between transitions must not restart the current motion.
    const keys = [
        { tick: 0, transform: { enabled: true } },
        key(2, 'Run'),
        { tick: 540000, transform: { enabled: true } },
        key(4, 'Walk')
    ];
    const saved = await loadSparseTracks(page, ['Actor'], keys);
    console.log('save', saved.id);
    await page.evaluate(() => window.editor.api.globals.selection.set([], { history: false }));
    await page.mouse.move(10, 10);
    const watch = async (start) =>
        page.evaluate(async (start) => {
            const api = window.editor.api.globals,
                scene = api.realtime.scenes.current;
            await new Promise((resolve) => scene.whenNothingPending(resolve));
            const actor = api.entities.list().find((e) => e.get('name') === 'Actor').viewportEntity;
            const state = () =>
                JSON.stringify([
                    api.entities.list().map((e) => e.json()),
                    actor.anim.parameters,
                    actor.anim.baseLayer.activeState,
                    actor.anim.baseLayer.activeStateCurrentTime,
                    api.assets
                        .list()
                        .find((a) => a.get('name') === 'Motion')
                        .get('data')
                ]);
            if (start) {
                const history = api.history.currentAction,
                    prev = state(),
                    submit = scene.submitOp;
                let writes = 0,
                    actions = 0;
                const sub = api.history.on('add', () => actions++);
                scene.submitOp = function (...args) {
                    writes++;
                    return submit.apply(this, args);
                };
                window['finishMotionWatch'] = () => {
                    scene.submitOp = submit;
                    sub.unbind();
                    return { writes, actions, unchanged: prev === state() && history === api.history.currentAction };
                };
            } else return window['finishMotionWatch']();
        }, start);
    await watch(true);

    const seconds = (i) => Math.floor(i / 31) * 2 + (i % 31) / 60;
    const time = ui.panel.getByLabel('Time (s)', { exact: true });
    async function seekTime(t) {
        await time.evaluate((field, t) => {
            field.value = String(t);
            field.dispatchEvent(new Event('change', { bubbles: true }));
        }, t);
        return page.evaluate(snapshot, null);
    }
    const seek = (i) => seekTime(seconds(i));
    const boundaries = [2, 6, 2, ...[2, 4].flatMap((t) => [t - 1 / 240000, t, t + 1 / 240000])];
    const boundaryPoses = [];
    for (const t of boundaries) boundaryPoses.push(await seekTime(t));
    compare('switch', boundaryPoses[7], reference[0]);
    await seekTime(0);
    await ui.click('Play');
    await page.waitForFunction(() => {
        const actor = window.editor.call('viewport:app').root.findByName('Actor');
        return actor.anim.playing === false && actor.findByName('hips').getLocalPosition().y > 0.37;
    });
    await ui.click('Pause');
    const paused = await page.evaluate(snapshot, null);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    compare('pause', await page.evaluate(snapshot, null), paused);
    for (let i = 0; i < 62; i++) compare('editor', await seek(i), reference[i]);
    for (let n = 0; n < 100; n++) {
        const i = (n * 43) % 62;
        compare('reverse', await seek(i), reference[i]);
    }
    for (const i of [5, 45]) {
        await seek(i);
        await page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
        );
        await page.locator('#layout-viewport').screenshot({ path: out + (i === 5 ? 'walk' : 'run') + '.png' });
    }
    await ui.toggle();
    compare('restore', await page.evaluate(snapshot, null), before);
    const clean = { writes: 0, actions: 0, unchanged: true };
    assert.deepEqual(await watch(false), clean);
    await page.evaluate(() => {
        window.editor.call('viewport:app').root.findByName('Actor').anim.playing = true;
    });
    await watch(true);
    await ui.toggle();
    await seek(12);
    assert.equal(
        await page.evaluate(() => window.editor.call('viewport:app').root.findByName('Actor').anim.playing),
        false
    );
    await ui.toggle();
    assert.equal(
        await page.evaluate(() => window.editor.call('viewport:app').root.findByName('Actor').anim.playing),
        true
    );
    compare('playingRestore', await page.evaluate(snapshot, null), before);
    assert.deepEqual(await watch(false), clean);
    // Hold the Editor registry request while retaining the real extracted AnimTrack.
    const hold = () =>
        page.evaluateHandle(() => {
            const app = window.editor.call('viewport:app');
            const anim = app.root.findByName('Actor').anim;
            const asset = app.assets.get(anim.animationAssets['Base:Run'].asset);
            const track = asset.resource;
            asset.resource = null;
            asset.loading = true;
            asset.loaded = false;
            return (failed) => {
                asset.loading = false;
                asset.loaded = true;
                asset.resource = track;
                if (failed) asset.fire('error', 'test load failure');
                else asset.fire('load', asset);
            };
        });
    const finish = async (failed = false) => {
        await request.evaluate((done, error) => done(error), failed);
        await request.dispose();
    };
    let request = await hold();
    await ui.toggle();
    await ui.status('Loading Anim');
    await ui.click('Play');
    await ui.seek(0.2);
    await ui.seek(2.1);
    compare('waiting', await page.evaluate(snapshot, null), before);
    await finish();
    compare('delayedSeek', await page.evaluate(snapshot, null), reference[37]);
    await ui.toggle();
    request = await hold();
    await ui.toggle();
    await ui.status('Loading Anim');
    await ui.toggle();
    await finish();
    compare('cancelled', await page.evaluate(snapshot, null), before);
    request = await hold();
    await ui.toggle();
    await ui.status('Loading Anim');
    await finish(true);
    await ui.status('test load failure');
    compare('failed', await page.evaluate(snapshot, null), before);
    compare('retry', await seekTime(2.1), reference[37]);
    const editBone = (value) =>
        page.evaluate((value) => {
            const bone = window.editor.call('viewport:app').root.findByName('Actor').findByName('hips');
            const observer = window.editor.api.globals.entities.get(bone.getGuid());
            const original = observer.get('position').slice();
            observer.set('position', value);
            return original;
        }, value);
    const original = await editBone([0, 0.61, 0]);
    await ui.toggle();
    assert.deepEqual(
        await page.evaluate(() =>
            window.editor.call('viewport:app').root.findByName('Actor').findByName('hips').getLocalPosition().toArray()
        ),
        [0, 0.61, 0]
    );
    await editBone(original);
    const player = await ctx.newPage();
    player.on('pageerror', (e) => errors.push(e.message));
    player.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 300));
    });
    player.on('console', (m) => console.log(m.text().slice(0, 150)));
    await player.goto(base + '1');
    await player.waitForFunction(
        () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock,
        null,
        { timeout: 8000 }
    );
    await player.waitForFunction(() => {
        const root = window.editor.call('viewport:app').root;
        return (
            root.findByName('Timeline').script.timelineGroup.clock.tick > 0 &&
            root.findByName('Actor').findByName('hips').getLocalPosition().y > 0.37
        );
    });
    for (let i = 0; i < 62; i++) compare('launcher', await player.evaluate(snapshot, seconds(i)), reference[i]);
    for (const [i, t] of boundaries.entries())
        compare('boundary', await player.evaluate(snapshot, t), boundaryPoses[i]);
    for (let n = 0; n < 100; n++) {
        const i = (n * 43) % 62;
        compare('launcherReverse', await player.evaluate(snapshot, seconds(i)), reference[i]);
    }
    const lifecycle = await player.evaluate(() => {
        const root = window.editor.call('viewport:app').root;
        const owner = root.findByName('Timeline');
        const group = owner.script.timelineGroup;
        const actor = root.findByName('Actor');
        const hips = actor.findByName('hips');
        const read = () => hips.getLocalPosition().toArray();
        group.stop();
        const original = read();
        group.seek(504000);
        const sample = read();
        group.play();
        group.pause();
        const paused = !group.clock.playing;
        owner.enabled = false;
        const disabled = read();
        owner.enabled = true;
        group.seek(504000);
        const resumed = read();
        owner.script.destroy('timelineGroup');
        return { original, sample, paused, disabled, resumed, destroyed: read() };
    });
    assert.ok(lifecycle.paused);
    assert.notDeepEqual(lifecycle.original, lifecycle.sample);
    assert.deepEqual(lifecycle.disabled, lifecycle.original);
    assert.deepEqual(lifecycle.resumed, lifecycle.sample);
    assert.deepEqual(lifecycle.destroyed, lifecycle.original);
    const looped = structuredClone(saved);
    Object.assign(looped.data, { startTick: 24000, endTick: 120000, loop: true });
    await replaceDocument(page, looped);
    await player.reload();
    await player.waitForFunction(
        () =>
            window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock?.settings
                .loop
    );
    await player.waitForFunction(() => {
        const group = window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup;
        return group.clock.tick > 80000;
    });
    await player.waitForFunction(() => {
        const group = window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup;
        if (group.clock.tick >= 80000) return false;
        group.pause();
        return true;
    });
    const loopTick = await player.evaluate(
        () => window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup.clock.tick
    );
    assert.ok(loopTick >= 24000 && loopTick < 120000);
    compare('timelineLoop', await player.evaluate(snapshot, null), reference[loopTick / 4000]);
    await replaceDocument(page, saved);
    await ui.toggle();
    // Opening the picker must not write derived START flags back to the asset.
    const graphSnapshot = () =>
        page.evaluate((id) => {
            const api = window.editor.api.globals;
            const entity = api.entities.get(id);
            const graphId = entity.get('components.anim.stateGraphAsset');
            return {
                data: api.assets.get(graphId).get('data'),
                engine: entity.viewportEntity.anim.stateGraphAsset,
                graphId
            };
        }, id);
    const editGraph = async (speed = undefined) => {
        await page.evaluate((id) => {
            const api = window.editor.api.globals;
            const graph = api.assets.get(api.entities.get(id).get('components.anim.stateGraphAsset'));
            window.editor.call('picker:animstategraph', graph.observer);
        }, id);
        const close = page.locator('.asset-animstategraph-inspector-close-button');
        await close.waitFor();
        const selected = await page
            .getByText('Default State', { exact: true })
            .locator('..')
            .locator('.pcui-select-input')
            .evaluate((field) => Reflect.get(field.ui, 'value'));
        assert.equal(selected, '3', 'Default State follows START → Walk');
        if (speed !== undefined) {
            await page.evaluate(
                ({ id, speed }) => {
                    const api = window.editor.api.globals;
                    api.assets
                        .get(api.entities.get(id).get('components.anim.stateGraphAsset'))
                        .set('data.states.3.speed', speed);
                },
                { id, speed }
            );
        }
        await close.click();
    };
    const initialGraph = await graphSnapshot();
    await editGraph();
    assert.deepEqual(await graphSnapshot(), initialGraph);
    compare('graphReopened', await seekTime(2.1), reference[37]);
    // A real edit rebuilds the engine graph. Resolve the updated default and explicit states.
    await editGraph(2);
    compare('graphSpeed', await seekTime(0.1), reference[12]);
    compare('graphRun', await seekTime(2.1), reference[37]);
    assert.deepEqual(await ui.save(), saved);
    // Imported copies of Walk can carry a second default flag. Opening the
    // inspector must follow START without changing the stored flags.
    assert.equal(initialGraph.data.states[4].nodeType, 0);
    const graphField = async (field, value) => {
        await page.evaluate(
            ({ graphId, field, value }) => {
                window.editor.api.globals.assets.get(graphId).set(field, value);
            },
            { graphId: initialGraph.graphId, field, value }
        );
    };
    await graphField('data.states.4.nodeType', 1);
    await editGraph();
    assert.equal((await graphSnapshot()).data.states[4].nodeType, 1);
    await graphField('data.states.4.nodeType', 0);

    // Clear and restore both fields as the Anim inspector does on clear/undo.
    const slots = await page.evaluate(
        (id) => window.editor.api.globals.entities.get(id).get('components.anim.animationAssets'),
        id
    );
    const assign = (graphId) =>
        page.evaluate(
            ({ id, graphId, slots }) => {
                const entity = window.editor.api.globals.entities.get(id);
                entity.set('components.anim.stateGraphAsset', graphId);
                entity.set('components.anim.animationAssets', graphId ? slots : {});
            },
            { id, graphId, slots }
        );
    await assign(null);
    await assign(initialGraph.graphId);
    compare('graphReassigned', await seekTime(0.1), reference[12]);
    for (const speed of [3, 2]) {
        await assign(null);
        await graphField('data.states.3.speed', speed);
        await page.waitForFunction(
            ({ graphId, speed }) =>
                window.editor
                    .call('viewport:app')
                    .assets.get(graphId)
                    .resource.layers[0].states.find((s) => s.name === 'Walk').speed === speed,
            { graphId: initialGraph.graphId, speed }
        );
        assert.equal(
            await page.evaluate(
                (id) => window.editor.api.globals.entities.get(id).viewportEntity.anim.layers.length,
                id
            ),
            0
        );
        await assign(initialGraph.graphId);
        compare('graphRelink' + speed, await seekTime(0.1), reference[6 * speed]);
        // Also detach after an edit clears the engine's ID.
        await graphField('data.states.3.speed', 1);
        await page.waitForFunction(
            (id) =>
                window.editor.api.globals.entities
                    .get(id)
                    .viewportEntity.anim.stateGraph.layers[0].states.find((s) => s.name === 'Walk').speed === 1,
            id
        );
    }
    compare('graphRestored', await seekTime(0.1), reference[6]);

    // Compare fractional Clip In and speed against the real state graph at two frame rates.
    for (const fps of [24, 60]) {
        const variant = structuredClone(saved);
        variant.data.fps = fps;
        variant.data.endTick = 8 * 240000;
        variant.data.instances[0].keys = [
            keys[0],
            { ...key(2, 'Walk'), anim: { ...keys[3].anim, speed: 0.5, clipInTick: 24000 } },
            { tick: 4 * 240000, transform: { position: { x: 0 } } },
            { ...key(6, 'Run'), anim: { ...keys[1].anim, speed: 2, loop: false } }
        ];
        await replaceDocument(page, variant);
        await ui.click('Reload');
        await ui.status('Loaded #');
        compare('slowOffset', await seekTime(2.2), reference[12]);
        compare('doubleSpeed', await seekTime(6.1), reference[43]);
        const held = await seekTime(8);
        compare('hold', await seekTime(7), held);
        compare('reverseTransition', await seekTime(6), reference[31]);
        const continued = await seekTime(5);
        variant.data.instances[0].keys.splice(2, 1);
        await replaceDocument(page, variant);
        await ui.click('Reload');
        await ui.status('Loaded #');
        compare('withoutTransform', await seekTime(5), continued);
    }
    await replaceDocument(page, saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
    const setRoot = (external) =>
        page.evaluate(
            ({ id, external }) => {
                const api = window.editor.api.globals;
                const camera = api.entities.list().find((e) => e.get('name') === 'Camera');
                api.entities.get(id).set('components.anim.rootBone', external ? camera.get('resource_id') : null);
            },
            { id, external }
        );
    await setRoot(true);
    await ui.seek(2);
    await ui.status('External root bone');
    await ui.click('Save');
    await ui.status('Invalid Anim root bone');
    assert.deepEqual(await readAsset(page), saved);
    await setRoot(false);
    compare('rootRepaired', await seekTime(2.1), reference[37]);
    const replaceRun = (state) =>
        page.evaluate(
            ({ id, state }) => {
                const entity = window.editor.api.globals.entities.get(id);
                const path = 'components.anim.animationAssets';
                const asset = state && entity.get(path + '.Base:' + state + '.asset');
                entity.set(path + '.Base:Run.asset', asset);
            },
            { id, state }
        );
    await replaceRun('Walk');
    compare('reassigned', await seekTime(2.1), reference[6]);
    assert.deepEqual(await readAsset(page), saved);
    await player.reload();
    await player.waitForFunction(
        () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock
    );
    compare('launcherReassigned', await player.evaluate(snapshot, 2.1), reference[6]);
    await ui.seek(2);
    await ui.click('Add key');
    const recorded = await ui.save();
    assert.deepEqual(recorded.data.instances[0].keys[1].anim, keys[1].anim);
    assert.ok(recorded.data.instances[0].keys[1].transform.position);
    for (const [patch, error] of [
        [{ layer: 'Missing' }, 'Missing Anim state'],
        [{ state: 'Missing' }, 'Missing Anim state'],
        [{ clipInTick: 100 * 240000 }, 'Invalid motion range']
    ]) {
        const broken = structuredClone(recorded);
        Object.assign(broken.data.instances[0].keys[1].anim, patch);
        await replaceDocument(page, broken);
        await ui.click('Reload');
        await ui.status(error);
        await ui.seek(4);
        await ui.click('Delete key');
        await ui.click('Save');
        await ui.status(error);
        assert.deepEqual(await readAsset(page), broken);
        await page.evaluate(() => window.editor.api.globals.history.undo());
    }
    await replaceDocument(page, recorded);
    await ui.click('Reload');
    await ui.status('Loaded #');
    await ui.seek(4);
    await ui.click('Delete key');
    await replaceRun(null);
    await ui.click('Save');
    await ui.status('Missing animation');
    assert.deepEqual(await readAsset(page), recorded);
    await page.reload();
    await ui.click('Recover draft');
    await ui.status('Missing animation');
    await replaceRun('Walk');
    await page.waitForFunction(
        (id) => window.editor.api.globals.entities.get(id).viewportEntity.anim?.baseLayer?.states.includes('Run'),
        id
    );
    await ui.seek(2);
    const repaired = await ui.save();
    assert.equal(repaired.id, recorded.id);
    assert.deepEqual(repaired.data.instances[0].keys, recorded.data.instances[0].keys.slice(0, 3));
    await ui.seek(2);
    await ui.click('Delete key');
    await page.evaluate(() => window.editor.api.globals.history.undo());
    compare('undo', await seekTime(2.1), reference[6]);
    await page.evaluate(() => window.editor.api.globals.history.redo());
    await ui.status('Unsaved');
    await page.reload();
    await ui.click('Recover draft');
    await ui.status('Unsaved');
    const recovered = await ui.save();
    assert.equal(recovered.id, saved.id);
    assert.equal(recovered.data.schemaVersion, 1);
    assert.deepEqual(recovered.data.instances[0].keys, [keys[0], keys[2]]);
    await ui.click('Reload');
    await ui.status('Loaded #' + saved.id);
    assert.deepEqual(await ui.save(), recovered);
    await testAnimEditing(page, recovered, out);
    const scriptInfo = () =>
        page.evaluate(async () => {
            const api = window.editor.api.globals;
            const asset = api.assets.getAssetForScript('timelineGroup');
            const text = await (await api.transport.fetch(asset.get('file.url'))).text();
            return { id: asset.get('id'), text };
        });
    const current = await scriptInfo();
    const replaceScript = async (base, replacement) =>
        page.evaluate(
            async ({ id, text, replacement }) => {
                const api = window.editor.api.globals;
                const filename = api.assets.get(id).get('file.filename');
                const file = new File([replacement], filename, { type: 'text/javascript' });
                await new Promise((resolve, reject) =>
                    api.rest.assets
                        .assetUpdate(String(id), {
                            type: 'script',
                            filename,
                            file,
                            noConvert: true,
                            timelineBase: text
                        })
                        .on('load', resolve)
                        .on('error', reject)
                );
            },
            { ...base, replacement }
        );
    const edited = current.text + '\n// manual edit\n';
    await replaceScript(current, edited);
    await ui.save();
    assert.deepEqual(await scriptInfo(), current);
    const unmarked = current.text.split('\n').slice(2).join('\n');
    await replaceScript(current, unmarked);
    await ui.save();
    assert.deepEqual(await scriptInfo(), current);
    const older = generatedScript(unmarked + '\n// earlier release\n');
    await replaceScript(current, older);
    const priorDocument = await readAsset(page);
    await replaceDocument(page, {
        ...priorDocument,
        data: { ...priorDocument.data, endTick: priorDocument.data.endTick + 1 }
    });
    await ui.click('Save');
    await ui.status('changed externally');
    assert.equal((await scriptInfo()).text, older);
    await replaceDocument(page, priorDocument);
    await ui.click('Reload');
    await ui.status('Loaded #');
    const final = await ui.save();
    assert.deepEqual(await scriptInfo(), current);
    const scenes = await page.evaluate(async () => {
        const e = window.editor;
        const current = e.api.globals.realtime.scenes.current.uniqueId;
        const next = await new Promise((resolve, reject) => e.call('scenes:new', 'Empty', resolve, reject));
        return [next.uniqueId, current];
    });
    for (const scene of scenes) {
        await page.evaluate(
            (scene) =>
                new Promise((resolve) => {
                    const e = window.editor;
                    e.once('entities:load', () =>
                        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
                    );
                    e.call('scene:load', scene);
                }),
            scene
        );
        await page.waitForFunction(
            (scene) => window.editor.api.globals.realtime.scenes.current?.uniqueId === scene,
            scene
        );
        if (scene === scenes[0]) {
            assert.equal(
                await page.evaluate(() => Object.keys(window.editor.call('viewport:app').systems.anim.store).length),
                0
            );
        }
    }
    assert.deepEqual(await readAsset(page), final);
    console.log('Runtime asset refresh and scene round trip passed');

    // Removing the component after a live edit must detach its graph listener
    // even when the engine no longer holds the original asset ID.
    await graphField('data.states.3.speed', 2);
    await page.waitForFunction(
        (id) =>
            window.editor.api.globals.entities
                .get(id)
                .viewportEntity.anim?.stateGraph?.layers[0].states.find((s) => s.name === 'Walk')?.speed === 2,
        id
    );
    const removed = await page.evaluateHandle((id) => {
        const entity = window.editor.api.globals.entities.get(id);
        const anim = entity.viewportEntity.anim;
        entity.removeComponent('anim');
        return { anim, graph: anim.stateGraph };
    }, id);
    await graphField('data.states.3.speed', 3);
    await page.waitForFunction(
        (graphId) =>
            window.editor
                .call('viewport:app')
                .assets.get(graphId)
                .resource.layers[0].states.find((s) => s.name === 'Walk').speed === 3,
        initialGraph.graphId
    );
    assert.equal(
        await page.evaluate((id) => !!window.editor.api.globals.entities.get(id).viewportEntity.anim, id),
        false
    );
    assert.equal(await removed.evaluate(({ anim, graph }) => anim.stateGraph === graph), true);
    await removed.dispose();
    console.log('Removed Anim component ignored subsequent graph changes');
    assert.deepEqual(errors, []);
    await writeFile(out + 'motion-report.json', JSON.stringify({ metrics, clean, document: saved.data }, null, 2));
    console.log(JSON.stringify(metrics));
} finally {
    await browser.close();
    await server.close();
}
