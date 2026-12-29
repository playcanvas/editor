/* global window */
import assert from 'node:assert/strict';

export function timelinePanel(page) {
    const panel = page.locator('#layout-timeline');
    const toggle = () => panel.locator('.pcui-panel-header').click();
    const click = async (name) => {
        await panel.getByRole('button', { name, exact: true }).click();
        // Successive reloads can show the same status. Wait for the current
        // operation to release the controls before checking its result or seeking.
        if (name === 'Reload') {
            await panel.locator('.tl-body:not([inert])').waitFor({ state: 'attached', timeout: 18000 });
        }
    };
    const select = (name) => page.locator('#layout-hierarchy').getByText(name, { exact: true }).first().click();
    const status = (text) => panel.locator('output').filter({ hasText: text }).waitFor({ timeout: 18000 });
    const seek = async (seconds) => {
        const time = panel.getByLabel('Time (s)', { exact: true });
        await time.fill(String(seconds));
        await time.press('Enter');
    };
    const save = async () => {
        await click('Save');
        await status('Saved #');
        return readAsset(page);
    };
    return { panel, toggle, click, select, status, seek, save };
}

// Inspect the actual stored bytes independently of the Timeline parser.
export function readAsset(page) {
    return page.evaluate(async () => {
        const api = window.editor.api.globals;
        const owner = api.entities.list().find((e) => e.get('name') === 'Timeline');
        const id = owner.get('components.script.scripts.timelineGroup.attributes.timeline');
        const response = await api.transport.fetch(api.assets.get(id).get('file.url'));
        if (!response.ok) throw Error('Timeline asset unavailable');
        return { id, data: await response.json() };
    });
}

// Add key records every axis. Load a sparse JSON fixture to exercise single-axis tracks.
export async function loadSparseTracks(page, names, keys) {
    const ui = timelinePanel(page);
    await ui.toggle();
    for (const name of names) {
        await ui.select(name);
        await ui.click('Add instance');
    }
    const { id, data } = await ui.save();
    assert.equal(data.instances.length, names.length);
    for (const row of data.instances) row.keys = keys;
    assert.equal(data.schemaVersion, 1);
    await replaceDocument(page, { id, data });
    await ui.click('Reload');
    await ui.status('Loaded #' + id);
    const saved = await ui.save();
    for (const row of data.instances) {
        if (keys.some((k) => k.transform?.rotation && Object.keys(k.transform.rotation).length < 3)) {
            const [x, y, z] = await page.evaluate(
                (id) => window.editor.api.globals.entities.get(id).get('rotation'),
                row.targetGuid
            );
            row.rotationBase = { x, y, z };
        }
    }
    assert.deepEqual(saved, { id, data });
    return saved;
}

export async function replaceDocument(page, { id, data }) {
    await page.evaluate(
        async ({ id, data }) => {
            const api = window.editor.api.globals;
            const filename = api.assets.get(id).get('file.filename');
            const file = new File([JSON.stringify(data)], filename, { type: 'application/json' });
            await new Promise((resolve, reject) =>
                api.rest.assets
                    .assetUpdate(String(id), { type: 'json', filename, file, noConvert: true })
                    .on('load', resolve)
                    .on('error', reject)
            );
        },
        { id, data }
    );
}
