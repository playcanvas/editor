/* global window */
import assert from 'node:assert/strict';

import { timelinePanel } from './panel.mjs';

// Actor has a four-second interval with sound-only keys at 2s and 4s.
export async function authorCurves(page, saved) {
    const ui = timelinePanel(page);
    const lane = ui.panel.locator('.tl-track').nth(1).locator('canvas').first();
    const rect = await lane.boundingBox();
    await lane.click({ position: { x: 12 + ((rect.width - 24) * 5) / 30, y: 12 } });
    await page.locator('.tl-open-graph').click();
    const graph = page.locator('.tl-graph');
    const selectMode = async (name) => {
        const mode = page.locator('#layout-viewport > .tl-graph-mode');
        await mode.locator('.pcui-select-input-value').click();
        await mode.locator('.pcui-select-input-list').getByText(name, { exact: true }).click();
    };
    await selectMode('Bezier');
    await graph.getByText('Position Y', { exact: true }).click();
    await selectMode('Constant');
    await graph.getByText('Position Z', { exact: true }).click();
    await selectMode('Oscillator');
    await graph.getByLabel('Close graph editor').click();
    const last = saved.data.instances[1].keys[4].transform;
    last.curves.position.x = {
        mode: 'bezier',
        handles: 'aligned',
        in: last.curves.position.x.in,
        out: { weight: 1 / 3, slope: 0 }
    };
    last.curves.position.y = { mode: 'constant' };
    last.curves.position.z = { mode: 'oscillator', waveform: 'sine', scale: 1, freq: 1, offset: 0 };
    assert.deepEqual(await ui.save(), saved);
    await ui.click('Reload');
    await ui.status('Loaded #');
}

// Independent Bernstein values at u = 0, 1/4, 1/2, 3/4, 1, then a reverse seek.
const samples = [
    [1, -1],
    [1.625, -0.6875],
    [2.625, 0],
    [3.8125, 0.6875],
    [5, 1],
    [2.625, 0]
];
export async function graphSamples(page, label, preview = false) {
    const results = [];
    for (const [seconds, x] of samples) {
        if (preview) await timelinePanel(page).seek(seconds);
        const row = await page.evaluate(
            ({ tick, preview }) => {
                const root = (window.editor?.call('viewport:app') ?? window.pc.Application.getApplication()).root;
                if (!preview) {
                    const group = root.findByName('Timeline').script.timelineGroup;
                    group.pause();
                    group.seek(tick);
                    if (group.clock.tick !== tick) throw Error('Unexpected sample tick');
                }
                const actor = root.findByName('Actor');
                const bones = actor.findComponents('render').find((r) => r.meshInstances[0]?.skinInstance)
                    .meshInstances[0].skinInstance.bones;
                return {
                    tick,
                    position: actor.getLocalPosition().toArray(),
                    pose: bones.flatMap((b) => [
                        ...b.getLocalPosition().toArray(),
                        ...b.getLocalRotation().toArray(),
                        ...b.getLocalScale().toArray()
                    ])
                };
            },
            { tick: seconds * 240000, preview }
        );
        assert.ok(Math.abs(row.position[0] - x) < 1e-6, label + ' at ' + seconds + ': ' + row.position);
        assert.equal(row.position[1], seconds === 5 ? 0.5 : 0);
        assert.ok(Math.abs(row.position[2] - ((seconds - 1) / 4 + Math.sin(2 * Math.PI * (seconds - 1)))) < 1e-6);
        assert.equal(row.pose.length, 230);
        results.push(row);
    }
    assert.deepEqual(results[2], results[5]);
    assert.notDeepEqual(results[1].pose, results[2].pose);
    console.log(
        label,
        'graph samples',
        results.map((row) => row.position)
    );
    return results;
}
