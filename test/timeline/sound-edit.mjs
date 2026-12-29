/* global window, document */
import assert from 'node:assert/strict';

export async function editSound(page, ui, context, openLauncher, report) {
    const { panel, click, save } = ui;
    const row = panel.locator('.tl-track').nth(1);
    const expand = row.locator('.tl-expand');
    const sounds = row.locator('.tl-sounds');
    const keys = row.locator('canvas').first();
    const inspector = page.locator('.tl-sound-inspector');
    const choose = async (label, name) => {
        const input = inspector.getByLabel(label, { exact: true });
        await input.locator('.pcui-select-input-value').click();
        await input.locator('.pcui-select-input-list').getByText(name, { exact: true }).click();
    };
    const number = async (label, value) => {
        const field = inspector.getByLabel(label, { exact: true });
        await field.fill(String(value));
        await field.press('Enter');
    };
    const point = async (canvas, s, lane = 0) => {
        const rect = await canvas.boundingBox();
        return [rect.x + 12 + ((rect.width - 24) * s) / 6, rect.y + (canvas === keys ? 12 : lane * 32 + 16)];
    };
    const pick = async (name) => page.locator('.tl-slot-menu').getByText(name, { exact: true }).click();
    const add = async (time, name) => {
        await page.mouse.dblclick(...(await point(sounds, time)));
        await pick(name);
        await inspector
            .getByLabel('Slot', { exact: true })
            .locator('.pcui-select-input-value')
            .filter({ hasText: name })
            .waitFor();
    };
    const move = async (from, to, lane = 0, escape = false) => {
        await page.mouse.move(...(await point(sounds, from, lane)));
        await page.mouse.down();
        await page.mouse.move(...(await point(sounds, to, lane)), { steps: 6 });
        if (escape) await page.keyboard.press('Escape');
        await page.mouse.up();
    };
    const undo = () => page.evaluate(() => window.editor.api.globals.history.undo());
    const redo = () => page.evaluate(() => window.editor.api.globals.history.redo());
    const T = 240000;
    assert.equal(await sounds.count(), 0);
    await expand.click();
    await sounds.waitFor();
    assert.ok((await row.locator('.tl-bands').boundingBox()).y < (await sounds.boundingBox()).y);
    await click('Add key');
    await ui.select('Box');
    await page.mouse.click(...(await point(keys, 0)));
    const anim = page.locator('.tl-anim-inspector').getByRole('checkbox', { name: 'Anim', exact: true });
    const timeline = page.locator('.tl-key-inspector');
    const header = timeline.locator('.pcui-panel-header');
    const checkJump = async () => {
        await anim.waitFor();
        await page.waitForFunction(
            () => {
                const viewport = window.editor.call('layout.attributes').content.dom;
                const top = document.querySelector('.tl-key-inspector .pcui-panel-header').getBoundingClientRect().top;
                return Math.abs(top - viewport.getBoundingClientRect().top) <= 1;
            },
            null,
            { timeout: 2500 }
        );
    };
    const scrollUp = () =>
        page.evaluate(() => {
            window.editor.call('layout.attributes').content.dom.scrollTop = 0;
        });
    await checkJump();
    assert.equal(await header.count(), 1);
    assert.equal((await header.innerText()).trim().toUpperCase(), 'TIMELINE');
    const dividers = timeline.locator('.pcui-divider:visible');
    assert.equal(await dividers.count(), 2);
    for (const section of ['anim', 'sound']) {
        const divider = timeline.locator('.tl-' + section + '-inspector > .pcui-divider:first-child');
        assert.equal((await divider.boundingBox()).height, 1);
    }
    await header.click();
    await anim.waitFor({ state: 'hidden' });
    await scrollUp();
    await page.mouse.click(...(await point(keys, 0)));
    await checkJump();
    await anim.click();
    const toggle = inspector.getByRole('checkbox', { name: 'Sound', exact: true });
    await toggle.click();
    await choose('Slot', 'effectA');
    const labels = ['Clip In (s)', 'Volume', 'Pan', 'Fade In (s)', 'Fade Out (s)', 'Pitch', 'Loop'];
    let previousY = -Infinity;
    for (const label of labels) {
        const { y } = await inspector.getByLabel(label, { exact: true }).boundingBox();
        assert.ok(y > previousY, 'Unexpected Sound field order at ' + label);
        previousY = y;
    }
    await choose('Loop', 'Off');
    await choose('Slot', 'effectB');
    await inspector
        .getByLabel('Slot', { exact: true })
        .locator('.pcui-select-input-value')
        .filter({ hasText: 'effectB' })
        .waitFor();
    await toggle.click();
    await toggle.click();
    await choose('Slot', 'effectA');
    await choose('Loop', 'On');
    await number('Volume', 0.7);
    await number('Pitch', 1.25);
    await number('Fade In (s)', 0.05);
    await number('Fade Out (s)', 0.1);
    const data = async () => (await save()).data.instances[1].keys;
    const initial = await data();
    assert.ok(initial[0].transform.position);
    assert.ok(initial[0].anim.state);
    const effect = initial[0].sound;
    assert.equal(effect.loop, true);
    assert.equal(effect.volume, 0.7);
    assert.equal(effect.pitch, 1.25);
    assert.ok(!('speed' in effect));
    assert.equal(effect.fadeInTick, 12000);
    assert.equal(effect.fadeOutTick, 24000);
    await move(effect.durationTick / T - 0.012, 4);
    assert.equal((await data())[0].sound.durationTick, 4 * T);
    await add(1, 'effectB');
    await add(3, 'effectB');
    const authored = await data();
    console.log('UI authored', JSON.stringify(authored.map((k) => [k.tick, k.sound])));
    assert.deepEqual(
        authored.map((k) => k.tick),
        [0, T, 3 * T]
    );
    assert.equal(authored[1].transform, undefined);
    assert.equal(authored[1].sound.slot, 'effectB');
    const transform = page.locator('.tl-transform-inspector').getByRole('checkbox', { name: 'Transform', exact: true });
    await page.mouse.click(...(await point(keys, 1)));
    await transform.click();
    const activated = (await data())[1];
    assert.deepEqual(activated.sound, authored[1].sound);
    assert.deepEqual(Object.keys(activated.transform), ['enabled', 'position', 'rotation', 'scale']);
    await page.mouse.click(...(await point(keys, 1)));
    await transform.click();
    assert.deepEqual(await data(), authored);
    assert.equal((await sounds.boundingBox()).height, 64);
    assert.ok(
        await sounds.evaluate((canvas) => {
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            return data.some((v, i) => i % 4 === 0 && v === 119 && data[i + 1] === 203 && data[i + 2] === 188);
        })
    );
    await scrollUp();
    await page.mouse.click(...(await point(row.locator('.tl-bands'), 0.4)));
    await checkJump();
    await scrollUp();
    await page.mouse.click(...(await point(sounds, 1.2, 1)));
    await checkJump();
    await page.screenshot({ path: 'test-results/timeline/sound-edit.png' });
    await page.keyboard.down('Control');
    await page.mouse.click(...(await point(sounds, 3.2, 1)));
    await page.keyboard.up('Control');
    await scrollUp();
    await move(3.2, 3.7, 1);
    assert.equal(await page.evaluate(() => window.editor.call('layout.attributes').content.dom.scrollTop), 0);
    assert.deepEqual(
        (await data()).map((k) => k.tick),
        [0, 1.5 * T, 3.5 * T]
    );
    await undo();
    await move(1.2, 3.2, 1);
    assert.deepEqual(await data(), authored);
    await move(1.2, 0.2, 1);
    assert.deepEqual(await data(), authored);
    await page.mouse.click(...(await point(keys, 0)));
    await toggle.click();
    const cleared = await data();
    assert.equal(cleared[0].sound, undefined);
    assert.deepEqual(cleared[0].anim, authored[0].anim);
    assert.deepEqual(cleared[0].transform, authored[0].transform);
    await undo();
    await page.mouse.click(...(await point(keys, 0)));
    await anim.click();
    const withoutAnim = await data();
    assert.equal(withoutAnim[0].anim, undefined);
    assert.deepEqual(withoutAnim[0].sound, authored[0].sound);
    await undo();
    await page.mouse.click(...(await point(sounds, 1.2, 1)));
    await number('Duration (s)', 1);
    await ui.status('Clip exceeds source');
    assert.deepEqual(await data(), authored);
    await page.mouse.move(...(await point(sounds, 1.2, 1)));
    await page.mouse.down();
    await page.mouse.move(...(await point(sounds, 2.2, 1)), { steps: 4 });
    await sounds.dispatchEvent('pointercancel', { pointerId: 1 });
    await page.mouse.up();
    assert.deepEqual(await data(), authored);
    await move(1.2, 2.2, 1, true);
    assert.deepEqual(await data(), authored);
    await move(1.2, 2.2, 1);
    assert.equal((await data())[1].tick, 2 * T);
    await undo();
    assert.deepEqual(await data(), authored);
    await redo();
    assert.equal((await data())[1].tick, 2 * T);
    await undo();
    await move(0.012, 0.5);
    const trimmed = await data();
    assert.equal(trimmed[0].sound, undefined);
    assert.equal(trimmed[1].sound.durationTick, 3.5 * T);
    assert.equal(trimmed[1].sound.clipInTick, (T / 2) * effect.pitch);
    await undo();
    await page.mouse.click(...(await point(sounds, 0.7)));
    await page.keyboard.press('Delete');
    const removed = await data();
    assert.equal(removed[0].sound, undefined);
    assert.deepEqual(removed[0].transform, authored[0].transform);
    await undo();
    assert.deepEqual(await data(), authored);
    await click('Reload');
    await ui.status('Loaded #');
    assert.deepEqual(await data(), authored);
    await ui.seek(0);
    assert.equal(await panel.getByRole('button', { name: 'Audio preview' }).getAttribute('aria-pressed'), 'false');
    await click('Audio preview');
    await click('Play');
    await page.waitForTimeout(1300);
    await click('Pause');
    const preview = await report(page);
    assert.ok(preview.starts.some((s) => s.duration < 0.5));
    assert.ok(preview.starts.some((s) => s.playbackRate === effect.pitch));
    await ui.toggle();
    await page.setViewportSize({ width: 980, height: 720 });
    await ui.toggle();
    await expand.click();
    await sounds.waitFor();
    assert.equal(await sounds.evaluate((c) => c.width === Math.round(c.clientWidth * window.devicePixelRatio)), true);
    const player = await context.newPage();
    await openLauncher(player);
    await player.waitForTimeout(3350);
    const starts = (await report(player)).starts;
    console.log('UI authored Launcher starts', starts);
    assert.equal(starts.length, 3);
    assert.ok(starts.some((s) => s.playbackRate === effect.pitch));
    assert.equal(starts.filter((s) => s.duration < 0.5).length, 2);
    await player.close();
    await page.bringToFront();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.mouse.click(...(await point(sounds, 0.7)));
    await number('Pan', 0.25);
    await ui.status('Unsaved');
    await page.reload();
    await click('Recover draft');
    await ui.status('Unsaved');
    const recovered = await data();
    assert.equal(recovered[0].sound.pan, 0.25);
    assert.deepEqual(recovered.slice(1), authored.slice(1));
    assert.equal(await panel.getByRole('button', { name: 'Audio preview' }).getAttribute('aria-pressed'), 'false');
    console.log('Sound draft recovered, preview permission reset');
}
