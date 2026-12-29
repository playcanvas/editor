/* global window */
import assert from 'node:assert/strict';

import { launchBrowser, serve } from './environment.mjs';
import { timelinePanel, replaceDocument } from './panel.mjs';
import { populateSound } from './sound-fixture.mjs';

const tps = 240000;
const server = await serve();
const base = server.resolvedUrls.local[0];
const browser = await launchBrowser(['--mute-audio']);
const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    deviceScaleFactor: process.argv.includes('--hidpi') ? 2 : 1
});
const errors = [];
context.on('page', (page) => page.on('pageerror', (e) => errors.push(e.message)));
/** @returns {[number, number, number, number, number, boolean, number]} */
function pose() {
    const box = window.editor.call('viewport:app').root.findByName('Box');
    const { x, y, z } = box.getLocalPosition();
    const q = box.getLocalRotation();
    return [x, y, z, q.y, q.w, box.enabled, box.getLocalScale().z];
}
function expectedZ(elapsed) {
    if (elapsed === 5) return 5;
    const t = elapsed % 1.5;
    const gain = t < 0.5 ? 2 * t : Math.min(0.5, 1.5 - t);
    return elapsed + gain * Math.sin(2 * Math.PI * (elapsed - 0.125));
}
function check([x, y, z, qy, qw, enabled, scaleZ], tick) {
    const fraction = (tick / tps - 10) / 5;
    const elapsed = 5 * fraction;
    const phase = elapsed % 1;
    assert.ok(Math.abs(scaleZ - (1 + 4 * phase * (1 - phase) * 0.5 ** Math.floor(elapsed))) < 1e-5);
    const angle = 2 * Math.PI * fraction;
    assert.ok(enabled && Math.abs(qy * Math.sin(angle) + qw * Math.cos(angle)) > 0.999999);
    assert.ok(Math.abs(z - expectedZ(elapsed)) < 1e-5);
    assert.equal(y, fraction < 1 ? 2 : 9);
    // Independent Bernstein samples for u = 0, 1/4, 1/2, 3/4, 1.
    const expected = new Map([
        [0, 0],
        [0.15625, 1.5625],
        [0.40625, 5],
        [0.703125, 8.4375],
        [1, 10]
    ]);
    assert.ok(Math.abs(x - expected.get(fraction)) < 1e-5);
}
try {
    const page = await context.newPage();
    await page.goto(base + 'editor/scene/1?disableBubbles=true');
    await page.waitForFunction(() =>
        window.editor?.api?.globals.entities?.list().some((e) => e.viewportEntity && e.get('name') === 'Box')
    );
    await populateSound(page);
    const original = await page.evaluate(pose);
    const observer = () =>
        page.evaluate(() => {
            const e = window.editor.api.globals.entities.list().find((item) => item.get('name') === 'Box');
            return ['enabled', 'position', 'rotation', 'scale'].map((k) => e.get(k));
        });
    const baseline = await observer();
    const ui = timelinePanel(page);
    await ui.toggle();
    await ui.select('Box');
    await ui.click('Add instance');
    const saved = await ui.save();
    Object.assign(saved.data, { startTick: 10 * tps, endTick: 15 * tps, loop: false });
    saved.data.instances[0].keys = [
        {
            tick: 10 * tps,
            transform: {
                position: { x: 0, y: 2, z: 0 },
                scale: { z: 1 },
                rotation: { x: 0, y: 0, z: 0 },
                curves: { position: { x: { out: { weight: 0.125, slope: 0 } } } }
            }
        },
        { tick: 12 * tps, sound: { slot: 'pulse', durationTick: tps / 2 } },
        {
            tick: 15 * tps,
            transform: {
                position: { x: 10, y: 9, z: 5 },
                scale: { z: 1 },
                rotation: { x: 0, y: 720, z: 0 },
                curves: {
                    scale: { z: { mode: 'oscillator', waveform: 'bounce', scale: 1, freq: 1, decay: 0.5 } },
                    position: {
                        x: { mode: 'bezier', handles: 'aligned', in: { weight: 0.375, slope: 0 } },
                        y: { mode: 'constant' },
                        z: {
                            mode: 'oscillator',
                            waveform: 'sine',
                            scale: 1,
                            freq: 1,
                            offset: 0.125,
                            envelope: { attack: 0.5, decay: 0, sustain: 0.5, sustainLevel: 0.5, release: 0.5 }
                        }
                    }
                }
            }
        }
    ];
    await replaceDocument(page, saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
    // Force a real JSON update via the Timeline controls.
    const end = ui.panel.getByLabel('End (s)', { exact: true });
    await end.fill('16');
    await end.press('Enter');
    saved.data.endTick = 16 * tps;
    assert.deepEqual(await ui.save(), saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
    const seconds = [10, 12.03125, 15, 10.78125, 13.515625];
    for (const s of seconds) {
        await ui.seek(s);
        const actual = await page.evaluate(pose);
        console.log('Editor', s, actual);
        check(actual, s * tps);
        assert.deepEqual(await observer(), baseline);
    }
    await ui.toggle();
    assert.deepEqual(await page.evaluate(pose), original);
    const player = await context.newPage();
    await player.goto(base + '1');
    await player.waitForFunction(
        () =>
            window.editor?.call('viewport:app')?.root.findByName('Timeline')?.script?.timelineGroup?.clock?.tick >
            10 * 240000
    );

    const [tick, autoZ] = await player.evaluate(() => {
        const root = window.editor.call('viewport:app').root;
        return [
            root.findByName('Timeline').script.timelineGroup.clock.tick,
            root.findByName('Box').getLocalPosition().z
        ];
    });
    const elapsed = tick / tps - 10;
    assert.ok(Math.abs(autoZ - expectedZ(elapsed)) < 1e-5);

    console.log('Launcher autoplay', tick);
    const groupCommand = async (action, t) =>
        player.evaluate(
            ([method, time]) => {
                const group = window.editor.call('viewport:app').root.findByName('Timeline').script.timelineGroup;
                group[method](time);
            },
            [action, t]
        );
    await groupCommand('pause');
    for (const s of seconds) {
        await groupCommand('seek', s * tps);
        const actual = await player.evaluate(pose);
        console.log('Launcher', s, actual);
        check(actual, s * tps);
    }
    await groupCommand('stop');
    assert.deepEqual(await player.evaluate(pose), original);

    await player.close();
    await ui.toggle();
    // Recapturing a key replaces the values, but must keep its curve and sound.
    const last = saved.data.instances[0].keys[2];
    last.sound = { slot: 'pulse', durationTick: tps / 2 };
    await replaceDocument(page, saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
    await ui.seek(15);
    await ui.click('Add key');
    await ui.status('Unsaved');
    await page.reload();
    await ui.click('Recover draft');
    await ui.status('Unsaved');
    const recovered = await ui.save();
    assert.equal(recovered.id, saved.id);
    const key = recovered.data.instances[0].keys[2];
    assert.deepEqual(key.transform.curves, last.transform.curves);
    assert.deepEqual(key.sound, last.sound);
    assert.equal(key.transform.rotation.y, 720);
    await ui.click('Reload');
    await ui.status('Loaded #');
    assert.deepEqual(await ui.save(), recovered);
    console.log('Curve recapture, draft recovery and repeated save passed');

    await testGraphView(page, ui, recovered);
    const track = ui.panel.locator('.tl-track canvas').first();
    await track.waitFor();
    const rect = await track.boundingBox();
    await page.mouse.click(rect.x + 12 + ((rect.width - 24) * 5) / 6, rect.y + 12);
    await page.locator('.tl-open-graph').click();
    await page.locator('.tl-key-inspector').getByRole('checkbox', { name: 'Transform', exact: true }).click();
    await page.locator('.tl-graph').getByLabel('Close graph editor').click();
    await ui.status('Unsaved');
    const undo = () => page.evaluate(() => window.editor.api.globals.history.undo());
    await undo();
    await ui.seek(12.03125);
    check(await page.evaluate(pose), 12.03125 * tps);
    await page.evaluate(() => window.editor.api.globals.history.redo());
    const disabled = await ui.save();
    assert.deepEqual(disabled.data.instances[0].keys[2], { tick: 15 * tps, sound: last.sound });
    console.log('Transform removal, Undo and Redo passed');
    await editGraph(page, ui, recovered);
    await largeDrag(page, ui, structuredClone(recovered));
    // Reject unsafe slopes on reload before they can overflow during preview.
    saved.data.instances[0].keys[2].transform.curves.position.x.in.slope = Number.MAX_VALUE;
    await replaceDocument(page, saved);
    await ui.click('Reload');
    await ui.status('Invalid curve handle');
    assert.deepEqual(await page.evaluate(pose), original);
    assert.deepEqual(await observer(), baseline);
    console.log('Unsafe curve rejected on reload, scene restored');
    await replaceDocument(page, recovered);
    await ui.click('Reload');
    await ui.status('Loaded #');
    await track.click({ position: { x: 12 + ((rect.width - 24) * 5) / 6, y: 12 } });
    await page.locator('.tl-open-graph').click();
    const bounds = await page.locator('.tl-graph-canvas').boundingBox();
    const x = bounds.x + (bounds.width + 40) / 2;
    const y = bounds.y + 60 + (bounds.height - 60) / 2 - 100;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 20, { steps: 3 });
    await page.evaluate(async () => {
        const api = window.editor.api.globals;
        await api.entities.delete([api.entities.list().find((e) => e.get('name') === 'Box')]);
    });
    await page.mouse.up();
    await page.locator('.tl-graph').waitFor({ state: 'detached' });
    assert.equal(
        await page.evaluate(() => Object.keys(window.sessionStorage).some((k) => k.startsWith('timeline.draft.'))),
        false
    );
    console.log('Target deletion during drag discarded preview');
    assert.deepEqual(errors, []);
} finally {
    await browser.close();
    await server.close();
}

async function testGraphView(page, ui, original) {
    page.setDefaultTimeout(4500);
    const open = page.locator('.tl-open-graph');
    const graph = page.locator('.tl-graph');
    const canvas = page.locator('.tl-graph-canvas');
    const mode = page.locator('#layout-viewport > .tl-graph-mode');
    const track = ui.panel.locator('.tl-track canvas').first();
    const pick = async (seconds) => {
        const b = await track.boundingBox();
        await track.click({ position: { x: 12 + ((b.width - 24) * (seconds - 10)) / 6, y: 12 } });
    };
    const inspectorAligned = () => {
        const viewport = window.editor.call('layout.attributes').content.dom;
        const section = window.document.querySelector('.tl-key-inspector');
        return !!section && Math.abs(section.getBoundingClientRect().top - viewport.getBoundingClientRect().top) <= 1;
    };
    const resetInspector = async () => {
        await page.evaluate(() => {
            window.editor.call('layout.attributes').content.dom.scrollTop = 0;
        });
        assert.equal(await page.evaluate(inspectorAligned), false);
    };
    await pick(15);
    await page.waitForFunction(inspectorAligned);
    for (const action of ['Previous key', 'Next key']) {
        await resetInspector();
        await ui.click(action);
        await page.waitForFunction(inspectorAligned);
    }
    const inspectorAtTop = () => window.editor.call('layout.attributes').content.dom.scrollTop === 0;
    assert.equal(await page.evaluate(inspectorAtTop), false);
    await ui.select('Camera');
    await page.waitForFunction(inspectorAtTop);
    await pick(15);
    await page.waitForFunction(inspectorAligned);
    await ui.seek(13);
    await page.waitForFunction(inspectorAtTop);
    await ui.select('Camera');
    await ui.click('Add key');
    await page.waitForFunction(inspectorAligned);
    assert.equal(await graph.count(), 0);
    await page.evaluate(() => window.editor.api.globals.history.undo());
    await ui.status('Saved');
    await pick(15);
    const style = (button) =>
        button.evaluate((el) => {
            const css = window.getComputedStyle(el);
            return [css.font, css.color, css.backgroundColor, css.border, css.height, css.width];
        });
    const hierarchy = page.locator('#layout-hierarchy');
    const originalBounds = await hierarchy.boundingBox();
    const timelineStyle = await style(open);
    await checkGraphCleanup(page, open);
    await open.click();
    await canvas.waitFor();
    await page.screenshot({ path: 'test-results/graph-view.png' });
    const toolbar = page.locator('#layout-viewport .control-strip.top-right');
    assert.equal(await toolbar.isVisible(), false);
    await graph.getByText('Transform', { exact: true }).waitFor();
    await mode.locator('svg').waitFor();
    assert.equal(await hierarchy.isVisible(), false);
    assert.deepEqual(await graph.boundingBox(), originalBounds);
    assert.deepEqual(await canvas.boundingBox(), await page.locator('#layout-viewport').boundingBox());
    assert.ok((await graph.locator('.pcui-panel-header').innerText()).includes('GRAPH EDITOR'));
    for (const cls of ['top-left', 'bottom-left']) {
        const strip = page.locator('#layout-viewport .control-strip.' + cls);
        assert.ok(
            await strip.evaluate((e) => {
                const r = e.getBoundingClientRect();
                return e.contains(window.document.elementFromPoint(r.x + 12, r.y + 12));
            })
        );
    }
    assert.equal((await mode.locator('.pcui-select-input-value').innerText()).toLowerCase(), 'bezier');
    assert.equal(await graph.locator('[aria-pressed]').count(), 9);
    const camera = () => page.evaluate(() => window.editor.call('camera:current').getPosition().toArray());
    const before = await camera();
    const rect = await canvas.boundingBox();
    // The initial scale is 50 px per second and 20 px per value unit.
    const centerX = rect.x + (rect.width + 40) / 2;
    const span = 5 * 50;
    const x = centerX - span;
    const midY = rect.y + 60 + (rect.height - 60) / 2;
    const y = midY + span * 0.4;
    const hit = async (px, py, name) => {
        await page.mouse.move(px, py);
        assert.equal(await canvas.getAttribute('title'), name);
    };
    await hit(x - span / 3, y, 'in');
    await hit(centerX, midY - span * 0.4, 'B');
    await pick(10);
    const activateBezier = async () => {
        await mode.locator('.pcui-select-input-value').click();
        await mode.locator('.pcui-select-input-list').getByText('Bezier', { exact: true }).click();
    };
    await activateBezier();
    await hit(centerX - span / 3, y, 'in');
    await hit(centerX + span / 8, y, 'out');
    await page.mouse.down();
    await page.mouse.move(centerX + span / 8, y - 15, { steps: 3 });
    await page.mouse.up();
    await page.mouse.click(centerX, y, { button: 'right' });
    const free = page.getByText('Free', { exact: true }).last();
    await free.waitFor();
    assert.equal(await free.evaluate((el) => window.getComputedStyle(el).fontSize), '12px');
    await free.click();
    const savedFirst = await ui.save();
    const first = savedFirst.data.instances[0].keys[0].transform.curves.position.x;
    assert.deepEqual(Object.keys(first), ['mode', 'handles', 'in', 'out']);
    assert.equal(first.handles, 'free');
    assert.ok(first.out.slope > 0);
    assert.equal(first.in.slope, first.out.slope);
    assert.ok(await graph.isVisible());
    await hit(centerX + span / 8, y - 15, 'out');
    await ui.click('Reload');
    await ui.status('Loaded #');
    await pick(10);
    await open.click();
    await mode.locator('.pcui-select-input-value').filter({ hasText: 'Bezier' }).waitFor();
    await graph.getByLabel('Close graph editor').click();
    await replaceDocument(page, original);
    await ui.click('Reload');
    await ui.status('Loaded #');
    assert.deepEqual(await ui.save(), original);
    await pick(15);
    await open.click();
    await canvas.waitFor();
    await canvas.evaluate(
        (el) =>
            new Promise((resolve) =>
                new window.ResizeObserver((_, observer) => {
                    observer.disconnect();
                    resolve(el.width);
                }).observe(el)
            )
    );
    // Moving into the graph must not start Scene hover picking or a delayed label.
    const hover = await page.evaluateHandle(() => {
        let picked = false;
        const listener = window.editor.on('viewport:hover', (value) => {
            if (value) picked = true;
        });
        return () => {
            listener.unbind();
            return picked;
        };
    });
    await page.mouse.move(centerX, midY);
    await page.waitForTimeout(550);
    assert.equal(await hover.evaluate((read) => read()), false);
    await hover.dispose();
    assert.equal(await page.locator('.cursor-tooltip').isVisible(), false);
    await page.screenshot({ path: 'test-results/graph-layout/after-open.png' });
    await hit(centerX + span / 3, midY - span * 0.4, 'out');
    await hit(centerX - span * 0.375, midY - span * 0.4, 'in');
    await hit(x, y, 'A');
    // Use exact CSS-pixel deltas for the three horizontal navigation gestures.
    const wheel = async (deltaX, deltaY, modifiers = {}) => {
        const { prevented, labels } = await canvas.evaluate(
            (el, args) => {
                const rect = el.getBoundingClientRect();
                // Compare label text and screen coordinates on each axis.
                const ctx = el.getContext('2d');
                const labels = { time: [], value: [] };
                const draw = ctx.fillText;
                ctx.fillText = function (text, x, ...rest) {
                    if (text.endsWith('s')) labels.time.push([text, Math.round(x * 100)]);
                    else if (x < 40) labels.value.push([text, Math.round(rest[0] * 100)]);
                    draw.call(this, text, x, ...rest);
                };
                try {
                    const prevented = !el.dispatchEvent(
                        new window.WheelEvent('wheel', {
                            bubbles: true,
                            cancelable: true,
                            clientX: rect.left + (rect.width + 40) / 2,
                            clientY: rect.top + 90,
                            ...args
                        })
                    );
                    return { prevented, labels };
                } finally {
                    ctx.fillText = draw;
                }
            },
            { deltaX, deltaY, ...modifiers }
        );
        assert.ok(prevented);
        return labels;
    };
    const uniformRuler = await wheel(0, -200);
    assert.ok(uniformRuler.time.length > 2);
    const initialRuler = await wheel(0, 200);
    assert.ok(initialRuler.value.length > 1);
    const horizontalRuler = await wheel(0, -200, { shiftKey: true });
    assert.deepEqual(horizontalRuler.time, uniformRuler.time);
    assert.deepEqual(horizontalRuler.value, initialRuler.value);
    // A previous time-only zoom must not affect the value labels on the next uniform zoom.
    assert.deepEqual((await wheel(0, -200)).value, uniformRuler.value);
    assert.deepEqual((await wheel(0, 200)).value, initialRuler.value);
    await hit(centerX - span * Math.exp(0.3), y, 'A');
    await hit(centerX, midY - span * 0.4, 'B');
    assert.deepEqual((await wheel(0, 200, { shiftKey: true })).value, initialRuler.value);
    await hit(x, y, 'A');
    await wheel(0, 32, { ctrlKey: true });
    await hit(x - 32, y, 'A');
    await wheel(0, -32, { ctrlKey: true });
    await hit(x, y, 'A');
    await wheel(-45, 0);
    await hit(x + 45, y, 'A');
    await wheel(45, 0);
    await hit(x, y, 'A');
    // Chromium scales the injected wheel delta by the device pixel ratio.
    await page.mouse.wheel(0, -100 * (await page.evaluate(() => window.devicePixelRatio)));
    await page.evaluate(
        () => new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)))
    );
    await hit(x + 1, y, 'A');
    const handleDistance = span / 8;
    await hit(x + handleDistance * Math.exp(0.15), y, 'out');
    // Pan from the outgoing handle and from empty space, then undo the offset.
    const hx = x + handleDistance * Math.exp(0.15);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(hx + 25, y - 20, { steps: 3 });
    await page.mouse.up({ button: 'middle' });
    await hit(hx + 26, y - 20, 'out');
    await page.mouse.move(x + 75, y - 80);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x + 50, y - 60, { steps: 3 });
    await page.mouse.up({ button: 'middle' });
    await hit(x + 1, y, 'A');
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x + 36, y - 28, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await hit(x + 37, y - 28, 'A');
    await graph.getByText('Rotation Y', { exact: true }).click();
    await graph.getByText('Position X', { exact: true }).click();
    await hit(x + 37, y - 28, 'A');

    await pick(10);
    await hit(centerX, y - 28, 'B');
    await pick(12);
    await page.locator('.tl-graph-mode.pcui-disabled').waitFor();
    await hit(centerX - span * 0.4 * Math.exp(0.15), y - 28, 'A');
    await resetInspector();
    await ui.click('Previous key');
    await page.waitForFunction(inspectorAligned);
    await hit(centerX, y - 28, 'B');
    await resetInspector();
    await ui.click('Next key');
    await page.waitForFunction(inspectorAligned);
    await page.locator('.tl-graph-mode.pcui-disabled').waitFor();
    await hit(centerX - span * 0.4 * Math.exp(0.15), y - 28, 'A');
    await pick(15);
    await hit(centerX, midY - span * 0.4 - span * 0.8 * (Math.exp(0.15) - 1) - 28, 'B');
    await graph.getByText('Position Y', { exact: true }).click();
    assert.equal((await mode.locator('.pcui-select-input-value').innerText()).toLowerCase(), 'constant');
    await graph.getByText('Rotation Y', { exact: true }).click();
    assert.equal((await mode.locator('.pcui-select-input-value').innerText()).toLowerCase(), 'linear');
    assert.equal(await graph.getByText('(A has no value)').count(), 0);
    await graph.getByText('Scale X', { exact: true }).click();
    await graph.getByText('Position X', { exact: true }).click();
    await page.setViewportSize({ width: 1260, height: 790 });
    await page.waitForFunction((w) => window.document.querySelector('.tl-graph-canvas').clientWidth !== w, rect.width);
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.deepEqual(await camera(), before);
    await pick(10);
    assert.equal(await mode.locator('.pcui-select-input-value').innerText(), 'Linear');
    await pick(15);
    await page.locator('.tl-graph-mode:not(.pcui-disabled)').waitFor();
    // Adding a key after scrubbing keeps the same canvas, axis and graph selection history.
    await graph.getByText('Position Y', { exact: true }).click();
    const originalCanvas = await canvas.elementHandle();
    const ruler = await ui.panel.getByLabel('Timeline ruler').boundingBox();
    await page.mouse.move(ruler.x + 12 + ((ruler.width - 24) * 5) / 6, ruler.y + 10);
    await page.mouse.down();
    await page.mouse.move(ruler.x + ruler.width / 2, ruler.y + 10, { steps: 4 });
    await page.mouse.up();
    await resetInspector();
    await ui.click('Add key');
    await page.waitForFunction(inspectorAligned);
    const checkSelection = async (expected) => {
        assert.equal(Number(await ui.panel.getByLabel('Time (s)', { exact: true }).inputValue()), 13);
        assert.ok(await originalCanvas.evaluate((el) => el.isConnected), 'Add key must keep the graph open');
        assert.equal(await graph.getByText('Position Y', { exact: true }).getAttribute('aria-pressed'), 'true');
        assert.equal(await mode.locator('.pcui-select-input-value').innerText(), expected);
    };
    await checkSelection('Linear');
    await page.evaluate(() => window.editor.api.globals.history.undo());
    await checkSelection('Constant');
    await page.evaluate(() => window.editor.api.globals.history.redo());
    await checkSelection('Linear');
    await page.evaluate(() => window.editor.api.globals.history.undo());
    await ui.status('Saved');
    await originalCanvas.dispose();
    await ui.seek(11);
    // The orange playhead should span the center column as the timeline advances.
    const centered = () =>
        canvas.evaluate((el) => {
            const x = Math.floor((el.width + (40 * el.width) / el.clientWidth) / 2);
            const pixels = el.getContext('2d').getImageData(x - 1, 0, 3, el.height).data;
            let orange = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] > pixels[i + 1] + 40 && pixels[i + 1] > pixels[i + 2] + 15) orange++;
            }
            return orange > el.height / 3;
        });
    assert.equal(await centered(), false);
    await ui.click('Play');
    const timeInput = ui.panel.getByLabel('Time (s)', { exact: true });
    for (const time of [11.1, 11.5, 12.1]) {
        await page.waitForFunction(([input, t]) => Number(input.value) >= t, [await timeInput.elementHandle(), time]);
        assert.equal(await centered(), true);
    }
    await ui.click('Pause');
    await ui.seek(11);
    assert.equal(await centered(), false);
    await canvas.waitFor();
    await graph.getByLabel('Close graph editor').click();
    assert.equal(await toolbar.isVisible(), true);
    await graph.waitFor({ state: 'detached' });
    assert.deepEqual(await hierarchy.boundingBox(), originalBounds);
    await open.click();
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        const asset = api.assets.list().find((a) => a.get('type') === 'animstategraph');
        api.selection.set([asset], { history: false });
    });
    await graph.waitFor({ state: 'detached' });
    const animButton = page.locator('.asset-animstategraph-inspector-open-button:visible').first();
    await animButton.waitFor();
    assert.deepEqual(await style(animButton), timelineStyle);
    await pick(15);
    await open.click();
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        api.selection.set([api.entities.list().find((e) => e.get('name') === 'Camera')], { history: false });
    });
    await graph.waitFor({ state: 'detached' });
    await pick(15);
    await open.waitFor();
    assert.equal(await graph.count(), 0);
    await open.click();
    await ui.toggle();
    await graph.waitFor({ state: 'detached' });
    await ui.toggle();
    await track.waitFor();
    await pick(15);
    await open.click();
    await page.keyboard.down('Control');
    await pick(10);
    await page.keyboard.up('Control');
    assert.ok(await graph.isVisible());
    assert.ok(await open.isVisible());
    await graph.getByLabel('Close graph editor').click();
    await graph.waitFor({ state: 'detached' });
    await pick(12);
    await open.waitFor({ state: 'hidden' });
    await ui.status('Saved');
    const viewport = page.locator('#layout-viewport');
    const bounds = await viewport.boundingBox();
    const center = [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2];
    await page.mouse.move(center[0], center[1]);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(
        (pos) =>
            window.editor
                .call('camera:current')
                .getPosition()
                .toArray()
                .some((v, i) => Math.abs(pos[i] - v) > 0.0001),
        before
    );
    console.log('Graph viewport, axes, zoom, pan, playback and automatic close passed');
}

async function largeDrag(page, ui, fixture) {
    fixture.data.instances[0].keys = Array.from({ length: 10000 }, (_, i) => ({
        tick: (10 + i) * tps,
        transform: { position: { x: 0 }, curves: { position: { x: { mode: 'bezier' } } } }
    }));
    await replaceDocument(page, fixture);
    await ui.click('Reload');
    await ui.status('Loaded #');
    const track = ui.panel.locator('.tl-track canvas').first();
    const rect = await track.boundingBox();
    await track.click({ position: { x: 12 + ((rect.width - 24) * 5) / 6, y: 12 } });
    await page.locator('.tl-open-graph').click();
    const canvas = page.locator('.tl-graph-canvas');
    const bounds = await canvas.boundingBox();
    const x = bounds.x + (bounds.width + 40) / 2;
    const y = bounds.y + (bounds.height + 60) / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    const start = Date.now();
    await page.mouse.move(x, y - 20, { steps: 12 });
    await page.mouse.up();
    await ui.status('Unsaved');
    console.log('10,000 keys: 12 pointer moves and commit (ms)', Date.now() - start);
    assert.equal((await page.evaluate(pose))[0], 1);
    await page.evaluate(() => window.editor.api.globals.history.undo());
    await ui.status('Saved');
    assert.equal((await page.evaluate(pose))[0], 0);
    await ui.seek(10);
    await ui.click('Play');
    const playback = await ui.panel.getByLabel('Time (s)', { exact: true }).evaluate(async (input) => {
        const graph = window.document.querySelector('.tl-graph');
        const mode = window.document.querySelector('.tl-graph-mode');
        const frame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));
        await frame();
        await frame();
        let mutations = 0;
        const observer = new window.MutationObserver((records) => {
            mutations += records.length;
        });
        for (const el of [graph, mode]) observer.observe(el, { attributes: true, childList: true, subtree: true });
        const times = new Set();
        const start = window.performance.now();
        for (let i = 0; i < 30; i++) {
            await frame();
            times.add(input.value);
        }
        observer.disconnect();
        return { ms: Math.round(window.performance.now() - start), updates: times.size, mutations };
    });
    console.log('10,000 keys: playback over 30 frames', playback);
    await ui.click('Pause');
    assert.ok(playback.updates > 1);
    assert.equal(playback.mutations, 0);
    await page.locator('.tl-graph').getByLabel('Close graph editor').click();
}

async function editGraph(page, ui, fixture) {
    const T = 240000;
    const keys = fixture.data.instances[0].keys;
    // Unequal intervals. The shared point B carries a sound.
    keys.push({
        tick: 15.75 * T,
        transform: {
            position: { x: 12 },
            curves: { position: { x: { mode: 'bezier', in: { weight: 0.3, slope: 0 } } } }
        }
    });
    keys[2].transform.curves.position.x.out = { weight: 0.2, slope: 0 };
    await replaceDocument(page, fixture);
    await ui.click('Reload');
    await ui.status('Loaded #');
    const track = ui.panel.locator('.tl-track canvas').first();
    const bounds = await track.boundingBox();
    await track.click({ position: { x: 12 + ((bounds.width - 24) * 5) / 6, y: 12 } });
    await page.locator('.tl-open-graph').click();
    const graph = page.locator('.tl-graph');
    const mode = page.locator('#layout-viewport > .tl-graph-mode');
    const canvas = page.locator('.tl-graph-canvas');
    const rect = await canvas.boundingBox();
    // Adding a third point changes the range but not the scale.
    const h = rect.height - 60;
    const unit = 20;
    const w = 50 * 10;
    const bx = rect.x + (rect.width + 40) / 2;
    const ax = bx - w * 0.5,
        ay = rect.y + 60 + h / 2 + unit * 6;
    const by = ay - unit * 10;
    const undo = () => page.evaluate(() => window.editor.api.globals.history.undo());
    const redo = () => page.evaluate(() => window.editor.api.globals.history.redo());
    const current = () =>
        page.evaluate(() => {
            const id = Object.keys(window.sessionStorage).find((k) => k.startsWith('timeline.draft.'));
            return id ? JSON.parse(window.sessionStorage.getItem(id)).rows[0].doc.keys : null;
        });
    const drag = async (x, y, dx, dy, cancel = false) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 5 });
        if (cancel) await page.keyboard.press('Escape');
        await page.mouse.up();
    };
    await mode.locator('.pcui-select-input-value').click();
    await mode.locator('.pcui-select-input-list').getByText('Oscillator', { exact: true }).click();
    const sine = { mode: 'oscillator', waveform: 'sine', scale: 1, freq: 1, offset: 0 };
    const activeCurve = async () => (await current())[2].transform.curves.position.x;
    assert.deepEqual(await activeCurve(), sine);
    const dialog = page.getByRole('dialog', { name: 'Oscillator' });
    const openOscillator = async () => {
        await page.mouse.click(bx, by, { button: 'right' });
        await dialog.waitFor();
    };
    const wave = async (name) => {
        await dialog.locator('.pcui-select-input-value').click();
        await dialog.locator('.pcui-select-input-list').getByText(name, { exact: true }).click();
    };
    await openOscillator();
    await page.screenshot({ path: 'test-results/graph-oscillator.png' });
    const scale = dialog.getByLabel('Scale', { exact: true }),
        freq = dialog.getByLabel('Freq (Hz)', { exact: true });
    const offset = dialog.getByLabel('Offset (s)', { exact: true });
    assert.equal(Number(await offset.inputValue()), 0);
    const envelopeToggle = dialog.getByLabel('Envelope', { exact: true });
    const attack = dialog.getByLabel('Attack (s)');
    assert.equal(await attack.isVisible(), false);
    await envelopeToggle.click();
    for (const label of ['Attack (s)', 'Decay (s)', 'Sustain (s)', 'Release (s)']) {
        assert.equal(Number(await dialog.getByLabel(label, { exact: true }).inputValue()), 0.25);
    }
    assert.equal(Number(await dialog.getByLabel('Sustain level').inputValue()), 0.5);
    await attack.fill('0.4');
    await dialog.getByLabel('Sustain (s)').fill('1.5');
    await scale.fill('3');
    await freq.fill('7');
    await dialog.getByLabel('Sustain level').fill('2');
    await dialog.locator('.pcui-button.pcui-disabled').filter({ hasText: 'Apply' }).waitFor({ timeout: 2000 });
    await wave('Bounce');
    await wave('Sine');
    assert.equal(Number(await scale.inputValue()), 3);
    assert.equal(Number(await freq.inputValue()), 7);
    await scale.fill('1');
    await freq.fill('1');
    await dialog.getByLabel('Sustain level').fill('0.6');
    await page.setViewportSize({ width: 1100, height: 360 });
    await wave('Noise');
    assert.equal(await attack.isVisible(), true);
    await wave('Sine');
    const applyEnvelope = dialog.getByText('Apply', { exact: true });
    await applyEnvelope.scrollIntoViewIfNeeded();
    const applyBounds = await applyEnvelope.boundingBox();
    assert.ok(applyBounds.y >= 0 && applyBounds.y + applyBounds.height <= 360);
    await applyEnvelope.click();
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.deepEqual(await activeCurve(), {
        ...sine,
        envelope: { attack: 0.4, decay: 0.25, sustain: 1.5, sustainLevel: 0.6, release: 0.25 }
    });
    await openOscillator();
    assert.equal(Number(await attack.inputValue()), 0.4);
    await envelopeToggle.click();
    assert.equal(await attack.isVisible(), false);
    await dialog.getByText('Apply', { exact: true }).click();
    assert.deepEqual(await activeCurve(), sine);
    await undo();
    assert.equal((await activeCurve()).envelope.attack, 0.4);
    await undo();
    assert.deepEqual(await activeCurve(), sine);
    await openOscillator();
    await envelopeToggle.click();
    await wave('Bounce');
    assert.equal(await envelopeToggle.isVisible(), false);
    assert.equal(await attack.isVisible(), false);
    const decay = dialog.getByLabel('Decay', { exact: true });
    assert.equal(Number(await decay.inputValue()), 0.5);
    assert.equal(await offset.isVisible(), false);
    assert.equal(await dialog.getByLabel('Seed', { exact: true }).isVisible(), false);
    await decay.fill('1.1');
    await dialog.locator('.pcui-button.pcui-disabled').filter({ hasText: 'Apply' }).waitFor();
    await decay.fill('0.25');
    await scale.fill('3');
    await freq.fill('2');
    await wave('Noise');
    await wave('Bounce');
    assert.equal(Number(await decay.inputValue()), 0.25);
    assert.equal(Number(await scale.inputValue()), 3);
    assert.equal(Number(await freq.inputValue()), 2);
    await dialog.getByText('Apply', { exact: true }).click();
    const bounce = { mode: 'oscillator', waveform: 'bounce', scale: 3, freq: 2, decay: 0.25 };
    assert.deepEqual(await activeCurve(), bounce);
    await undo();
    assert.deepEqual(await activeCurve(), sine);
    await redo();
    assert.deepEqual(await activeCurve(), bounce);
    await undo();
    await openOscillator();
    await freq.fill('120001');
    await dialog.locator('.pcui-button.pcui-disabled').filter({ hasText: 'Apply' }).waitFor({ timeout: 2000 });
    await freq.fill('50');
    assert.equal(await dialog.locator('.pcui-button.pcui-disabled').count(), 0);
    await offset.fill('0.5');
    await wave('Noise');
    const seed = dialog.getByLabel('Seed', { exact: true });
    assert.equal(await offset.isVisible(), false);
    assert.equal(Number(await seed.inputValue()), 0);
    await page.screenshot({ path: 'test-results/graph-noise.png' });
    const noiseImage = await canvas.evaluate((el) => el.toDataURL());
    await seed.fill('42');
    assert.ok((await canvas.evaluate((el) => el.toDataURL())) !== noiseImage);
    await dialog.getByText('Apply', { exact: true }).click();
    const noise = { mode: 'oscillator', waveform: 'noise', scale: 0.1, freq: 100, seed: 42 };
    assert.deepEqual(await activeCurve(), noise);
    await openOscillator();
    assert.equal(Number(await seed.inputValue()), 42);
    await wave('Sine');
    assert.equal(await seed.isVisible(), false);
    assert.ok(await offset.isVisible());
    await wave('Noise');
    assert.equal(Number(await seed.inputValue()), 42);
    assert.equal(Number(await scale.inputValue()), 0.1);
    assert.equal(Number(await freq.inputValue()), 100);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await activeCurve(), noise);
    await undo();
    assert.deepEqual(await activeCurve(), sine);
    await redo();
    assert.deepEqual(await activeCurve(), noise);
    await undo();
    await page.mouse.click(ax, ay);
    await openOscillator();
    await dialog.getByLabel('Close oscillator').click();
    assert.deepEqual(await activeCurve(), sine);
    await openOscillator();
    await wave('Square');
    await dialog.getByText('Cancel', { exact: true }).click();
    assert.deepEqual(await activeCurve(), sine);
    await openOscillator();
    for (const name of ['Sawtooth', 'Noise', 'Triangle']) await wave(name);
    assert.equal(Number(await scale.inputValue()), 1);
    assert.equal(Number(await freq.inputValue()), 1);
    const image = () => canvas.evaluate((el) => el.toDataURL());
    const beforePreview = await image();
    await scale.fill('2');
    await freq.fill('3');
    const beforeOffset = await image();
    await offset.fill('-0.125');
    assert.ok((await image()) !== beforeOffset);
    assert.ok((await image()) !== beforePreview);
    assert.deepEqual(await activeCurve(), sine);
    await wave('Square');
    assert.equal(Number(await scale.inputValue()), 2);
    assert.equal(Number(await freq.inputValue()), 3);
    await wave('Noise');
    await scale.fill('0.3');
    await freq.fill('75');
    await wave('Triangle');
    assert.equal(Number(await scale.inputValue()), 2);
    assert.equal(Number(await freq.inputValue()), 3);
    assert.equal(Number(await offset.inputValue()), -0.125);
    await wave('Noise');
    assert.equal(Number(await scale.inputValue()), 0.3);
    assert.equal(Number(await freq.inputValue()), 75);
    await wave('Triangle');
    await dialog.getByText('Apply', { exact: true }).click();
    const triangle = { mode: 'oscillator', waveform: 'triangle', scale: 2, freq: 3, offset: -0.125 };
    assert.deepEqual(await activeCurve(), triangle);
    await undo();
    assert.deepEqual(await activeCurve(), sine);
    await redo();
    assert.deepEqual(await activeCurve(), triangle);
    await undo();
    await undo();
    await ui.status('Saved');
    console.log('Oscillator menu, defaults, preview, Escape, Cancel, Apply, Undo and Redo passed');
    // A selection change during capture must discard the transient edit.
    await page.mouse.move(bx, by);
    await page.mouse.down();
    await page.mouse.move(bx, by + 24, { steps: 3 });
    await page.evaluate(() => window.editor.api.globals.selection.set([], { history: false }));
    await graph.waitFor({ state: 'detached' });
    await page.mouse.up();
    assert.equal(await current(), null);
    await track.click({ position: { x: 12 + ((bounds.width - 24) * 5) / 6, y: 12 } });
    await page.locator('.tl-open-graph').click();
    await mode.locator('.pcui-select-input-value').click();
    await mode.locator('.pcui-select-input-list').getByText('Constant', { exact: true }).click();
    assert.deepEqual((await current())[2].transform.curves.position.x, { mode: 'constant' });
    await undo();
    assert.equal((await mode.locator('.pcui-select-input-value').innerText()).toLowerCase(), 'bezier');
    await redo();
    assert.equal((await mode.locator('.pcui-select-input-value').innerText()).toLowerCase(), 'constant');
    await mode.locator('.pcui-select-input-value').click();
    await mode.locator('.pcui-select-input-list').getByText('Linear', { exact: true }).click();
    await mode.locator('.pcui-select-input-value').click();
    assert.deepEqual((await current())[2].transform.curves.position.x, { mode: 'linear' });
    await mode.locator('.pcui-select-input-list').getByText('Bezier', { exact: true }).click();
    assert.equal((await current())[2].transform.curves.position.x.in.weight, 1 / 3);
    await undo();
    await undo();
    await undo();
    await ui.status('Saved');
    // Edit a third point outside the initially selected interval without reopening the graph.
    const cx = bx + w * 0.075,
        cy = by - unit * 2;
    await page.screenshot({ path: 'test-results/graph-multiple.png' });
    await page.mouse.move(cx, cy);
    assert.equal(await canvas.getAttribute('title'), '15.75s');
    await drag(cx, cy, 0, 16);
    assert.ok((await current())[3].transform.position.x < 12);
    await undo();
    await page.mouse.click(bx, by);
    await ui.status('Saved');
    // C only has X. Switching axes must keep B active without moving C later.
    await page.mouse.click(cx, cy);
    await page.keyboard.down('Control');
    await page.mouse.click(bx, by);
    await page.keyboard.up('Control');
    await graph.getByText('Position Y', { exact: true }).click();
    await graph.getByText('Position X', { exact: true }).click();
    await drag(bx, by, 0, 10);
    assert.ok((await current())[2].transform.position.x < 10);
    assert.equal((await current())[3].transform.position.x, 12, 'axis switch must release hidden points');
    await undo();
    // The left handle uses the current interval at the start of the track.
    await drag(ax - w / 6, ay, 0, -16);
    const aCurve = (await current())[0].transform.curves.position.x;
    assert.ok(aCurve.in.slope < 0);
    assert.equal(aCurve.in.slope, aCurve.out.slope);
    await undo();
    // The right handle uses the following 0.75 s interval, not the visible 5 s.
    await drag(bx + ((w * 0.5 * 0.75) / 5) * 0.2, by, 0, 16);
    const bCurve = (await current())[2].transform.curves.position.x;
    assert.ok(bCurve.out.slope < 0);
    assert.equal(bCurve.out.slope, bCurve.in.slope);
    await undo();
    const inputX = bx - w * 0.5 * 0.375;
    await drag(inputX, by, -w * 0.25, 0);
    assert.equal((await current())[2].transform.curves.position.x.in.weight, 0.5);
    await undo();
    await drag(inputX, by, 8, 24, true);
    assert.equal(await current(), null);
    await drag(inputX, by, 8, 24);
    let curve = (await current())[2].transform.curves.position.x;
    assert.ok(curve.in.slope > 0);
    assert.equal(curve.in.slope, curve.out.slope);
    assert.equal(curve.out.weight, 0.2);
    await undo();
    await page.mouse.click(bx, by, { button: 'right' });
    await page.getByText('Free', { exact: true }).last().click();
    await drag(inputX, by, 8, 24);
    curve = (await current())[2].transform.curves.position.x;
    assert.equal(curve.handles, 'free');
    assert.equal(curve.out.slope, 0);
    assert.ok(curve.in.slope > 0);
    await page.mouse.click(bx, by, { button: 'right' });
    await page.getByText('Aligned', { exact: true }).last().click();
    curve = (await current())[2].transform.curves.position.x;
    assert.equal(curve.in.slope, curve.out.slope);
    await undo();
    await undo();
    await undo();
    await ui.status('Saved');
    await drag(ax + w * 0.5 * 0.125, ay, 12, -16);
    assert.ok((await current())[0].transform.curves.position.x.out.slope > 0);
    await undo();
    await drag(ax, ay, (w * 0.5 * 2) / 5, -10);
    assert.equal(await current(), null, 'collision must discard both deltas');
    await page.keyboard.down('Shift');
    await drag(ax, ay, 4, -24);
    await page.keyboard.up('Shift');
    let state = await current();
    assert.equal(state[0].tick, 10 * T);
    assert.ok(state[0].transform.position.x > 0);
    assert.equal(state[2].transform.position.x, 10);
    await undo();
    await page.keyboard.down('Shift');
    await drag(bx, by, (-w * 0.5) / 10, 5);
    await page.keyboard.up('Shift');
    const single = await current();
    assert.equal(single[2].tick, 14.5 * T);
    assert.equal(single[2].transform.position.x, 10);
    assert.equal(single[2].sound.slot, 'pulse');
    assert.equal(single[0].tick, 10 * T);
    await undo();
    await drag(bx, by, (w * 0.5) / 5, 10);
    assert.equal(await current(), null, 'must not cross next transform');
    await page.mouse.click(ax, ay);
    await page.keyboard.down('Control');
    await page.mouse.click(bx, by);
    await page.keyboard.up('Control');
    await drag(bx, by, (-w * 0.5) / 10, 12);
    state = await current();
    assert.equal(state[2].tick, 14.5 * T);
    assert.equal(state[0].tick, 9.5 * T);
    assert.equal(state[1].tick, 12 * T);
    assert.equal(state[2].sound.slot, 'pulse');
    assert.ok(Math.abs(state[2].transform.position.x - state[0].transform.position.x - 10) < 1e-6);
    await undo();
    await ui.status('Saved');
    await redo();
    assert.equal((await current())[2].tick, 14.5 * T);
    await drag(bx - w * 0.05, by + 12, 0, -10);
    const repeated = await current();
    assert.ok(repeated[0].transform.position.x > state[0].transform.position.x);
    assert.ok(repeated[2].transform.position.x > state[2].transform.position.x);
    await undo();
    await page.mouse.click(bx - w * 0.05, by + 12, { button: 'right' });
    await page.getByText('Free', { exact: true }).last().click();
    state = await current();
    assert.equal(state[2].transform.curves.position.x.handles, 'free');
    await page.reload();
    await ui.click('Recover draft');
    await ui.status('Unsaved');
    const result = await ui.save();
    assert.deepEqual(result.data.instances[0].keys, state);
    await ui.click('Reload');
    await ui.status('Loaded #');
    assert.deepEqual(await ui.save(), result);
    await track.click({ position: { x: 12 + ((bounds.width - 24) * 4.5) / 6, y: 12 } });
    await page.locator('.tl-open-graph').click();
    const reopened = await canvas.boundingBox();
    const low = state[0].transform.position.x;
    const high = state.at(-1).transform.position.x;
    await page.keyboard.down('Control');
    await page.mouse.click(
        reopened.x + (reopened.width + 40) / 2 - 250,
        reopened.y + (reopened.height + 60) / 2 + (high - low) * 10
    );
    await page.keyboard.up('Control');
    await ui.click('Delete key');
    await graph.waitFor({ state: 'detached' });
    assert.deepEqual(
        await current(),
        state.filter((key) => key.tick !== 14.5 * T && key.tick !== 9.5 * T)
    );
    await undo();
    await ui.status('Saved');
    assert.deepEqual(await ui.save(), result);
    // A clip and its Transform share a key. Graph Delete must target the entire key.
    const sounds = ui.panel.locator('.tl-sounds').first();
    if (!(await sounds.isVisible())) await ui.panel.locator('.tl-expand').first().click();
    const strip = await sounds.boundingBox();
    await sounds.click({ position: { x: 12 + ((strip.width - 24) * 4.75) / 6, y: 16 } });
    await page.locator('.tl-open-graph').click();
    const area = await canvas.boundingBox();
    await page.mouse.click(
        area.x + (area.width + 40) / 2,
        area.y + (area.height + 60) / 2 + ((high + low) / 2 - state[2].transform.position.x) * 20
    );
    await page.keyboard.press('Delete');
    await ui.status('Unsaved');
    assert.deepEqual(
        await current(),
        state.filter((key) => key.tick !== 14.5 * T),
        'graph Delete after clip selection'
    );
    await undo();
    await ui.status('Saved');
    assert.deepEqual(await ui.save(), result);
    console.log('Graph edits, cancellation, movement, draft recovery, deletion, undo and save passed');
}

async function checkGraphCleanup(page, open) {
    const session = await page.context().newCDPSession(page);
    try {
        const { result } = await session.send('Runtime.evaluate', { expression: 'window' });
        const count = async () => {
            const { listeners } = await session.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
            return ['resize', 'blur'].map((name) => listeners.filter((item) => item.type === name).length);
        };
        const close = page.locator('.tl-graph').getByLabel('Close graph editor');
        await open.click();
        await close.click();
        const before = await count();
        await open.click();
        const during = await count();
        assert.deepEqual(
            during,
            before.map((n) => n + 1)
        );
        await close.click();
        for (let i = 1; i < 50; i++) {
            await open.click();
            await close.click();
        }
        const after = await count();
        console.log('50 graph cycles: window [resize, blur]', { before, during, after });
        assert.deepEqual(after, before);
        assert.equal(await page.locator('.tl-graph, .tl-graph-mode, .tl-graph-warning').count(), 0);
    } finally {
        await session.detach();
    }
}
