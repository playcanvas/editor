/* global window, requestAnimationFrame, document, getComputedStyle, CSSTransition, FileReader */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';

import { generatedScript } from '../../src/editor/timeline/runtime-script.ts';

import { launchBrowser, serve } from './environment.mjs';
import {
    testThreeTargets,
    testTransformPlayback,
    testSceneEditing,
    testDockIntegration,
    testSaveFailures
} from './integration.mjs';
import { testKeyGizmo } from './key-gizmo.mjs';
import { loadSparseTracks, readAsset, timelinePanel } from './panel.mjs';
import doc from './position.json' with { type: 'json' };

const output = 'test-results/timeline';
await mkdir(output, { recursive: true });
const server = await serve();
const base = server.resolvedUrls.local[0];
const browser = await launchBrowser();
const timeout = setTimeout(() => {
    console.error('Timeline timeout');
    process.exit(1);
}, 180000);

async function openEditor(timeline = true) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.error(e.message.slice(0, 230)));
    page.on('console', (m) => {
        if (m.type() === 'error') console.warn(m.text().slice(0, 180));
    });
    if (!timeline) {
        // Override the local shell's config before the Editor bundle runs.
        await page.route('**/js/backend/editor.js*', async (route) => {
            const response = await route.fetch();
            const override =
                timeline === false ? 'window.config.features.timeline = false;' : 'delete window.config.features;';
            await route.fulfill({ response, body: (await response.text()) + '\n;' + override });
        });
    }
    await page.goto(base + 'editor/scene/1');
    await page.waitForFunction(() =>
        window.editor?.api?.globals.entities?.list().some((e) => e.viewportEntity && e.get('name') === 'Box')
    );
    return page;
}

async function launch(page, label, owner = 'Timeline', name = 'Renamed') {
    const player = await page.context().newPage();
    player.on('pageerror', (e) => console.error(e.message.slice(0, 230)));
    player.on('console', (m) => {
        if (m.type() === 'error') console.warn(m.text().slice(0, 180));
    });
    await player.goto(base + '1');
    await player.waitForFunction(
        (id) => window.editor?.call('viewport:app')?.root.findByName(id)?.script?.timelineGroup?.clock,
        owner,
        { timeout: 12000 }
    );
    const result = await player.evaluate(
        async ({ owner, name }) => {
            const app = window.editor.call('viewport:app');
            const script = app.root.findByName(owner).script.timelineGroup;
            const target = app.root.findByName(name);
            if (target !== script.instances[0].entity) throw Error('Wrong target');
            const x = () => target.getLocalPosition().x;
            const samples = [];
            while (script.clock.tick < 2.5 * 240000 && script.clock.playing) {
                await new Promise(requestAnimationFrame);
                samples.push([script.clock.tick, x()]);
            }
            script.pause();
            const paused = x();
            await new Promise(requestAnimationFrame);
            if (x() !== paused) throw Error('Pause drift');
            const positions = [1, 2, 3, 1.5, 4].map((t) => {
                script.seek(t * 240000);
                return x();
            });
            script.stop();
            return { samples, positions, stop: x(), guid: target.getGuid() };
        },
        { owner, name }
    );
    assert.deepEqual(result.positions, [0, 2, 4, 1, 0]);
    assert.equal(result.stop, 0);
    assert.ok(result.samples.some(([tick]) => tick > 240000 && tick < 600000));
    for (const [tick, x] of result.samples) {
        const expected = tick >= 960000 ? 0 : Math.max(0, Math.min(4, 2 * (tick / 240000 - 1)));
        assert.ok(Math.abs(x - expected) < 0.0001);
    }
    await writeFile(output + '/' + label + '.json', JSON.stringify(result));
    console.log(label, result.guid, result.positions, result.samples.length, 'frames');
    await player.close();
}

async function testMenu() {
    const page = await openEditor();
    page.setDefaultTimeout(6000);
    const panel = page.locator('#layout-timeline');
    await panel.locator('.pcui-panel-header').click();
    const root = page.locator('#layout-hierarchy').getByText('Root', { exact: true }).first();
    const names = ['timeline.json', 'timeline-1.json', 'timeline-2.json'];
    for (const [i, name] of names.entries()) {
        await root.click({ button: 'right' });
        await page.getByText('New Entity', { exact: true }).filter({ visible: true }).first().hover();
        const entry = page
            .locator('.pcui-menu-item')
            .getByText('Timeline', { exact: true })
            .filter({ visible: true })
            .first();
        await entry.waitFor();
        const particle = await page
            .getByText('Particle System', { exact: true })
            .filter({ visible: true })
            .first()
            .boundingBox();
        const menu = await entry.boundingBox();
        assert.ok(menu.y > particle.y && menu.y - particle.y < 50);
        if (!i) await page.screenshot({ path: output + '/menu.png' });
        await entry.click();
        await page.waitForFunction(
            ([name, count]) => {
                const api = window.editor.api.globals;
                const asset = api.assets.list().find((a) => a.get('name') === name);
                return (
                    asset &&
                    api.entities
                        .list()
                        .filter((e) => e.get('components.script.scripts.timelineGroup.attributes.timeline')).length ===
                        count &&
                    document.querySelector('#layout-timeline output').textContent === 'Loaded #' + asset.get('id')
                );
            },
            [name, i + 1],
            { timeout: 15000 }
        );
        assert.equal(await panel.locator('.tl-track').count(), 0);
    }
    const saved = await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const assets = api.assets.list().filter((a) => a.get('type') === 'json');
        return Promise.all(
            assets.map(async (a) => {
                const json = await (await api.transport.fetch(a.get('file.url'))).json();
                const owner = api.entities.get(json.ownerGuid);
                return [
                    a.get('name'),
                    json.instances.length,
                    owner.get('parent') === api.entities.root.get('resource_id')
                ];
            })
        );
    });
    assert.deepEqual(saved.sort(), names.map((n) => [n, 0, true]).sort());
    const end = panel.getByLabel('End (s)', { exact: true });
    const time = panel.getByLabel('Time (s)', { exact: true });
    const click = timelinePanel(page).click;
    await end.fill('0.5');
    await end.press('Enter');
    await click('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    await click('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    assert.equal(await end.inputValue(), '0.5');
    await click('Play');
    await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('input')).some(
            (input) =>
                input.closest('#layout-timeline') &&
                input.value === '0.5' &&
                input.parentElement.textContent.includes('Time (s)')
        )
    );
    await page.waitForTimeout(150);
    assert.equal(await time.inputValue(), '0.5');
    await click('Play');
    assert.ok(Number(await time.inputValue()) < 0.3);
    await click('Pause');
    await click('Jump to end');
    assert.equal(await time.inputValue(), '0.5');
    await click('Jump to start');
    assert.equal(await time.inputValue(), '0');
    await click('Add instance');
    await panel.locator('.tl-binding').waitFor();
    await panel.locator('.tl-binding').click();
    await panel.locator('output').filter({ hasText: 'cannot control itself' }).waitFor();
    await page.locator('#layout-hierarchy').getByText('Box', { exact: true }).first().click();
    await panel.locator('.tl-binding').click();
    const del = panel.getByRole('button', { name: 'Delete key', exact: true });
    assert.ok(await del.isDisabled());
    await click('Add key');
    assert.ok(await del.isEnabled());
    await del.click();
    const start = panel.getByLabel('Start (s)', { exact: true });
    await start.fill('0.125');
    await start.press('Enter');
    assert.ok(await del.isDisabled());
    await click('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    assert.equal(await panel.locator('select').count(), 0);
    const labels = (selector) =>
        panel.locator(selector).evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')));
    assert.deepEqual(await labels('.pcui-panel-header .tl-transport'), [
        'Add instance',
        'Delete instance',
        'Save',
        'Reload'
    ]);
    assert.deepEqual(await labels('.tl-controls .tl-transport'), [
        'Jump to start',
        'Previous key',
        'Play',
        'Next key',
        'Jump to end',
        'Add key',
        'Delete key',
        'Audio preview'
    ]);
    assert.equal(await panel.locator('.tl-ruler .tl-title').count(), 1);
    assert.equal(await panel.getByText('INSTANCES', { exact: true }).count(), 0);
    assert.equal(await panel.locator('.tl-controls > button + label').first().textContent(), 'Time (s) ');
    assert.equal(await panel.locator('.tl-transport svg').count(), 9);
    const style = (element) => {
        const { color, backgroundColor, width, height, fontSize } = getComputedStyle(element);
        return { color, backgroundColor, width, height, fontSize };
    };
    const assetAdd = page.locator('#layout-assets .pcui-asset-panel-btn-small[data-icon="\uE120"]').first();
    await end.hover();
    await page.screenshot({ path: output + '/timeline-layout.png' });
    assert.deepEqual(await panel.locator('.tl-actions button').first().evaluate(style), await assetAdd.evaluate(style));
    assert.equal(await panel.getByRole('button', { name: /^[+-]1f$/ }).count(), 0);
    for (const name of ['Add instance', 'Delete instance', 'Add key', 'Delete key']) {
        const control = panel.getByRole('button', { name, exact: true });
        assert.equal(await control.getAttribute('title'), null);
        await control.hover();
        const tooltip = page.locator('.pcui-tooltip-clipboard.align-bottom:visible');
        assert.equal(await tooltip.textContent(), name);
        if (name === 'Add key') await page.screenshot({ path: output + '/timeline-tooltip.png' });
        assert.equal(await tooltip.evaluate((el) => el.classList.contains('inactive')), await control.isDisabled());
        assert.equal(await control.textContent(), '');
        if (name !== 'Add key') {
            const glyph = name === 'Add instance' ? '\uE120' : '\uE124';
            const assetButton = page
                .locator('#layout-assets .pcui-asset-panel-btn-small[data-icon="' + glyph + '"]')
                .first();
            assert.equal(await control.getAttribute('data-icon'), await assetButton.getAttribute('data-icon'));
        } else {
            assert.ok(await control.locator('svg').isVisible());
        }
    }
    await panel.locator('.tl-title').hover();
    const hint = page.locator('.pcui-tooltip-clipboard.align-bottom:visible');
    assert.equal(await hint.textContent(), await panel.locator('.tl-title').textContent());
    await panel.locator('.tl-binding').hover();
    assert.match(await hint.textContent(), /drag to reorder/);
    await panel.getByLabel('Timeline ruler').hover();
    assert.match(await hint.textContent(), /wheel to zoom/);
    await end.hover();
    assert.equal(await hint.count(), 0);
    const ownerId = await page.evaluate(() => {
        const api = window.editor.api.globals;
        const id = api.assets
            .list()
            .find((a) => a.get('name') === 'timeline-2.json')
            .get('id');
        const owner = api.entities
            .list()
            .find((e) => e.get('components.script.scripts.timelineGroup.attributes.timeline') === id);
        owner.set('name', 'Timeline Intro');
        return owner.get('resource_id');
    });
    await panel.locator('.tl-title').filter({ hasText: 'Timeline Intro' }).waitFor();
    const hierarchy = page.locator('#layout-hierarchy').getByText(/^Timeline/);
    await hierarchy.first().click();
    await panel.locator('.tl-track').waitFor({ state: 'detached' });
    assert.equal(await end.inputValue(), '6');
    await hierarchy.last().click();
    await panel.locator('.tl-track').waitFor();
    assert.equal(await panel.locator('.tl-title').textContent(), 'Timeline Intro');
    assert.equal(await start.inputValue(), '0.125');
    assert.equal(await time.inputValue(), '0.125');
    const fitted = await panel.locator('.tl-ruler canvas').boundingBox();
    await page.mouse.click(fitted.x + fitted.width / 2, fitted.y + 10);
    assert.ok(Math.abs(Number(await time.inputValue()) - 0.3125) < 0.001);
    await click('Jump to start');
    assert.equal(await end.inputValue(), '0.5');
    assert.ok(await del.isDisabled());
    const player = await page.context().newPage();
    await player.goto(base + '1');
    await player.waitForFunction(
        (id) => window.editor?.call('viewport:app')?.root.findByGuid(id)?.script?.timelineGroup?.clock?.tick === 120000,
        ownerId,
        { timeout: 10000 }
    );
    const paused = await player.evaluate((id) => {
        const script = window.editor.call('viewport:app').root.findByGuid(id).script.timelineGroup;
        const stopped = !script.clock.playing;
        script.play();
        return [stopped, script.clock.tick, script.clock.playing];
    }, ownerId);
    assert.deepEqual(paused, [true, 30000, true]);
    await player.close();

    const settings = page.locator('#layout-attributes .tl-playback-inspector');
    const fps = settings.getByLabel('Fps', { exact: true });
    const loop = settings.getByRole('checkbox', { name: 'Loop' });
    assert.equal(await panel.getByText(/^(Fps|Loop)$/).count(), 0);
    await settings.waitFor();
    const labelStyle = (label) => {
        const { fontFamily, fontSize, width } = getComputedStyle(label);
        const { margin, minHeight } = getComputedStyle(label.parentElement);
        return { fontFamily, fontSize, width, margin, minHeight };
    };
    const positionStyle = await page
        .locator('#layout-attributes')
        .getByText('Position', { exact: true })
        .first()
        .evaluate(labelStyle);
    for (const name of ['Fps', 'Loop']) {
        assert.deepEqual(await settings.getByText(name, { exact: true }).evaluate(labelStyle), positionStyle);
    }
    assert.equal(await fps.inputValue(), '30');
    assert.equal(await loop.isChecked(), false);
    const collapse = panel.locator('.pcui-panel-header-title');
    await collapse.click();
    await fps.fill('8');
    await fps.press('Enter');
    await fps.blur();
    await loop.click();
    await page.keyboard.press('Control+z');
    assert.equal(await loop.isChecked(), false);
    await page.keyboard.press('Control+y');
    assert.ok(await loop.isChecked());
    await collapse.click();
    await click('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    await click('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    const persisted = await page.evaluate(async (id) => {
        const api = window.editor.api.globals;
        const attr = api.entities.get(id).get('components.script.scripts.timelineGroup.attributes');
        const asset = api.assets.get(attr.timeline);
        const json = await (await api.transport.fetch(asset.get('file.url'))).json();
        return [json.fps, json.loop];
    }, ownerId);
    assert.deepEqual(persisted, [8, true]);
    await hierarchy.first().click();
    await panel.locator('.tl-track').waitFor({ state: 'detached' });
    assert.equal(await fps.inputValue(), '30');
    assert.equal(await loop.isChecked(), false);
    await page.locator('#layout-hierarchy').getByText('Box', { exact: true }).first().click();
    await settings.waitFor({ state: 'hidden' });
    await hierarchy.last().click();
    await panel.locator('.tl-track').waitFor();
    await settings.waitFor();
    assert.equal(await fps.inputValue(), '8');
    assert.ok(await loop.isChecked());
    await click('Play');
    await page.waitForTimeout(850);
    assert.ok(await panel.getByRole('button', { name: 'Pause', exact: true }).isVisible());
    assert.ok(['0.125', '0.25', '0.375'].includes(await time.inputValue()));
    await click('Pause');
    await page.screenshot({ path: output + '/timeline-loop.png' });
    const playback = await page.context().newPage();
    await playback.goto(base + '1');
    await playback.waitForFunction(
        (id) => window.editor?.call('viewport:app')?.root.findByGuid(id)?.script?.timelineGroup?.clock,
        ownerId
    );
    const wrapped = await playback.evaluate(async (id) => {
        const { clock } = window.editor.call('viewport:app').root.findByGuid(id).script.timelineGroup;
        const samples = [];
        const start = performance.now();
        while (performance.now() - start < 900) {
            await new Promise(requestAnimationFrame);
            samples.push(clock.tick);
        }
        return { playing: clock.playing, samples };
    }, ownerId);
    assert.ok(wrapped.playing);
    assert.ok(wrapped.samples.every((t) => [30000, 60000, 90000].includes(t)));
    assert.ok(wrapped.samples.some((t, i) => t < wrapped.samples[i - 1]));
    await playback.close();
    await loop.click();
    await click('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    await hierarchy.first().click();
    await panel.locator('.tl-track').waitFor({ state: 'detached' });
    await hierarchy.last().click();
    await panel.locator('.tl-track').waitFor();
    const assetId = await page.evaluate((id) => {
        const api = window.editor.api.globals;
        return api.entities.get(id).get('components.script.scripts.timelineGroup.attributes.timeline');
    }, ownerId);
    await page.keyboard.press('Delete');
    const checkPair = (exists) =>
        page.waitForFunction(
            ([guid, asset, expected]) => {
                const api = window.editor.api.globals;
                return !!api.entities.get(guid) === expected && !!api.assets.get(asset) === expected;
            },
            [ownerId, assetId, exists]
        );
    await checkPair(false);
    await page.evaluate(() => window.editor.api.globals.history.undo());
    await checkPair(true);
    await panel.locator('.tl-track').waitFor();
    await page.evaluate(() => window.editor.api.globals.history.redo());
    await checkPair(false);
    console.log('Hierarchy delete, JSON removal, Undo and Redo passed');
    const sharedId = await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const [first, second] = api.entities.list().filter((e) => e.get('name') === 'Timeline');
        const path = 'components.script.scripts.timelineGroup.attributes';
        const shared = first.get(path).timeline;
        const copy = api.entities.create();
        await copy.addScript('timelineGroup', { attributes: { timeline: shared } });
        const other = second.get(path).timeline;
        await api.entities.delete([first, second]);
        return [shared, other];
    });
    await page.waitForFunction((id) => !window.editor.api.globals.assets.get(id), sharedId[1]);
    assert.ok(await page.evaluate((id) => !!window.editor.api.globals.assets.get(id), sharedId[0]));
    console.log('Shared JSON retained during multi-delete');
    console.log('Hierarchy menu, empty assets, numbered filenames and End pause/restart passed');
    await page.context().close();
}

async function testDock() {
    const page = await openEditor();
    page.setDefaultTimeout(6000);
    const panel = page.locator('#layout-timeline');
    const button = timelinePanel(page).click;
    const field = async (label, n) => {
        const input = panel.getByLabel(label, { exact: true });
        await input.fill(String(n));
        await input.press('Enter');
    };
    const x = () =>
        page.evaluate(
            () =>
                window.editor.api.globals.entities
                    .list()
                    .find((e) => e.get('name') === 'Box')
                    .viewportEntity.getLocalPosition().x
        );
    const canvas = panel.locator('.tl-track canvas').first();
    const toggle = () => panel.locator('.pcui-panel-header').click();
    assert.equal(await canvas.isVisible(), false);
    assert.equal(await panel.locator('.tl-actions').isVisible(), false);
    const assets = page.locator('#layout-assets');
    const title = assets.locator('.pcui-panel-header-title').first();
    for (const expanded of [false, true]) {
        if (expanded) {
            await toggle();
            assert.equal(await panel.locator('.tl-track').count(), 0);
            await button('Add instance');
            await canvas.waitFor();
        }
        await title.click();
        await assets.locator(':scope > .pcui-panel-content').waitFor({ state: 'hidden' });
        const dock = await panel.boundingBox();
        const header = await assets.locator(':scope > .pcui-panel-header').boundingBox();
        const collapsed = await assets.boundingBox();
        assert.equal(collapsed.height, header.height, 'Collapsed Assets reserves only the header height');
        assert.equal(header.width, collapsed.width, 'Collapsed Assets header spans the dock');
        assert.ok((await title.boundingBox()).y >= dock.y + dock.height - 1, 'Assets header overlaps Timeline');
        await title.click();
        await assets.locator(':scope > .pcui-panel-content').waitFor();
        if (expanded) {
            await toggle();
            await canvas.waitFor({ state: 'hidden' });
        }
    }
    await page.locator('#layout-root').evaluate(async (root) => {
        await new Promise(requestAnimationFrame);
        await Promise.allSettled(
            root
                .getAnimations({ subtree: true })
                .filter((a) => a instanceof CSSTransition)
                .map((a) => a.finished)
        );
    });
    const initial = await page.locator('#layout-viewport').boundingBox();
    await toggle();
    await canvas.waitFor();
    const box = page.locator('#layout-hierarchy').getByText('Box', { exact: true }).first();
    await box.click();
    const source = await box.boundingBox();
    await panel.evaluate(async (el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
    const dest = await panel.locator('.tl-binding').boundingBox();
    await page.mouse.move(source.x + 5, source.y + 5);
    await page.mouse.down();
    await page.mouse.move(source.x + 10, source.y + 15, { steps: 5 });
    await page.mouse.move(dest.x + 20, dest.y + dest.height / 2, { steps: 18 });
    await page.locator('.tl-track.pcui-droptarget-front').waitFor();
    await page.mouse.up();
    assert.match(await panel.locator('.tl-binding').textContent(), /Box/);
    await button('Add key');
    await field('Time (s)', 2);
    const authorX = async (n) => {
        const input = page.locator('#layout-attributes .pcui-numeric-input input:visible').first();
        await input.fill(String(n));
        await input.press('Enter');
        await input.blur();
    };
    await authorX(3);
    await button('Add key');
    await authorX(4);
    await button('Add key');
    assert.equal(await panel.locator('output').textContent(), 'Unsaved');
    await authorX(0);
    await field('Time (s)', 0);
    await field('Time (s)', 2);
    assert.equal(await x(), 4);
    await field('Time (s)', 1);
    assert.equal(await x(), 2);
    await field('Time (s)', 2);
    const bounds = await canvas.boundingBox();
    const keyX = (n) => bounds.x + 12 + ((bounds.width - 24) * n) / 6;
    const keyY = bounds.y + bounds.height / 2;
    const readTime = () => panel.getByLabel('Time (s)', { exact: true }).inputValue();
    assert.ok(bounds.height >= 24 && bounds.height <= 26);
    const rulerY = (await panel.locator('.tl-ruler canvas').boundingBox()).y + 10;
    const wheel = async (dx, dy, modifier) => {
        await page.mouse.move(keyX(3), keyY);
        if (modifier) await page.keyboard.down(modifier);
        await page.mouse.wheel(dx, dy);
        if (modifier) await page.keyboard.up(modifier);
        await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        );
    };
    const unit = (bounds.width - 24) / 6;
    await wheel(unit, 0);
    assert.equal(await readTime(), '2');
    await page.mouse.click(keyX(3), rulerY);
    assert.equal(await readTime(), '4');
    await wheel(0, -unit, 'Control');
    await page.mouse.click(keyX(3), rulerY);
    assert.equal(await readTime(), '3');
    await wheel(0, -Math.log(2) * 500, 'Shift');
    await page.mouse.click(keyX(1), rulerY);
    assert.ok(Math.abs(Number(await readTime()) - 2) < 0.04);
    await page.mouse.click(keyX(1), keyY);
    assert.equal(await readTime(), '2');
    await page.screenshot({ path: output + '/zoom.png' });
    await wheel(0, Math.log(2) * 500, 'Shift');
    await page.mouse.click(keyX(1), rulerY);
    assert.ok(Math.abs(Number(await readTime()) - 1) < 0.04);
    await page.mouse.dblclick(keyX(2), rulerY);
    await field('Time (s)', 2);
    console.log('Horizontal wheel, Ctrl pan, Shift zoom, key hit and compact height passed');
    await button('Previous key');
    assert.equal(await readTime(), '0');
    await button('Next key');
    assert.equal(await readTime(), '2');
    await page.mouse.move(keyX(2), keyY);
    await page.mouse.down();
    await page.mouse.move(keyX(3), keyY, { steps: 6 });
    await page.mouse.up();
    assert.equal(await readTime(), '3');
    await page.screenshot({ path: output + '/key-drag.png' });
    await page.mouse.down();
    await page.mouse.move(keyX(1), keyY, { steps: 6 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await readTime(), '3');
    await page.mouse.click(keyX(3), keyY);
    await page.keyboard.press('Delete');
    assert.equal(await x(), 0);
    assert.ok(await panel.getByRole('button', { name: 'Delete key', exact: true }).isDisabled());
    await page.keyboard.press('Control+z');
    assert.equal(await x(), 4);
    await page.keyboard.press('Control+z');
    await field('Time (s)', 2);
    assert.equal(await x(), 4);
    console.log('Key jump, drag, Delete and Undo passed');
    const drag = async (cancel) => {
        const start = bounds.x + 12 + (bounds.width - 24) / 4;
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(start, y);
        await page.mouse.down();
        await page.mouse.move(start + (bounds.width - 24) / 6, y, { steps: 6 });
        if (cancel) await page.keyboard.press('Escape');
        await page.mouse.up();
    };
    await drag(false);
    assert.equal(await x(), 2);
    await page.keyboard.press('Control+z');
    assert.equal(await x(), 4);
    await page.keyboard.press('Control+y');
    assert.equal(await x(), 2);
    await drag(true);
    assert.equal(await x(), 2);
    await toggle();
    await canvas.waitFor({ state: 'hidden' });
    assert.equal((await page.locator('#layout-viewport').boundingBox()).height, initial.height);
    await toggle();
    await button('Jump to start');
    assert.equal(await x(), 0);
    // Simulate an outdated generated runtime, then verify that Save updates the same asset.
    let expectedScript = '';
    await page.route(
        '**/js/timeline-group.mjs',
        async (route) => {
            const response = await route.fetch();
            expectedScript = await response.text();
            await route.fulfill({ response, body: '// outdated runtime\n' + expectedScript });
        },
        { times: 1 }
    );
    const runtime = () =>
        page.evaluate(async () => {
            const api = window.editor.api.globals;
            const asset = api.assets.getAssetForScript('timelineGroup');
            const response = await api.transport.fetch(asset.get('file.url'));
            return {
                id: asset.get('id'),
                text: await response.text(),
                scripts: api.assets
                    .list()
                    .filter((a) => a.get('type') === 'script')
                    .map((a) => a.get('id'))
            };
        });
    await button('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor({ timeout: 18000 });
    const initialRuntime = await runtime();
    assert.equal(initialRuntime.text, generatedScript('// outdated runtime\n' + expectedScript));
    await button('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    await field('Time (s)', 2);
    assert.equal(await x(), 2);
    await page.screenshot({ path: output + '/editor.png' });
    await button('Jump to start');
    const onlyAsset = () =>
        page.evaluate(() =>
            window.editor.api.globals.assets
                .list()
                .filter((asset) => asset.get('type') === 'json')
                .map((asset) => asset.get('id'))
        );
    const first = await onlyAsset();
    assert.equal(first.length, 1);
    await launch(page, 'ui', 'Timeline', 'Box');
    await button('Add instance');
    await page.locator('#layout-hierarchy').getByText('Plane', { exact: true }).first().click();
    await panel.locator('.tl-binding').last().click();
    await button('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    await button('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    const tracks = panel.locator('.tl-track');
    assert.equal(await tracks.count(), 2);
    assert.equal(await panel.locator('select').count(), 0);
    const firstRow = await tracks.first().boundingBox();
    const secondRow = await tracks.last().boundingBox();
    assert.ok(secondRow.y >= firstRow.y + firstRow.height);
    const labels = panel.locator('.tl-binding');
    const names = await labels.allTextContents();
    const reversed = [...names].reverse();
    const reorder = async (a, b, cancel = false) => {
        await page.mouse.move(a.x + 40, a.y + 12);
        await page.mouse.down();
        await page.mouse.move(b.x + 40, b.y + 12, { steps: 5 });
        if (cancel) await page.keyboard.press('Escape');
        await page.mouse.up();
    };
    await reorder(firstRow, secondRow, true);
    assert.deepEqual(await labels.allTextContents(), names);
    await reorder(firstRow, secondRow);
    assert.deepEqual(await labels.allTextContents(), reversed);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await labels.allTextContents(), names);
    await page.keyboard.press('Control+y');
    assert.deepEqual(await labels.allTextContents(), reversed);
    await button('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    await button('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    assert.deepEqual(await labels.allTextContents(), reversed);
    await reorder(secondRow, firstRow);
    assert.deepEqual(await labels.allTextContents(), names);
    await tracks.last().locator('.tl-binding').click();
    await field('Time (s)', 0);
    await button('Add key');
    await field('Time (s)', 2);
    await authorX(6);
    await button('Add key');
    await authorX(0);
    await button('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor();
    await button('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    const bindings = await page.evaluate(() =>
        window.editor.api.globals.entities
            .list()
            .map((entity) => entity.get('components.script.scripts.timelineGroup.attributes'))
            .filter(Boolean)
    );
    assert.deepEqual(await runtime(), { ...initialRuntime, text: generatedScript(expectedScript) });
    assert.equal(bindings.length, 1);
    assert.deepEqual(await onlyAsset(), first);
    assert.equal(bindings[0].timeline, first[0]);
    const consolidated = await page.evaluate(async (id) => {
        const api = window.editor.api.globals;
        return (await api.transport.fetch(api.assets.get(id).get('file.url'))).json();
    }, first[0]);
    assert.equal(consolidated.instances.length, 2);
    assert.equal(consolidated.startTick, 0);
    for (const row of consolidated.instances) {
        assert.ok(!('timeline' in row) && !('id' in row));
        assert.ok(Array.isArray(row.keys));
        assert.ok(!('durationTick' in row) && !('startTick' in row) && !('lengthTick' in row));
    }
    assert.deepEqual(
        consolidated.instances[0].keys.map((k) => k.tick),
        [240000, 720000]
    );
    assert.ok(!('targets' in bindings[0]));
    assert.deepEqual(Object.keys(consolidated).slice(0, 2), ['schemaType', 'schemaVersion']);
    assert.equal(consolidated.schemaType, 'timeline');
    assert.equal(consolidated.schemaVersion, 1);
    assert.equal(consolidated.ticksPerSecond, 240000);
    assert.ok(!('playback' in consolidated) && !('directorId' in consolidated));
    for (const row of consolidated.instances) {
        assert.ok(!('property' in row) && !('ticksPerSecond' in row));
        for (const key of row.keys) {
            assert.deepEqual(Object.keys(key).sort(), ['tick', 'transform']);
            assert.equal(key.transform.enabled, true);
            assert.deepEqual(Object.keys(key.transform).sort(), ['enabled', 'position', 'rotation', 'scale']);
            for (const vector of [key.transform.position, key.transform.rotation, key.transform.scale]) {
                assert.deepEqual(Object.keys(vector).sort(), ['x', 'y', 'z']);
                assert.ok(Object.values(vector).every(Number.isFinite));
            }
        }
    }
    assert.deepEqual(
        consolidated.instances.map((row) => row.keys[1].transform.position.x),
        [4, 6]
    );
    await writeFile(output + '/timeline.json', JSON.stringify(consolidated, null, 2));
    console.log('One JSON asset after repeated saves:', first[0]);
    assert.equal(new Set(consolidated.instances.map((r) => r.targetGuid)).size, 2);
    await tracks.last().locator('.tl-binding').click();
    await field('Time (s)', 2);
    assert.equal(await x(), 2);
    const planeX = () =>
        page.evaluate(
            () =>
                window.editor.api.globals.entities
                    .list()
                    .find((e) => e.get('name') === 'Plane')
                    .viewportEntity.getLocalPosition().x
        );
    assert.equal(await planeX(), 6);
    await page.screenshot({ path: output + '/multi.png' });
    // Drag a different row from the active one, then undo and scrub both via the ruler.
    const firstClip = await canvas.boundingBox();
    const px = (t) => firstClip.x + 12 + ((firstClip.width - 24) * t) / 6;
    const center = firstClip.y + firstClip.height / 2;
    const other = await tracks.last().locator('canvas').boundingBox();
    const lower = other.y + other.height / 2;
    await page.mouse.click(px(3), center);
    await page.keyboard.down('Control');
    await page.mouse.click(px(2), lower);
    await page.keyboard.up('Control');
    await page.mouse.move(px(3), center);
    await page.mouse.down();
    await page.mouse.move(px(2), center, { steps: 8 });
    await page.mouse.up();
    assert.equal(await x(), 4);
    assert.equal(await planeX(), 0);
    await page.keyboard.press('Delete');
    assert.equal(await x(), 0);
    await page.keyboard.press('Control+z');
    assert.equal(await x(), 4);
    await page.keyboard.press('Control+z');
    assert.equal(await x(), 2);
    assert.equal(await planeX(), 6);
    await page.mouse.move(px(3.4), center - 12);
    await page.mouse.down();
    await page.mouse.move(px(1.7), lower + 12, { steps: 8 });
    await panel.locator('.tl-marquee').waitFor();
    await page.screenshot({ path: output + '/marquee.png' });
    await page.mouse.up();
    await page.mouse.move(px(2), lower);
    await page.mouse.down();
    await page.mouse.move(px(3), lower, { steps: 8 });
    await page.mouse.up();
    assert.ok(Math.abs((await x()) - 8 / 3) < 0.00001);
    assert.equal(await planeX(), 6);
    await page.keyboard.press('Delete');
    assert.equal(await x(), 0);
    assert.equal(await planeX(), 0);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await field('Time (s)', 2);
    assert.equal(await x(), 2);
    assert.equal(await planeX(), 6);
    console.log('Ctrl and marquee cross-row move, Delete and Undo passed');
    // Start below the tracks and select both keys on the same row.
    await tracks.last().locator('.tl-binding').click();
    await page.mouse.move(px(2.5), lower + 32);
    await page.mouse.down();
    await page.mouse.move(px(0) - 6, lower - 8, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.press('Delete');
    assert.equal(await planeX(), 0);
    assert.equal(await x(), 2);
    assert.ok(await panel.getByRole('button', { name: 'Previous key', exact: true }).isDisabled());
    await page.keyboard.press('Control+z');
    await field('Time (s)', 2);
    assert.equal(await planeX(), 6);
    await tracks.last().locator('.tl-binding').click();
    await page.mouse.move(px(2), center);
    await page.mouse.down();
    await page.mouse.move(px(3), center, { steps: 8 });
    await page.mouse.up();
    assert.equal(await x(), 0);
    assert.equal(await planeX(), 6);
    await page.keyboard.press('Control+z');
    assert.equal(await x(), 2);
    assert.equal(await planeX(), 6);
    const ruler = await panel.locator('.tl-ruler canvas').boundingBox();
    await page.mouse.click(px(1), ruler.y + 10);
    assert.equal(await x(), 0);
    assert.equal(await planeX(), 3);
    await page.mouse.click(px(2), ruler.y + 10);
    await tracks.last().locator('.tl-binding').click();
    await field('Start (s)', 1);
    assert.equal(await x(), 2);
    assert.equal(await planeX(), 6);
    await field('Start (s)', 0);
    assert.equal(await planeX(), 6);
    console.log('Stacked rows, independent drag, undo, start and shared ruler passed');
    await button('Jump to start');
    const multi = await page.context().newPage();
    multi.on('pageerror', (e) => console.error(e.message));
    await multi.goto(base + '1');
    await multi.waitForFunction(
        () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock,
        null,
        { timeout: 8000 }
    );
    const values = await multi.evaluate(() => {
        const root = window.editor.call('viewport:app').root;
        const script = root.findByName('Timeline').script.timelineGroup;
        return [1, 2, 1.5].map((time) => {
            script.seek(time * 240000);
            return ['Box', 'Plane'].map((name) => root.findByName(name).getLocalPosition().x);
        });
    });
    assert.deepEqual(values, [
        [0, 3],
        [2, 6],
        [1, 4.5]
    ]);
    await multi.close();
    console.log('Multi instance Launcher', values);
    await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const plane = api.entities.list().find((e) => e.get('name') === 'Plane');
        await api.entities.delete([plane]);
    });
    await panel.getByText('Missing target').waitFor();
    await page.evaluate(() => window.editor.api.globals.history.undo());
    await panel.getByText('Plane', { exact: true }).first().waitFor();
    await field('Time (s)', 2);
    assert.equal(await planeX(), 6);
    await button('Jump to start');
    console.log('Single Timeline, independent targets, delete and undo passed');
    for (let n = 0; n < 5; n++) {
        await page.evaluate((i) => {
            const api = window.editor.api.globals;
            const entity = api.entities.create();
            entity.set('name', 'Lane ' + i);
            api.selection.set([entity], { history: false });
        }, n);
        await button('Add instance');
    }
    assert.equal(await tracks.count(), 7);
    const lanes = panel.locator('.tl-lanes');
    const scrolled = await lanes.evaluate((el) => el.scrollTop);
    assert.ok(scrolled > 0);
    assert.ok(Math.abs((await lanes.boundingBox()).y - (await panel.locator('.tl-ruler').boundingBox()).y) < 1);
    await button('Delete instance');
    assert.equal(await tracks.count(), 6);
    await page.evaluate(() => window.editor.api.globals.history.undo());
    assert.equal(await tracks.count(), 7);
    await tracks.first().locator('.tl-binding').click();
    assert.equal(await tracks.first().locator('.tl-binding').getAttribute('aria-pressed'), 'true');
    console.log('Seven lanes, sticky ruler, remove and undo passed');
    const handle = await panel.locator('.pcui-resizable-handle').first().boundingBox();
    await page.mouse.move(handle.x + 60, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 60, handle.y - 42, { steps: 6 });
    await page.mouse.up();
    const settledHeight = () =>
        panel.evaluate(async (el) => {
            await new Promise(requestAnimationFrame);
            await Promise.all(el.getAnimations().map((animation) => animation.finished));
            return el.getBoundingClientRect().height;
        });
    const height = await settledHeight();
    assert.ok(height > 225);
    await toggle();
    await page.reload();
    await panel.waitFor();
    assert.equal(await canvas.isVisible(), false);
    await toggle();
    await panel.getByRole('button', { name: 'Add instance', exact: true }).waitFor();
    assert.equal(await panel.locator('.tl-track').count(), 0);
    assert.ok(Math.abs((await settledHeight()) - height) <= 1, 'Restored panel height');
    await page.context().close();
    console.log('Dock edit, drag, Undo/Redo, cancel, collapse, save, reload and launch passed');
}

async function testRotationCapture() {
    const page = await openEditor();
    const panel = page.locator('#layout-timeline');
    const click = timelinePanel(page).click;
    await panel.locator('.pcui-panel-header').click();
    await page.locator('#layout-hierarchy').getByText('Box', { exact: true }).first().click();
    await click('Add instance');
    for (const [time, angle] of [
        [2, 180],
        [4, 900],
        [3, null]
    ]) {
        const input = panel.getByLabel('Time (s)', { exact: true });
        await input.fill(String(time));
        await input.press('Enter');
        if (angle !== null)
            await page.evaluate((y) => {
                const box = window.editor.api.globals.entities.list().find((e) => e.get('name') === 'Box');
                box.set('rotation', [0, y, 0]);
            }, angle);
        await click('Add key');
    }
    await click('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor({ timeout: 18000 });
    const { data } = await readAsset(page);
    const angles = data.instances[0].keys.map((k) => k.transform.rotation);
    assert.deepEqual(
        angles,
        [180, 540, 900].map((y) => ({ x: 0, y, z: 0 }))
    );
    const ui = timelinePanel(page);
    const flags = () =>
        page.evaluate(() => {
            const box = window.editor.api.globals.entities.list().find((e) => e.get('name') === 'Box');
            return [box.get('enabled'), box.viewportEntity.enabled];
        });
    for (const [seconds, visible] of [
        [0, false],
        [2, true],
        [1, false]
    ]) {
        await ui.seek(seconds);
        assert.deepEqual(await flags(), [true, visible]);
    }
    await click('Add key');
    assert.deepEqual(await flags(), [true, true]);
    const first = (await ui.save()).data.instances[0].keys[0];
    assert.equal(first.tick, 240000);
    assert.equal(first.transform.enabled, true);
    await page.context().close();
    console.log('Authored and interpolated Euler key capture passed');
}

async function testRoundTrip() {
    const page = await openEditor();
    const ui = timelinePanel(page);
    const { id, data } = await loadSparseTracks(page, ['Box', 'Plane'], doc.keys);
    const guid = data.instances[0].targetGuid;
    await page.evaluate((guid) => window.editor.api.globals.entities.get(guid).set('name', 'Renamed'), guid);
    await ui.panel.locator('.tl-binding').last().click();
    await ui.click('Delete instance');
    const reduced = await ui.save();
    assert.equal(reduced.id, id);
    assert.deepEqual(reduced.data.instances, data.instances.slice(0, 1));
    await page.keyboard.press('Control+z');
    await ui.panel.locator('.tl-track').nth(1).waitFor();
    assert.deepEqual(await ui.save(), { id, data });
    const previewResult = await ui.panel.getByLabel('Time (s)', { exact: true }).evaluate(async (time, guid) => {
        const api = window.editor.api.globals;
        const entity = api.entities.get(guid);
        const x = () => entity.viewportEntity.getLocalPosition().x;
        const scene = api.realtime.scenes.current;
        const flush = () => new Promise((resolve) => scene.whenNothingPending(resolve));
        await flush();
        const before = JSON.stringify(entity.json());
        const history = api.history.currentAction;
        let actions = 0,
            ops = 0;
        const sub = api.history.on('add', () => actions++);
        const submit = scene.submitOp;
        scene.submitOp = function (op) {
            if ('p' in op && Array.isArray(op.p) && op.p.includes(guid)) ops++;
            return submit.call(this, op);
        };
        const next = () => new Promise(requestAnimationFrame);
        try {
            const positions = [];
            for (let i = 0; i < 100; i++) {
                time.value = String([1, 2, 3, 1.5][i % 4]);
                time.dispatchEvent(new Event('change', { bubbles: true }));
                await next();
                positions.push(x());
                if (JSON.stringify(entity.json()) !== before) throw Error('Observer mutated');
            }
            const panel = time.closest('#layout-timeline');
            panel.querySelector('[aria-label="Play"]').click();
            const deadline = performance.now() + 2000;
            while (x() === 1 && performance.now() < deadline) await next();
            if (x() <= 1) throw Error('No viewport playback');
            panel.querySelector('[aria-label="Pause"]').click();
            const paused = x();
            await next();
            if (x() !== paused) throw Error('Viewport pause failed');
            panel.querySelector('.pcui-panel-header').click();
            await next();
            if (x() !== 0) throw Error('Collapse did not restore the scene');
            await flush();
            if (api.history.currentAction !== history || JSON.stringify(entity.json()) !== before)
                throw Error('Preview dirty');
            return { positions, actions, ops };
        } finally {
            scene.submitOp = submit;
            sub.unbind();
        }
    }, guid);
    assert.deepEqual(previewResult.positions, Array(25).fill([0, 2, 4, 1]).flat());
    assert.equal(previewResult.actions + previewResult.ops, 0);
    await writeFile(output + '/preview.json', JSON.stringify(previewResult));
    console.log('100 seeks, unchanged Observer, History and target OT, collapse restores scene');
    await launch(page, 'original');
    const archive = await page.evaluate(async () => {
        const e = window.editor;
        const job = await new Promise((resolve, reject) =>
            e.call('projects:export', window.config.project.id, undefined, resolve, reject)
        );
        const status = await e.call('projects:getJobStatus', job.id);
        const response = await e.api.globals.transport.fetch(status.data.url);
        if (!response.ok) throw Error('Export failed');
        const blob = await response.blob();
        return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.readAsDataURL(blob);
        });
    });
    await writeFile(output + '/project.zip', Buffer.from(archive, 'base64'));
    await page.context().close();
    const fresh = await openEditor();
    console.log('new context, importing bytes', Buffer.from(archive, 'base64').length);
    await fresh.evaluate(async (data) => {
        const e = window.editor;
        if (e.api.globals.entities.list().some((entity) => entity.get('name') === 'Timeline'))
            throw Error('Dirty sandbox');
        const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'test.zip', {
            type: 'application/zip'
        });
        const upload = await e.call('projects:uploadExport', file, () => undefined);
        const job = await e.call('projects:importNew', upload.s3Key, window.config.self.id);
        const result = await e.call('projects:getJobStatus', job.id);
        if (result.status !== 'complete') throw Error('Import failed');
        const response = await e.call('projects:openStaged', result.data.project_id);
        if (!response.ok) throw Error('Open failed');
    }, archive);
    await fresh.waitForFunction(
        () =>
            window.editor?.api?.globals.entities?.list().some((e) => e.viewportEntity && e.get('name') === 'Timeline'),
        null,
        { timeout: 15000 }
    );
    const imported = await readAsset(fresh);
    assert.deepEqual(imported.data, data);
    assert.equal(await fresh.evaluate((id) => window.editor.api.globals.entities.get(id).get('name'), guid), 'Renamed');
    await launch(fresh, 'reimported');
    const restored = timelinePanel(fresh);
    if (await restored.panel.evaluate((el) => el.classList.contains('pcui-collapsed'))) await restored.toggle();
    await restored.select('Timeline');
    await restored.status('Loaded #');
    await restored.seek(2);
    await fresh.evaluate((guid) => {
        const entity = window.editor.api.globals.entities.get(guid);
        if (entity.viewportEntity.getLocalPosition().x !== 2) throw Error('Missing preview');
        entity.set('position', [7, ...entity.get('position').slice(1)]);
        if (entity.viewportEntity.getLocalPosition().x !== 7) throw Error('Stale restore');
    }, guid);
    await restored.seek(1);
    await fresh.evaluate((guid) => {
        const viewport = window.editor.api.globals.entities.get(guid).viewportEntity;
        if (viewport.getLocalPosition().x !== 0) throw Error('Missing preview after external edit');
        window.editor.call('scene:unload');
        if (viewport.getLocalPosition().x !== 7) throw Error('Unload cleanup');
    }, guid);
    console.log('External edit retained, scene unload restored');
    await fresh.context().close();
}

async function testTimelineConfig() {
    for (const enabled of [false, null]) {
        const page = await openEditor(enabled);
        page.setDefaultTimeout(5000);
        assert.equal(await page.locator('#layout-timeline, #layout-root.has-timeline').count(), 0);
        assert.ok(
            !(await page
                .locator('#layout-root')
                .evaluate((root) => getComputedStyle(root).gridTemplateAreas.includes('timeline')))
        );
        const assets = page.locator('#layout-assets');
        const header = assets.locator('.pcui-panel-header-title').first();
        await header.click();
        await assets.locator(':scope > .pcui-panel-content').waitFor({ state: 'hidden' });
        await header.click();
        await assets.locator(':scope > .pcui-panel-content').waitFor();
        await page.locator('#layout-hierarchy').getByText('Root', { exact: true }).first().click({ button: 'right' });
        await page.getByText('New Entity', { exact: true }).filter({ visible: true }).first().hover();
        await page.getByText('Particle System', { exact: true }).filter({ visible: true }).first().waitFor();
        assert.equal(await page.locator('.pcui-menu-item').getByText('Timeline', { exact: true }).count(), 0);
        await page.context().close();
    }
    console.log('Timeline disabled and absent: original layout, Assets collapse and hierarchy menu passed');
}

try {
    await testTimelineConfig();
    await testThreeTargets(openEditor, base);
    await testTransformPlayback(openEditor, base, doc);
    await testRoundTrip();
    await testRotationCapture();
    const intro = await openEditor();
    assert.equal(await intro.locator('#layout-root.has-timeline #layout-timeline').count(), 1);
    const marker = intro.locator('#layout-timeline .pcui-bubble .center');
    await marker.click({ timeout: 12000 });
    const guide = intro.locator('.pcui-overlay.bubble');
    await guide.locator('.pcui-panel-header-title', { hasText: 'Timeline' }).waitFor({ timeout: 3000 });
    await intro.screenshot({ path: output + '/timeline-guide.png' });
    await guide.getByText('GOT IT').click();
    await marker.waitFor({ state: 'detached' });
    await intro.evaluate(() => window.editor.call('editor:tips:reset'));
    await marker.waitFor({ timeout: 6000 });
    await intro.context().close();
    console.log('Timeline introduction, dismissal and reset passed');

    console.log('Chrome', browser.version());
    async function testKeyInspector() {
        const page = await openEditor();
        page.setDefaultTimeout(5000);
        const panel = page.locator('#layout-timeline');
        const click = timelinePanel(page).click;
        const select = (name) => page.locator('#layout-hierarchy').getByText(name, { exact: true }).first().click();
        await panel.locator('.pcui-panel-header').click();
        await select('Box');
        await click('Add instance');
        await click('Add key');
        const time = panel.getByLabel('Time (s)', { exact: true });
        await time.fill('2');
        await time.press('Enter');
        await click('Add key');
        await select('Light');
        const lane = panel.locator('.tl-track canvas');
        const key = async () => {
            const b = await lane.boundingBox();
            await page.mouse.click(b.x + 12 + (b.width - 24) / 3, b.y + b.height / 2);
        };
        const axis = (property) => page.locator('#layout-attributes [data-timeline-property="' + property + '"] input');
        const edit = async (property, value) => {
            const input = axis(property);
            await input.click();
            await input.fill(String(value));
            await input.press('Enter');
            await input.blur();
        };
        const snapshot = () =>
            page.evaluate(() => {
                const api = window.editor.api.globals;
                const box = api.entities.list().find((e) => e.get('name') === 'Box');
                const v = box.viewportEntity;
                return {
                    selected: api.selection.items.map((e) => e.get('name')),
                    scene: [box.get('position.0'), box.get('rotation.1'), box.get('scale.2')],
                    preview: [v.getLocalPosition().x, Math.round(v.getLocalEulerAngles().y), v.getLocalScale().z]
                };
            });
        await key();
        await axis('position.x').waitFor();
        assert.deepEqual((await snapshot()).selected, ['Box']);
        assert.equal(await page.locator('#layout-attributes .tl-key-value input').count(), 9);
        assert.equal(await page.locator('.tl-key-inspector .pcui-divider:visible').count(), 0);
        await page.evaluate(() => {
            const api = window.editor.api.globals;
            const pair = api.entities.list().filter((e) => ['Box', 'Light'].includes(e.get('name')));
            api.selection.set(pair, { history: false });
        });
        assert.equal((await snapshot()).selected.length, 2);
        await axis('position.x').waitFor({ state: 'hidden' });
        await key();
        await axis('position.x').waitFor();
        assert.deepEqual((await snapshot()).selected, ['Box']);
        await edit('position.x', 4);
        await edit('rotation.y', 35);
        await edit('scale.z', 2);
        assert.deepEqual(await snapshot(), { selected: ['Box'], scene: [0, 0, 1], preview: [4, 35, 2] });
        await page.keyboard.press('Control+z');
        assert.equal(await axis('scale.z').inputValue(), '1');
        await page.keyboard.press('Control+y');
        assert.equal(await axis('scale.z').inputValue(), '2');
        const checkbox = page.locator('#layout-attributes [data-timeline-property="enabled"]');
        const flags = () =>
            page.evaluate(() => {
                const box = window.editor.api.globals.entities.list().find((e) => e.get('name') === 'Box');
                return [box.get('enabled'), box.viewportEntity.enabled];
            });
        await checkbox.click();
        assert.deepEqual(await flags(), [true, false]);
        await page.keyboard.press('Control+z');
        assert.deepEqual(await flags(), [true, true]);
        await page.keyboard.press('Control+y');
        assert.deepEqual(await flags(), [true, false]);
        await click('Save');
        await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor({ timeout: 18000 });
        await click('Reload');
        await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
        await key();
        await axis('position.x').waitFor();
        assert.equal(await axis('position.x').inputValue(), '4');
        assert.equal(await axis('rotation.y').inputValue(), '35');
        assert.equal(await axis('scale.z').inputValue(), '2');
        assert.deepEqual(await flags(), [true, false]);
        const player = await page.context().newPage();
        await player.goto(base + '1');
        await player.waitForFunction(
            () => window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock
        );
        assert.deepEqual(
            await player.evaluate(() => {
                const root = window.editor.call('viewport:app').root;
                const script = root.findByName('Timeline').script.timelineGroup;
                const box = root.findByName('Box');
                const states = [1, 2, 3, 1, 2].map((s) => {
                    script.seek(s * 240000);
                    return box.enabled;
                });
                script.stop();
                return [...states, box.enabled];
            }),
            [true, false, false, true, false, true]
        );
        await player.close();
        for (const [second, state] of [
            [1, true],
            [3, false],
            [1, true]
        ]) {
            await time.fill(String(second));
            await time.press('Enter');
            assert.equal(await page.locator('[data-timeline-preview]').count(), 0);
            assert.deepEqual(await flags(), [true, state]);
        }
        await click('Play');
        await page.waitForFunction(() => {
            return !window.editor.call('viewport:app').root.findByName('Box').enabled;
        });
        await click('Pause');
        assert.deepEqual(await flags(), [true, false]);
        const bounds = await lane.boundingBox();
        await page.mouse.click(bounds.x + 12, bounds.y + bounds.height / 2);
        assert.deepEqual(await flags(), [true, true]);
        assert.equal(await axis('position.x').inputValue(), '0');
        assert.equal(await axis('rotation.y').inputValue(), '0');
        assert.equal(await axis('scale.z').inputValue(), '1');
        await key();
        assert.equal(await axis('position.x').inputValue(), '4');
        const sceneX = page.locator('#layout-attributes .pcui-numeric-input input:visible').first();
        assert.equal(await sceneX.inputValue(), '0');
        await sceneX.fill('3');
        await sceneX.press('Enter');
        assert.equal((await snapshot()).scene[0], 3);
        assert.equal(await axis('position.x').inputValue(), '4');
        await sceneX.fill('0');
        await sceneX.press('Enter');
        await lane.focus();
        await page.screenshot({ path: output + '/key-inspector.png' });
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.tl-key-value').count(), 0);
        const normal = page.locator('#layout-attributes .pcui-numeric-input input:visible').first();
        assert.equal(await normal.inputValue(), '0');
        await normal.fill('7');
        await normal.press('Enter');
        assert.equal((await snapshot()).scene[0], 7);
        assert.deepEqual(await flags(), [true, true]);
        assert.equal(await page.locator('[data-timeline-preview]').count(), 0);
        await page.context().close();
        console.log('Key Inspector hierarchy, 9 axes, scene isolation, history, reload, restore passed');
    }
    await testKeyGizmo(openEditor, output);
    await testKeyInspector();
    await testSceneEditing(openEditor);
    await testDockIntegration(openEditor, output);
    await testSaveFailures(openEditor, base);

    await testMenu();
    await testDock();
} finally {
    clearTimeout(timeout);
    await browser.close();
    await server.close();
}
