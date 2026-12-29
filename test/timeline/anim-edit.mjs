/* global window */
import assert from 'node:assert/strict';

import { timelinePanel, readAsset, replaceDocument } from './panel.mjs';

export async function testAnimEditing(page, original, out) {
    const ui = timelinePanel(page);
    const { panel, click, status, save } = ui;
    const tracks = panel.locator('.tl-track');
    const row = tracks.first();
    const toggle = row.locator('.tl-expand');
    const upper = row.locator('canvas').first();
    const lower = row.locator('.tl-bands');
    const inspector = page.locator('.tl-anim-inspector');
    const anim = inspector.getByRole('checkbox', { name: 'Anim', exact: true });
    const tick = 240000;
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const actor = api.entities.list().find((e) => e.get('name') === 'Actor');
        const run = api.assets.list().find((a) => a.get('name') === 'FastCycle.glb');
        actor.set('components.anim.animationAssets.Base:Run.asset', run.get('id'));
    });
    const fixture = structuredClone(original);
    const keys = [
        { tick: 0, transform: { enabled: true } },
        { tick: 2 * tick, transform: { enabled: true, position: { x: 0 } } },
        { tick: 4 * tick, transform: { position: { x: 2 } } },
        { tick: 6 * tick, anim: { layer: 'Base', state: 'Run', speed: 1, loop: true, clipInTick: 0 } }
    ];
    fixture.data.endTick = 8 * tick;
    fixture.data.instances[0].keys = keys;
    await replaceDocument(page, fixture);
    await click('Reload');
    await status('Loaded #');
    const point = async (lane, seconds) => {
        const b = await lane.boundingBox();
        return [b.x + 12 + ((b.width - 24) * seconds) / 8, b.y + b.height / 2];
    };
    const select = async (lane, s) => page.mouse.click(...(await point(lane, s)));
    const move = async (lane, from, to, escape = false) => {
        await page.mouse.move(...(await point(lane, from)));
        await page.mouse.down();
        await page.mouse.move(...(await point(lane, to)), { steps: 6 });
        if (escape) await page.keyboard.press('Escape');
        await page.mouse.up();
    };
    const field = async (label, value) => {
        const input = inspector.getByLabel(label, { exact: true });
        await input.fill(value);
        await input.press('Enter');
    };
    const undo = () => page.evaluate(() => window.editor.api.globals.history.undo());
    const redo = () => page.evaluate(() => window.editor.api.globals.history.redo());
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    const height = (await row.boundingBox()).height;
    assert.equal(await lower.count(), 0);
    await select(upper, 2);
    await anim.waitFor();
    assert.equal(await page.locator('.tl-key-inspector .pcui-divider:visible').count(), 1);
    assert.equal(await anim.getAttribute('aria-checked'), 'false');
    await anim.click();
    await undo();
    assert.equal(await anim.getAttribute('aria-checked'), 'false');
    await redo();
    assert.equal(await anim.getAttribute('aria-checked'), 'true');
    await inspector.getByLabel('Speed').waitFor();
    assert.equal(await inspector.getByText(/Start\s*[-–]\s*End/).count(), 0);
    assert.match(await inspector.innerText(), /SlowCycle/);
    const state = inspector.getByLabel('State', { exact: true });
    const choose = async (name) => {
        await state.locator('.pcui-select-input-value').click();
        await state.locator('.pcui-select-input-list').getByText(name, { exact: true }).click();
    };
    await choose('Run');
    assert.match(await inspector.innerText(), /FastCycle/);
    await choose('Walk');
    await field('Clip In (s)', '1');
    await field('Speed', '1.5');
    const loop = inspector.getByLabel('Loop', { exact: true });
    const displayed = loop.locator('.pcui-select-input-value');
    const setLoop = async (name) => {
        await displayed.click();
        await loop.locator('.pcui-select-input-list').getByText(name, { exact: true }).click();
        assert.equal(await displayed.innerText(), name);
    };
    if ((await displayed.innerText()) === 'On') await setLoop('Off');
    await setLoop('On');
    await setLoop('Off');
    await undo();
    assert.equal(await displayed.innerText(), 'On');
    await redo();
    assert.equal(await displayed.innerText(), 'Off');
    await toggle.click();
    assert.ok((await row.boundingBox()).height >= height * 1.9);
    assert.ok((await lower.boundingBox()).height <= height);
    assert.equal(await anim.getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: out + 'anim-edit.png' });
    const authored = await save();
    const expected = { layer: 'Base', state: 'Walk', speed: 1.5, loop: false, clipInTick: 240000 };
    assert.deepEqual(
        authored.data.instances[0].keys,
        keys.map((k, i) => (i === 1 ? { ...k, anim: expected } : k))
    );
    console.log('Authored motion via Inspector');
    await select(upper, 4);
    assert.equal(await anim.getAttribute('aria-checked'), 'false');
    await select(lower, 4);
    assert.equal(await anim.getAttribute('aria-checked'), 'true');
    await toggle.click();
    await toggle.click();
    await move(lower, 4, 5);
    const moved = await save();
    assert.deepEqual(
        moved.data.instances[0].keys,
        authored.data.instances[0].keys.map((k, i) => (i === 1 ? { ...k, tick: 3 * tick } : k))
    );
    await undo();
    await move(upper, 2, 3);
    assert.deepEqual(await save(), moved);
    await undo();
    await move(lower, 4, 5, true);
    await move(lower, 3, 5);
    assert.deepEqual(await save(), authored);
    await select(lower, 3);
    await page.keyboard.down('Control');
    await select(upper, 4);
    await page.keyboard.up('Control');
    assert.equal(await inspector.isVisible(), false);
    await move(lower, 3, 4);
    const shifted = (await save()).data.instances[0].keys;
    assert.deepEqual(
        shifted.map((k) => k.tick / tick),
        [0, 3, 5, 6]
    );
    assert.deepEqual(shifted[1].anim, expected);
    await undo();
    const [x, y] = await point(lower, 1);
    const [right, top] = await point(upper, 4.5);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(right, top - 4, { steps: 6 });
    await page.mouse.up();
    assert.equal(await inspector.isVisible(), false);
    await page.keyboard.press('Delete');
    assert.deepEqual((await save()).data.instances[0].keys, [keys[0], keys[3]]);
    await undo();
    await redo();
    await undo();
    await move(upper, 6, 8);
    await status('at or after Timeline End');
    assert.equal(await panel.getByLabel('End (s)', { exact: true }).inputValue(), '8');
    await undo();
    await select(lower, 7);
    await anim.click();
    assert.equal((await save()).data.instances[0].keys.length, 3);
    await undo();
    await select(lower, 3);
    await anim.click();
    assert.deepEqual(await save(), fixture);
    await undo();
    assert.deepEqual(await save(), authored);
    await click('Reload');
    await status('Loaded #');
    assert.deepEqual(await readAsset(page), authored);
    await select(upper, 2);
    assert.equal(Number(await inspector.getByLabel('Clip In (s)', { exact: true }).inputValue()), 1);
    await select(upper, 4);
    assert.equal(await anim.getAttribute('aria-checked'), 'false');
    console.log('Animation bands, collision, cancel, multi-delete and undo passed');
    const broken = structuredClone(authored);
    broken.data.instances[0].keys[1].anim.state = 'Missing';
    await replaceDocument(page, broken);
    await click('Reload');
    await status('Missing Anim state');
    await select(upper, 2);
    await inspector.locator('.tl-anim-warning').waitFor();
    await choose('Walk');
    await field('Speed', '-1');
    await inspector.locator('.tl-anim-warning').waitFor();
    await field('Clip In (s)', '100');
    await inspector.locator('.tl-anim-warning').waitFor();
    const repaired = await save();
    assert.equal(repaired.data.instances[0].keys[1].anim.state, 'Walk');
    assert.equal(repaired.data.instances[0].keys[1].anim.speed, 1.5);
    assert.equal(repaired.data.instances[0].keys[1].anim.clipInTick, 240000);
    console.log('Missing state repair and invalid input rejection passed');

    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const box = api.entities.list().find((e) => e.get('name') === 'Box');
        box.addComponent('anim', { activate: false });
    });
    await ui.select('Box');
    await click('Add instance');
    await ui.select('Camera');
    await click('Add instance');
    await ui.seek(0);
    await click('Add key');
    await select(tracks.nth(2).locator('canvas'), 0);
    assert.equal(await inspector.isVisible(), false);
    assert.equal(await tracks.nth(2).locator('.tl-expand').isVisible(), false);
    const other = tracks.nth(1).locator('.tl-expand');
    assert.equal(await other.getAttribute('aria-expanded'), 'false');
    const baseline = await save();
    const history = await page.evaluateHandle(() => window.editor.api.globals.history.currentAction);
    await select(upper, 2);
    await toggle.click();
    await other.click();
    assert.equal(await panel.locator('.tl-bands').count(), 2);
    await toggle.click();
    assert.equal(await other.getAttribute('aria-expanded'), 'true');
    assert.equal(await anim.getAttribute('aria-checked'), 'true');
    await click('Play');
    await toggle.click();
    await other.click();
    await click('Pause');
    assert.ok(await history.evaluate((item) => item === window.editor.api.globals.history.currentAction));
    await history.dispose();
    assert.deepEqual(await save(), baseline);
    console.log('Independent expansion, playback, history and JSON isolation passed');
}
