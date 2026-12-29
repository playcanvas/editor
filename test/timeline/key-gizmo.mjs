/* global document, window, requestAnimationFrame, PointerEvent */
import assert from 'node:assert/strict';

import { timelinePanel } from './panel.mjs';

async function dragGizmo(page, type, read, cancel = null) {
    await page.locator('[data-toolbar-id="gizmo-' + type + '"]').click();
    const coords = await page.evaluate(async (type) => {
        const e = window.editor,
            app = e.call('viewport:app');
        e.call('viewport:render');
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const root = app.root.findByName('gizmo:' + type);
        const rect = document.querySelector('#canvas-3d').getBoundingClientRect();
        const camera = e.call('camera:current').camera.camera;
        const project = (v) => {
            const p = camera.worldToScreen(v, rect.width, rect.height);
            return [rect.left + p.x, rect.top + p.y];
        };
        const origin = root.getPosition().clone();
        const centre = project(origin);
        let handle;
        if (type === 'rotate') {
            const radius = root.getLocalScale().x * 0.5;
            origin.x += radius / Math.sqrt(2);
            origin.z += radius / Math.sqrt(2);
            handle = project(origin);
        } else handle = project(root.findByName(type === 'translate' ? 'head:x' : 'box:y').getPosition());
        const dx = handle[0] - centre[0],
            dy = handle[1] - centre[1];
        const d = Math.hypot(dx, dy);
        return { handle, move: type === 'rotate' ? [35, 0] : [(dx / d) * 32, (dy / d) * 32] };
    }, type);
    const [x, y] = coords.handle;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + coords.move[0], y + coords.move[1], { steps: 9 });
    const live = await read();
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    if (cancel === 'pointercancel') await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')));
    if (cancel === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
    return live;
}

export async function testKeyGizmo(openEditor, output) {
    const page = await openEditor();
    page.setDefaultTimeout(6000);
    const panel = page.locator('#layout-timeline');
    const click = timelinePanel(page).click;
    await panel.locator('.pcui-panel-header').click();
    await page.locator('#layout-hierarchy').getByText('Box', { exact: true }).first().click();
    await click('Add instance');
    await click('Add key');
    const time = panel.getByLabel('Time (s)', { exact: true });
    await time.fill('2');
    await time.press('Enter');
    await click('Add key');
    const key = async () => {
        const b = await panel.locator('.tl-track canvas').boundingBox();
        await page.mouse.click(b.x + 12 + (b.width - 24) / 3, b.y + b.height / 2);
        await page.locator('.tl-key-value').first().waitFor();
    };
    await key();
    const before = await page.evaluate(() => {
        const api = window.editor.api.globals;
        const box = api.entities.list().find((e) => e.get('name') === 'Box');
        window['gizmoActions'] = [];
        api.history.on('add', (name) => window['gizmoActions'].push(name));
        window['gizmoWrites'] = [];
        box.observer.on('*:set', (p) => {
            if (/^(position|rotation|scale)/.test(p)) window['gizmoWrites'].push(p);
        });
        return JSON.stringify(box.json());
    });
    const history = () => page.evaluate(() => window['gizmoActions'].length);
    const read = () =>
        page.evaluate(() =>
            Object.fromEntries(
                Array.from(document.querySelectorAll('#layout-attributes [data-timeline-property*="."]')).map((e) => [
                    e.getAttribute('data-timeline-property'),
                    Number(e.querySelector('input').value)
                ])
            )
        );
    const original = await read();
    for (const reason of ['Escape', 'pointercancel', 'blur']) {
        const cancelled = await dragGizmo(page, 'translate', read, reason);
        assert.notEqual(cancelled['position.x'], original['position.x']);
        assert.deepEqual(await read(), original, reason);
        assert.equal(await history(), 0);
    }
    let last = original;
    for (const [i, type] of ['translate', 'rotate', 'scale'].entries()) {
        const property = ['position.x', 'rotation.y', 'scale.y'][i];
        const live = await dragGizmo(page, type, read);
        assert.ok(
            Number.isFinite(live[property]) && live[property] !== last[property],
            type + ' ' + JSON.stringify(live)
        );
        assert.deepEqual(await read(), live);
        assert.equal(await history(), i + 1);
        await page.keyboard.press('Control+z');
        assert.deepEqual(await read(), last);
        await page.keyboard.press('Control+y');
        assert.deepEqual(await read(), live);
        last = live;
    }
    assert.deepEqual(await page.evaluate(() => window['gizmoWrites']), []);
    assert.equal(
        await page.evaluate(() =>
            JSON.stringify(
                window.editor.api.globals.entities
                    .list()
                    .find((e) => e.get('name') === 'Box')
                    .json()
            )
        ),
        before
    );
    await click('Save');
    await panel.locator('output').filter({ hasText: 'Saved #' }).waitFor({ timeout: 18000 });
    const saved = await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const asset = api.assets.list().find((a) => a.get('name') === 'timeline.json');
        const json = await (await api.transport.fetch(asset.get('file.url'))).json();
        return json.instances[0].keys;
    });
    assert.deepEqual(
        saved.map((k) => k.tick),
        [0, 480000]
    );
    for (const [i, expected] of [original, last].entries()) {
        assert.equal(saved[i].transform.enabled, true);
        for (const property of Object.keys(expected)) {
            const [group, axis] = property.split('.');
            const value = saved[i].transform[group][axis];
            assert.ok(
                Math.abs(expected[property] - value) < (property.startsWith('rotation.') ? 0.0051 : 0.00051),
                property
            );
        }
    }
    await click('Reload');
    await panel.locator('output').filter({ hasText: 'Loaded #' }).waitFor();
    await key();
    assert.deepEqual(await read(), last);
    await page.screenshot({ path: output + '/key-gizmo.png' });
    await page.keyboard.press('Escape');
    await dragGizmo(page, 'translate', read);
    assert.ok((await page.evaluate(() => window['gizmoWrites'])).includes('position'));
    console.log('Gizmo key drag, live inspector, cancel, history, reload and ordinary transform passed', last);
    await page.context().close();

    // With Timeline disabled a normal drag must use scene history and preserve authored turns.
    const ordinary = await openEditor(false);
    await ordinary.locator('#layout-hierarchy').getByText('Box', { exact: true }).first().click();
    const guid = await ordinary.evaluate(() => {
        const box = window.editor.api.globals.entities.list().find((e) => e.get('name') === 'Box');
        box.set('rotation', [0, 540, 0]);
        return box.get('resource_id');
    });
    const sceneTransform = () =>
        ordinary.evaluate((id) => {
            const box = window.editor.api.globals.entities.get(id);
            return { position: box.get('position'), rotation: box.get('rotation') };
        }, guid);
    const initial = await sceneTransform();
    await dragGizmo(ordinary, 'translate', sceneTransform);
    const moved = await sceneTransform();
    assert.notDeepEqual(moved.position, initial.position);
    assert.deepEqual(moved.rotation, [0, 540, 0]);
    await ordinary.keyboard.press('Control+z');
    assert.deepEqual(await sceneTransform(), initial);
    await ordinary.keyboard.press('Control+y');
    assert.deepEqual(await sceneTransform(), moved);
    await ordinary.context().close();
    console.log('Timeline disabled: ordinary Gizmo drag, authored turns and Undo/Redo passed');
}
