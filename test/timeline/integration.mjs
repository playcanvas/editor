/* global window, requestAnimationFrame, document */
import assert from 'node:assert/strict';

import { loadSparseTracks, timelinePanel } from './panel.mjs';

export async function testThreeTargets(openEditor, base) {
    const page = await openEditor();
    page.setDefaultTimeout(7000);
    const { panel, toggle, click, select, seek, save, status } = timelinePanel(page);
    const end = panel.getByLabel('End (s)', { exact: true });
    const setEnd = async (seconds) => {
        await end.fill(String(seconds));
        await end.press('Enter');
    };
    await toggle();
    await setEnd(30);
    for (const { name, seconds, property, value } of [
        { name: 'Box', seconds: 30, property: 'position.x', value: 6 },
        { name: 'Plane', seconds: 30, property: 'scale.y', value: 3 },
        { name: 'Light', seconds: 10, property: 'enabled', value: false }
    ]) {
        await seek(0);
        await select(name);
        await click('Add instance');
        await click('Add key');
        await seek(seconds);
        await click('Add key');
        const lane = panel.locator('.tl-track canvas').last();
        await lane.scrollIntoViewIfNeeded();
        const rect = await lane.boundingBox();
        await page.mouse.click(rect.x + 12 + ((rect.width - 24) * seconds) / 30, rect.y + rect.height / 2);
        const field = page.locator('#layout-attributes [data-timeline-property="' + property + '"]');
        if (property === 'enabled') {
            await field.click();
        } else {
            const input = field.locator('input');
            await input.fill(String(value));
            await input.press('Enter');
            await input.blur();
        }
    }
    const saved = await save();
    await click('Reload');
    await status('Loaded #');
    await setEnd(29);
    assert.equal(await end.inputValue(), '29');
    await page.keyboard.press('Control+z');
    assert.equal(await end.inputValue(), '30');
    assert.deepEqual(await save(), saved);
    await seek(0);
    await click('Play');
    await page.waitForFunction(
        () =>
            window.editor.api.globals.entities
                .list()
                .find((e) => e.get('name') === 'Box')
                .viewportEntity.getLocalPosition().x > 0
    );
    await click('Pause');
    const player = await page.context().newPage();
    await player.goto(base + '1');
    await player.waitForFunction(
        () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock
    );
    const poses = await player.evaluate(() => {
        const root = window.editor.call('viewport:app').root;
        const script = root.findByName('Timeline').script.timelineGroup;
        return [15, 5, 20].map((second) => {
            script.seek(second * 240000);
            return [
                root.findByName('Box').getLocalPosition().x,
                root.findByName('Plane').getLocalScale().y,
                root.findByName('Light').enabled
            ];
        });
    });
    for (const [i, second] of [15, 5, 20].entries()) {
        const [x, scale, enabled] = poses[i];
        assert.ok(Math.abs(x - second / 5) < 1e-5);
        assert.ok(Math.abs(scale - (1 + second / 15)) < 1e-5);
        assert.equal(enabled, second < 10);
    }
    await player.close();
    const play = panel.getByRole('button', { name: 'Play', exact: true });
    const boxX = () =>
        page.evaluate(() => window.editor.call('viewport:app').root.findByName('Box').getLocalPosition().x);
    const enable = (name, value) =>
        page.evaluate(
            ([name, value]) => {
                window.editor.api.globals.entities
                    .list()
                    .find((e) => e.get('name') === name)
                    .set('enabled', value);
            },
            [name, value]
        );
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const parent = api.entities.create(undefined, { select: false });
        parent.set('name', 'Sequence');
        api.entities
            .list()
            .find((e) => e.get('name') === 'Timeline')
            .reparent(parent);
    });
    const invalid = 'A Timeline cannot control itself or its ancestors.';
    await select('Sequence');
    await click('Add instance');
    await status(invalid);
    assert.equal(await panel.locator('.tl-track').count(), 3);
    const moveSequence = (underBox) =>
        page.evaluate((underBox) => {
            const entities = window.editor.api.globals.entities;
            const find = (name) => entities.list().find((e) => e.get('name') === name);
            find('Sequence').reparent(underBox ? find('Box') : entities.root);
        }, underBox);
    await seek(5);
    assert.ok((await boxX()) > 0);
    await moveSequence(true);
    await status(invalid);
    assert.equal(await boxX(), 0);
    await click('Save');
    await status('Error: ' + invalid);
    await moveSequence(false);
    await seek(5);
    assert.ok((await boxX()) > 0);
    await click('Play');
    await enable('Timeline', false);
    assert.ok(await play.isDisabled());
    assert.equal(await boxX(), 0);
    await seek(15);
    assert.equal(await boxX(), 0);
    await enable('Timeline', true);
    assert.ok(await play.isEnabled());
    assert.equal(await boxX(), 3);
    await enable('Sequence', false);
    assert.ok(await play.isDisabled());
    assert.equal(await boxX(), 0);
    await click('Add key');
    const first = panel.locator('.tl-track canvas').first();
    const bounds = await first.boundingBox();
    await first.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
    const xField = page.locator('[data-timeline-property="position.x"] input');
    await xField.fill('3');
    await xField.press('Enter');
    assert.equal(await boxX(), 0);
    const disabledSave = await save();
    assert.ok(disabledSave.data.instances.some((row) => row.keys.some((key) => key.tick === 15 * 240000)));
    await click('Reload');
    await status('Loaded #');
    await seek(5);
    assert.ok(await play.isDisabled());
    assert.equal(await boxX(), 0);
    await enable('Sequence', true);
    assert.ok(await play.isEnabled());
    await seek(10);
    assert.ok((await boxX()) > 0);
    await enable('Timeline', false);
    await page.evaluate(
        () => new Promise((resolve) => window.editor.api.globals.realtime.scenes.current.whenNothingPending(resolve))
    );
    const disabled = await page.context().newPage();
    await disabled.goto(base + '1');
    await disabled.waitForFunction(
        () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup
    );
    const result = await disabled.evaluate(() => {
        const app = window.editor.call('viewport:app');
        const owner = app.root.findByName('Timeline');
        const group = owner.script.timelineGroup;
        const box = app.root.findByName('Box');
        const initial = [owner.enabled, !!group.clock?.playing, box.getLocalPosition().x];
        owner.enabled = true;
        group.seek(10 * 240000);
        group.play();
        const active = box.getLocalPosition().x;
        const states = [owner, owner.parent].map((node) => {
            node.enabled = false;
            group.play();
            group.seek(10 * 240000);
            const off = [group.clock.playing, box.getLocalPosition().x];
            node.enabled = true;
            return [...off, group.clock.playing, group.clock.tick === group.clock.startTick];
        });
        return { initial, active, states };
    });
    assert.deepEqual(result.initial, [false, false, 0]);
    assert.ok(result.active > 0);
    for (const state of result.states) assert.deepEqual(state, [false, 0, true, true]);
    // Exercise invalid imported tracks and live hierarchy changes in the real Launcher.
    const cycles = await disabled.evaluate(() => {
        const root = window.editor.call('viewport:app').root;
        const owner = root.findByName('Timeline');
        const group = owner.script.timelineGroup;
        const box = root.findByName('Box');
        const sequence = owner.parent;
        const track = (target) => [
            { targetGuid: target.getGuid(), keys: [{ tick: 240000, transform: { position: { x: 1 } } }] }
        ];
        group.stop();
        const rejected = [owner, sequence, root].map((target) => {
            group.documents = track(target);
            group.play();
            return !group.clock.playing && !group.player && owner.enabled;
        });
        group.documents = track(box);
        group.play();
        const hidden = !box.enabled;
        group.seek(240000);
        sequence.reparent(box);
        const stopped = !group.player && box.enabled;
        sequence.reparent(root);
        group.documents = track(box);
        group.seek(240000);
        if (!box.script) box.addComponent('script');
        const other = box.script.create('timelineGroup', { preloading: true });
        other.timeline = {
            resource: { ...group.timeline.resource, ownerGuid: box.getGuid(), instances: track(owner) }
        };
        other.initialize();
        const mutual = !other.player && !other.clock.playing && owner.enabled;
        group.stop();
        other.seek(240000);
        const released = !!other.player;
        other.stop();
        return { rejected, hidden, stopped, mutual, released };
    });
    assert.deepEqual(cycles, {
        rejected: [true, true, true],
        hidden: true,
        stopped: true,
        mutual: true,
        released: true
    });
    console.log('Disabled Timeline, ancestor protection, reparenting and mutual cycle rejection passed');
    await page.context().close();
    console.log('Three targets, 30 seconds, reload, edit, undo and playback passed', poses);
}

export async function testTransformPlayback(openEditor, base, doc) {
    const page = await openEditor();
    const ui = timelinePanel(page);
    await page.evaluate(() =>
        window.editor.api.globals.entities
            .list()
            .find((e) => e.get('name') === 'Box')
            .set('rotation', [0, 180, 0])
    );
    const saved = await loadSparseTracks(
        page,
        ['Box'],
        doc.keys.map(({ tick, transform }) => ({
            tick,
            transform: {
                scale: { z: transform.position.x },
                rotation: { y: transform.position.x * 180 },
                position: { y: transform.position.x }
            }
        }))
    );
    assert.deepEqual(saved.data.instances[0].rotationBase, { x: 0, y: 180, z: 0 });
    const snapshot = () =>
        page.evaluate(() => {
            const box = window.editor.api.globals.entities.list().find((e) => e.get('name') === 'Box');
            const entity = box.viewportEntity;
            return {
                scene: box.json(),
                enabled: entity.enabled,
                scale: entity.getLocalScale().z,
                y: entity.getLocalPosition().y,
                w: Math.abs(entity.getLocalRotation().w)
            };
        });
    await ui.seek(0);
    const hidden = await snapshot();
    assert.equal(hidden.enabled, false);
    await ui.seek(1);
    assert.equal((await snapshot()).enabled, true);
    await ui.seek(1.125);
    assert.ok(Math.abs((await snapshot()).w - Math.cos(Math.PI / 8)) < 1e-5);
    await ui.seek(1.5);
    await ui.seek(2);
    const pose = await snapshot();
    assert.equal(pose.scale, 2);
    assert.equal(pose.y, 2);
    assert.ok(pose.w > 0.99999);
    await ui.seek(3);
    await ui.seek(0.5);
    assert.equal((await snapshot()).enabled, false);
    await ui.toggle();
    assert.deepEqual(await snapshot(), { ...hidden, enabled: true });
    const player = await page.context().newPage();
    await player.goto(base + '1');
    await player.waitForFunction(
        () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock
    );
    assert.deepEqual(
        await player.evaluate(() => {
            const root = window.editor.call('viewport:app').root,
                s = root.findByName('Timeline').script.timelineGroup,
                b = root.findByName('Box');
            return [0, 1.25, 1.5, 1.75, 2, 3, 2, 0.5].map((t) => {
                s.seek(t * 240000);
                const q = b.getLocalRotation();
                return [
                    b.enabled,
                    b.getLocalScale().z,
                    b.getLocalPosition().y,
                    Math.round(2 * q.w * q.y) || 0,
                    Math.round(1 - 2 * q.y ** 2) || 0
                ];
            });
        }),
        [
            [false, 1, hidden.y, 0, -1],
            [true, 0.5, 0.5, 1, 0],
            [true, 1, 1, 0, -1],
            [true, 1.5, 1.5, -1, 0],
            [true, 2, 2, 0, 1],
            [true, 4, 4, 0, 1],
            [true, 2, 2, 0, 1],
            [false, 1, hidden.y, 0, -1]
        ]
    );
    await page.context().close();
    console.log('Transform preview, restoration and Launcher passed');
}

export async function testSceneEditing(openEditor) {
    const page = await openEditor();
    page.setDefaultTimeout(7500);
    const { panel, toggle, select: item, click, status, seek } = timelinePanel(page);
    const field = async (label, value) => {
        const input = panel.getByLabel(label, { exact: true });
        await input.fill(String(value));
        await input.press('Enter');
    };
    const save = async () => {
        await click('Save');
        await status('Saved #').catch(async (err) => {
            console.error('Save status:', await panel.locator('output').textContent());
            throw err;
        });
    };
    const reload = async () => {
        await click('Reload');
        await status('Loaded #');
    };
    const x = (guid) =>
        page.evaluate((id) => window.editor.api.globals.entities.get(id).viewportEntity.getLocalPosition().x, guid);
    const ids = await page.evaluate(() =>
        Object.fromEntries(window.editor.api.globals.entities.list().map((e) => [e.get('name'), e.get('resource_id')]))
    );
    await toggle();
    await item('Box');
    await click('Add instance');

    await click('Add key');
    const author = async (value) => {
        const input = page.locator('#layout-attributes .pcui-numeric-input input:visible').first();
        await input.fill(String(value));
        await input.press('Enter');
        await input.blur();
    };
    await seek(2);
    await author(4);
    await click('Add key');
    await author(0);
    await item('Light');
    await save();
    await reload();
    await panel.locator('.tl-binding').filter({ hasText: 'Box' }).waitFor();
    const canvas = panel.locator('.tl-track canvas');
    const ruler = panel.locator('.tl-ruler canvas');
    const bounds = await ruler.boundingBox();
    const px = (t) => bounds.x + 12 + ((bounds.width - 24) * t) / 6;
    const y = bounds.y + 10;
    await page.mouse.move(px(0), y);
    await page.mouse.down();
    for (const [t, expected] of [
        [0, 0],
        [1, 2],
        [2, 4],
        [0.5, 1],
        [2, 4]
    ]) {
        await page.mouse.move(px(t), y, { steps: 6 });
        assert.equal(await x(ids.Box), expected);
        assert.equal(
            await page.evaluate((id) => window.editor.api.globals.entities.get(id).get('position.0'), ids.Box),
            0
        );
    }
    await page.mouse.up();
    await page.evaluate(() => {
        window['timelineChanges'] = [];
        window.editor.api.globals.history.on('add', (name) => window['timelineChanges'].push(name));
    });
    const history = () => page.evaluate(() => window['timelineChanges']);
    const drag = async (at, cancel) => {
        const row = await canvas.boundingBox();
        await page.mouse.move(px(at), row.y + row.height / 2);
        await page.mouse.down();
        await page.mouse.move(px(at + 1), row.y + row.height / 2, { steps: 6 });
        if (cancel) await page.keyboard.press('Escape');
        await page.mouse.up();
    };
    await drag(1, false);
    assert.equal(await x(ids.Box), 2);
    assert.equal((await history()).length, 1);
    await page.keyboard.press('Control+z');
    assert.equal(await x(ids.Box), 4);
    await page.keyboard.press('Control+y');
    assert.equal(await x(ids.Box), 2);
    await drag(2, true);
    assert.equal(await x(ids.Box), 2);
    assert.equal((await history()).length, 1);
    await toggle();
    await canvas.waitFor({ state: 'hidden' });
    assert.equal(await x(ids.Box), 0);
    await toggle();
    await canvas.waitFor();
    assert.equal(await x(ids.Box), 2);
    await save();
    await drag(2, false);
    await page.keyboard.press('Control+z');
    await status('Saved');
    await page.keyboard.press('Control+y');
    await status('Unsaved');
    await page.keyboard.press('Control+z');
    await status('Saved');
    console.log('Ruler, saved transform, single history action, cancel and saved revision passed');
    // A second entity with exactly the same display name must not attract the old binding.
    const second = await page.evaluate(() => {
        const api = window.editor.api.globals;
        const other = api.entities.create();
        other.set('name', 'Box');
        return other.get('resource_id');
    });
    await item('Light');
    await page.evaluate(
        (id) => window.editor.api.globals.entities.delete([window.editor.api.globals.entities.get(id)]),
        ids.Box
    );
    await panel.getByText('Missing target', { exact: true }).waitFor();
    await seek(2);
    assert.equal(await x(second), 0);
    await item('Box');
    await panel.locator('.tl-binding').click();
    assert.equal(await x(second), 2);
    await save();
    await reload();
    await seek(2);
    assert.equal(await x(second), 2);
    await page.evaluate((id) => {
        const e = window.editor.api.globals.entities.get(id);
        e.set('position.1', 7);
        e.set('name', 'Replacement');
    }, second);
    await seek(1);
    await seek(2);
    assert.equal(
        await page.evaluate(
            (id) => window.editor.api.globals.entities.get(id).viewportEntity.getLocalPosition().y,
            second
        ),
        0.5
    );
    const sourceId = await page.evaluate(() =>
        window.editor.api.globals.entities
            .list()
            .find((e) => e.get('name') === 'Timeline')
            .get('components.script.scripts.timelineGroup.attributes.timeline')
    );
    const scenes = await page.evaluate(async () => {
        const current = window.editor.api.globals.realtime.scenes.current;
        const scene = await new Promise((resolve, reject) =>
            window.editor.call('scenes:new', 'Binding test', resolve, reject)
        );
        return [current.uniqueId, scene.uniqueId];
    });
    const load = async (id) => {
        await page.evaluate(
            (id) =>
                new Promise((resolve) => {
                    const e = window.editor;
                    e.once('entities:load', () =>
                        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
                    );
                    e.call('scene:load', id);
                }),
            id
        );
        await page.waitForFunction(
            (id) => String(window.editor.api.globals.realtime.scenes.current?.uniqueId) === String(id),
            id
        );
    };
    await field('End (s)', 8);
    await seek(2);
    await load(scenes[1]);
    assert.equal(await panel.locator('.tl-track').count(), 0);
    const alt = await page.evaluate(async (id) => {
        const api = window.editor.api.globals;
        const copy = api.entities.create();
        copy.set('name', 'Second Timeline');
        await copy.addScript('timelineGroup', { attributes: { timeline: id } });
        const other = api.entities.create();
        other.set('name', 'Third Box');
        other.addComponent('render', { type: 'box' });
        return other.get('resource_id');
    }, sourceId);
    await item('Second Timeline');
    await panel.getByText('Missing target', { exact: true }).waitFor();
    await item('Third Box');
    await panel.locator('.tl-binding').click();
    await save();
    await reload();
    await seek(2);
    assert.equal(await x(alt), 2);
    await load(scenes[0]);
    assert.equal(await x(second), 0);
    await click('Recover draft');
    await status('Unsaved');
    assert.equal(await panel.getByLabel('End (s)', { exact: true }).inputValue(), '8');
    await save();
    await reload();
    await seek(2);
    assert.equal(await x(second), 2);
    assert.equal(
        await page.evaluate(() =>
            window.editor.api.globals.entities
                .list()
                .find((e) => e.get('name') === 'Timeline')
                .get('components.script.scripts.timelineGroup.attributes.timeline')
        ),
        sourceId
    );
    console.log('Scene round trip, shared asset, explicit GUID rebind, same-name loss and unsaved recovery passed');
    await page.context().close();
}

export async function testSaveFailures(openEditor, base) {
    const page = await openEditor();
    page.setDefaultTimeout(7000);
    const panel = page.locator('#layout-timeline');
    const click = timelinePanel(page).click;
    const status = async (text) => {
        await panel
            .locator('output')
            .filter({ hasText: text })
            .waitFor()
            .catch(async (error) => {
                console.log('Observed status:', await panel.locator('output').textContent());
                throw error;
            });
    };
    await panel.locator('.pcui-panel-header').click();
    await page.locator('#layout-hierarchy').getByText('Box', { exact: true }).first().click();
    await click('Add instance');
    await click('Add key');
    const count = () =>
        page.evaluate(() => {
            const api = window.editor.api.globals;
            return [
                api.entities.list().filter((e) => e.get('name') === 'Timeline').length,
                api.assets.list().filter((a) => a.get('type') === 'json').length
            ];
        });
    const initial = await count();
    await page.route('**/js/timeline-group.mjs', (route) => route.fulfill({ status: 503, body: 'Unavailable' }), {
        times: 1
    });
    await click('Save');
    await status('bundle unavailable');
    assert.deepEqual(await count(), initial);
    // Fail at the script boundary after the new JSON has been written.
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const proto = Object.getPrototypeOf(api.entities.root);
        const add = proto.addScript;
        proto.addScript = async function () {
            proto.addScript = add;
            throw Error('Initialization interrupted');
        };
    });
    await click('Save');
    await status('Initialization interrupted');
    await page.waitForFunction(() => !window.editor.api.globals.assets.list().some((a) => a.get('type') === 'json'));
    assert.deepEqual(await count(), initial);
    await click('Save');
    await status('Saved #');
    const end = panel.getByLabel('End (s)', { exact: true });
    await end.fill('8');
    await end.press('Enter');
    await page.evaluate(() => {
        const e = window.editor,
            call = e.call;
        e.call = function (name, ...args) {
            if (name === 'permissions:write') {
                e.call = call;
                return false;
            }
            return call.apply(e, [name, ...args]);
        };
    });
    await click('Save');
    await status('Write permission required');
    assert.equal(await end.inputValue(), '8');
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const transport = api.transport;
        const fetch = transport.fetch;
        transport.fetch = async function () {
            transport.fetch = fetch;
            await new Promise((r) => setTimeout(r, 250));
            throw Error('Connection lost');
        };
    });
    await click('Save');
    await status('Saving');
    assert.ok(await panel.locator('.tl-body').evaluate((el) => el.inert));
    await status('Connection lost');
    assert.equal(await end.inputValue(), '8');
    await click('Save');
    await status('Saved #');
    await end.fill('7');
    await end.press('Enter');
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const transport = api.transport;
        let reads = 0;
        const fetch = transport.fetch;
        transport.fetch = async function (...args) {
            if (String(args[0]).includes('.json') && ++reads === 2) {
                transport.fetch = fetch;
                throw Error('Read-back interrupted');
            }
            return fetch.apply(this, args);
        };
    });
    await click('Save');
    await status('Read-back interrupted');
    const savedEnd = await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const url = api.assets
            .list()
            .find((a) => a.get('type') === 'json')
            .get('file.url');
        return (await (await api.transport.fetch(url)).json()).endTick;
    });
    assert.equal(savedEnd, 8 * 240000);
    const change = async (mode) =>
        page.evaluate(async (mode) => {
            const api = window.editor.api.globals;
            const asset = api.assets.list().find((a) => a.get('type') === 'json');
            const url = asset.get('file.url');
            const data = await (await api.transport.fetch(url)).json();
            const filename = asset.get('file.filename');
            const file = new File([JSON.stringify({ ...data, endTick: 240000 * 9 })], filename, {
                type: 'application/json'
            });
            return new Promise((resolve) =>
                api.rest.assets
                    .assetUpdate(String(asset.get('id')), {
                        type: 'json',
                        filename,
                        file,
                        noConvert: true,
                        ...(mode === 'stale' ? { timelineBase: '{}' } : {})
                    })
                    .on('load', () => resolve(200))
                    .on('error', (code) => resolve(code))
            );
        }, mode);
    assert.equal(await change('stale'), 409);
    await end.fill('7');
    await end.press('Enter');
    assert.equal(await change('external'), 200);
    await click('Save');
    await status('changed externally');
    assert.equal(await end.inputValue(), '7');
    page.once('dialog', (d) => d.dismiss());
    await click('Reload');
    assert.equal(await end.inputValue(), '7');
    page.once('dialog', (d) => d.accept());
    await click('Reload');
    await status('Loaded #');
    assert.equal(await end.inputValue(), '9');
    await page.evaluate(() => {
        const transport = window.editor.api.globals.transport;
        const fetch = transport.fetch;
        transport.fetch = async function () {
            transport.fetch = fetch;
            return new Response('{"instances":[]}');
        };
    });
    await click('Reload');
    await status('Draft retained');
    assert.equal(await end.inputValue(), '9');
    await click('Reload');
    await status('Loaded #');
    await end.fill('10');
    await end.press('Enter');
    await page.evaluate(async () => {
        const api = window.editor.api.globals;
        await api.entities.delete([api.entities.list().find((e) => e.get('name') === 'Timeline')]);
    });
    await click('Recover draft');
    await status('Save as new');
    assert.equal(await end.inputValue(), '10');
    await click('Save');
    await status('Saved #');
    await click('Reload');
    await status('Loaded #');
    assert.equal(await end.inputValue(), '10');
    await end.fill('11');
    await end.press('Enter');
    await page.reload();
    await panel.locator('.tl-track').waitFor({ state: 'detached' });
    await click('Recover draft');
    await status('Unsaved');
    assert.equal(await end.inputValue(), '11');
    await click('Save');
    await status('Saved #');
    await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const owner = api.entities.list().find((e) => e.get('name') === 'Timeline');
        const asset = api.assets.get(owner.get('components.script.scripts.timelineGroup.attributes.timeline'));
        const filename = asset.get('file.filename');
        const file = new File(['{"instances":[]}'], filename, { type: 'application/json' });
        await new Promise((resolve, reject) =>
            api.rest.assets
                .assetUpdate(String(asset.get('id')), { type: 'json', filename, file, noConvert: true })
                .on('load', resolve)
                .on('error', reject)
        );
    });
    const player = await page.context().newPage();
    const errors = [];
    player.on('pageerror', (e) => errors.push(e.message));
    const warning = player.waitForEvent('console', {
        predicate: (m) => m.text().includes('Timeline initialization failed'),
        timeout: 12000
    });
    await player.goto(base + '1');
    await warning;
    assert.ok(
        await player.evaluate(() => {
            const root = window.editor.call('viewport:app').root;
            return (
                !root.findByName('Timeline').script.timelineGroup.enabled &&
                root.findByName('Box').getLocalPosition().x === 0
            );
        })
    );
    assert.deepEqual(errors, []);
    await player.close();
    console.log('Reload draft and malformed Launcher asset isolated');
    console.log(
        'Script initialization and JSON cleanup, permission, transport delay/failure, conditional update, stale save, malformed JSON, deletion recovery passed'
    );
    await page.context().close();
}

export async function testDockIntegration(openEditor, output) {
    const page = await openEditor();
    page.setDefaultTimeout(6500);
    const panel = page.locator('#layout-timeline');
    const toggle = async () => {
        await panel.locator('.pcui-panel-header').click();
        await panel.evaluate(async (el) => {
            await new Promise(requestAnimationFrame);
            await Promise.allSettled(el.getAnimations().map((a) => a.finished));
        });
    };
    const assets = page.locator('#layout-assets');
    const title = assets.locator('.pcui-panel-header-title').first();
    const hierarchy = page.locator('#layout-hierarchy');
    await page.setViewportSize({ width: 1100, height: 730 });
    await toggle();
    await hierarchy.getByText('Box', { exact: true }).first().click();
    await panel.getByRole('button', { name: 'Add instance', exact: true }).click();
    await panel.getByRole('button', { name: 'Add key', exact: true }).click();
    for (let i = 0; i < 3; i++) {
        await toggle();
        await title.click();
        await assets.locator(':scope > .pcui-panel-content').waitFor({ state: 'hidden' });
        await toggle();
        await title.click();
        await assets.locator(':scope > .pcui-panel-content').waitFor();
        assert.equal(await panel.locator('output').textContent(), 'Unsaved');
        assert.equal(await panel.locator('.tl-track').count(), 1);
        assert.ok(await hierarchy.getByText('Box', { exact: true }).first().isVisible());
        const time = panel.getByLabel('Time (s)', { exact: true });
        await time.focus();
        assert.ok(await time.evaluate((el) => document.activeElement === el));
    }
    await page.screenshot({ path: output + '/small-dock.png' });
    await toggle();
    const xInput = page.locator('#layout-attributes .pcui-numeric-input input:visible').first();
    await xInput.fill('2');
    await xInput.press('Enter');
    await xInput.blur();
    await hierarchy.getByText('Light', { exact: true }).first().click();
    const material = await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const mat = await api.assets.createMaterial({ name: 'TimelinePick' });
        return mat.get('id');
    });
    await page.screenshot({ path: output + '/pick.png' });
    const source = assets.getByText('TimelinePick', { exact: true }).filter({ visible: true }).first();
    await source.waitFor();
    const point = await page.evaluate(() => {
        const editor = window.editor;
        const entity = editor.api.globals.entities.list().find((e) => e.get('name') === 'Box');
        const p = editor.call('camera:current').camera.worldToScreen(entity.viewportEntity.getPosition());
        const rect = editor.call('viewport:app').graphicsDevice.canvas.getBoundingClientRect();
        return { x: rect.left + p.x, y: rect.top + p.y };
    });
    await page.mouse.move(point.x, point.y);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => window.editor.api.globals.selection.items[0]?.get('name') === 'Box');
    await hierarchy.getByText('Light', { exact: true }).first().click();
    const start = await source.boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y - 34);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2 + 12, start.y - 25, { steps: 5 });
    await page.mouse.move(point.x, point.y, { steps: 24 });
    await page.mouse.move(point.x + 2, point.y + 1, { steps: 3 });
    await page.waitForFunction(
        () =>
            window.editor.api.globals.entities.list().find((e) => e.get('name') === 'Box').viewportEntity
                ._materialIndHover === 0
    );
    await page.mouse.up();
    await page.waitForFunction(
        (id) =>
            window.editor.api.globals.entities
                .list()
                .find((e) => e.get('name') === 'Box')
                .get('components.render.materialAssets.0') === id,
        material
    );
    await page.keyboard.press('Control+z');
    await page.waitForFunction(
        (id) =>
            window.editor.api.globals.entities
                .list()
                .find((e) => e.get('name') === 'Box')
                .get('components.render.materialAssets.0') !== id,
        material
    );
    await toggle();
    assert.equal(await panel.locator('output').textContent(), 'Unsaved');
    console.log('Repeated small dock, focus, pending edits, picking, material drop and undo passed');
    await page.context().close();
}
