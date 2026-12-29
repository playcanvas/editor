import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../lib/fixtures';
import { AssetsPanel } from '../../lib/pages/assets';
import { EditorShell  } from '../../lib/pages/common';
import type { ProjectState } from '../../lib/pages/common';
import { Inspector } from '../../lib/pages/inspector';
import { waitForEditor } from '../../lib/ready';
import { uniqueName } from '../../lib/utils';

const INSPECTOR = '.asset-animstategraph-inspector:not(.pcui-hidden)';
const OPEN_BUTTON = '.asset-animstategraph-inspector-open-button';
const CLOSE_BUTTON = '.asset-animstategraph-inspector-close-button';
const GRAPH = '#layout-viewport .joint-paper';

const keys = (data: unknown) => Object.keys((data ?? {}) as Record<string, unknown>);

/** Opens the graph editor of the selected anim state graph and waits for the paper. */
const openGraph = async (page: Page, root: Locator) => {
    await root.locator(OPEN_BUTTON).click();
    await expect(page.locator(CLOSE_BUTTON)).toBeVisible();
    await expect(page.locator(GRAPH)).toBeVisible();
};

// the worker project is shared by the whole run, so hand back what we were given
let baseline: ProjectState;

test.describe('animstategraph', () => {
    test.beforeEach(async ({ editorPage }) => {
        baseline = await new EditorShell(editorPage).snapshot();
    });

    test.afterEach(async ({ editorPage }) => {
        await new EditorShell(editorPage).restore(baseline);
    });

    test('create anim state graph', async ({ editorPage }) => {
        const assets = new AssetsPanel(editorPage);

        await assets.armAdd({ type: 'animstategraph' });
        await assets.newAsset('Anim State Graph');
        const asset = await assets.awaitAdd({ type: 'animstategraph' });

        expect(await assets.field(asset.id, 'type')).toBe('animstategraph');
        expect(asset.name).toMatch(/^New Anim State Graph( \(\d+\))?$/);
        await expect(assets.gridItem(asset.name)).toHaveClass(/type-animstategraph/);

        // the new graph selects itself once its create request answers; a click could toggle it off
        await expect.poll(() => assets.selectedIds()).toEqual([asset.id]);
        const root = editorPage.locator(INSPECTOR);
        await expect(root.locator(OPEN_BUTTON)).toBeVisible();

        await openGraph(editorPage, root);
        await expect(root.locator(OPEN_BUTTON)).toBeHidden();

        // with nothing selected in the graph, escape closes the editor and clears the selection
        await editorPage.keyboard.press('Escape');
        await expect(editorPage.locator(CLOSE_BUTTON)).toHaveCount(0);
        await expect(editorPage.locator(GRAPH)).toBeHidden();
        expect(await assets.selectedIds()).toEqual([]);
    });

    test('Default State follows START without rewriting imported state flags', async ({ editorPage }) => {
        const assets = new AssetsPanel(editorPage);
        const data = await editorPage.evaluate(() => {
            const graph = window.editor.call('schema:animstategraph:getDefaultData') as {
                states: Record<number, Record<string, unknown>>;
                layers: { states: number[] }[];
            };
            // An imported graph can mark another state as default even though START points to 3.
            graph.states[3].name = 'Walk';
            graph.states[4] = { ...graph.states[3], id: 4, name: 'Run', posY: 180, nodeType: 1 };
            graph.states[3].nodeType = 0;
            graph.layers[0].states.push(4);
            return graph;
        });
        const asset = await assets.create('createAnimStateGraph', { name: uniqueName('graph'), data });
        const before = await assets.field(asset.id, 'data');
        await assets.select(asset.name);
        const root = editorPage.locator(INSPECTOR);
        await openGraph(editorPage, root);
        const field = root.getByText('Default State', { exact: true }).locator('..').locator('.pcui-select-input');
        await expect.poll(() => field.evaluate(element => Reflect.get(Reflect.get(element, 'ui'), 'value'))).toBe('3');
        await expect(editorPage.locator(GRAPH).getByText('Walk', { exact: true })).toBeVisible();
        expect(await assets.field(asset.id, 'data')).toEqual(before);
        await editorPage.locator(CLOSE_BUTTON).click();
        await expect(editorPage.locator(GRAPH)).toBeHidden();
        expect(await assets.field(asset.id, 'data')).toEqual(before);
    });

    test('add state', async ({ editorPage }) => {
        const assets = new AssetsPanel(editorPage);
        const asset = await assets.create('createAnimStateGraph', { name: uniqueName('graph') });

        await assets.select(asset.name);
        const root = editorPage.locator(INSPECTOR);
        await openGraph(editorPage, root);

        // opening the editor backfills the ANY and END states, so the baseline has to be
        // read after the graph has been generated
        const before = await assets.field(asset.id, 'data.states');
        const layer = (await assets.field(asset.id, 'data.layers')) as { states: number[] }[];
        expect(layer[0].states.length).toBeGreaterThan(0);

        const box = await editorPage.locator(GRAPH).boundingBox();
        if (!box) {
            throw new Error('graph paper is not visible');
        }

        // the start, any and end nodes sit in the top left corner, so pick blank space
        await editorPage.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6, { button: 'right' });
        await new EditorShell(editorPage).menuItem('Add new state').first().click();

        await expect(editorPage.locator(GRAPH).getByText(/^New state/)).toHaveCount(1);

        const states = (await assets.field(asset.id, 'data.states')) as Record<string, { name: string }>;
        const added = Object.keys(states).filter(key => !(key in (before as Record<string, unknown>)));
        expect(added).toHaveLength(1);
        expect(states[added[0]].name).toMatch(/^New state/);
        expect(await assets.field(asset.id, 'data.layers.0.states')).toContain(Number(added[0]));
        expect(Object.keys(states)).toHaveLength(keys(before).length + 1);

        const data = await assets.field(asset.id, 'data');
        await assets.flush(asset.id);
        await editorPage.reload();
        await waitForEditor(editorPage);
        expect(await assets.field(asset.id, 'data')).toEqual(data);
        await assets.select(asset.name);
        await openGraph(editorPage, root);
        await expect(editorPage.locator(GRAPH).getByText(states[added[0]].name, { exact: true })).toHaveCount(1);
    });

    test('add parameter', async ({ editorPage }) => {
        const assets = new AssetsPanel(editorPage);
        const inspector = new Inspector(editorPage);
        const asset = await assets.create('createAnimStateGraph', { name: uniqueName('graph') });

        await assets.select(asset.name);
        const root = editorPage.locator(INSPECTOR);
        await openGraph(editorPage, root);

        const before = keys(await assets.field(asset.id, 'data.parameters'));
        const key = before.length ? Math.max(...before.map(Number)) + 1 : 0;
        const panel = inspector.panel(root, 'PARAMETERS');
        await expect(panel).toBeVisible();
        const created = await assets.armField(asset.id, `data.parameters.${key}.name`, `New Parameter ${key}`);
        await panel.locator('.pcui-panel-header .pcui-button', { hasText: 'PARAMETER' }).click();
        await created();

        const params = (await assets.field(asset.id, 'data.parameters')) as Record<string, { name: string; type: string }>;
        const added = Object.keys(params).filter(key => !before.includes(key));
        expect(added).toHaveLength(1);
        expect(params[added[0]].name).toBe(`New Parameter ${added[0]}`);
        await expect(inspector.field(panel, 'Name').locator('input')).toHaveValue(params[added[0]].name);

        const name = uniqueName('parameter');
        const renamed = await assets.armField(asset.id, `data.parameters.${key}.name`, name);
        await inspector.setText(panel, 'Name', name);
        await renamed();
        const undone = await assets.armField(asset.id, `data.parameters.${key}.name`, params[added[0]].name);
        await inspector.shell.undo();
        await undone();
        await expect(inspector.field(panel, 'Name').locator('input')).toHaveValue(params[added[0]].name);

        const redone = await assets.armField(asset.id, `data.parameters.${key}.name`, name);
        await inspector.shell.redo();
        await redone();
        await assets.flush(asset.id);
        await editorPage.reload();
        await waitForEditor(editorPage);
        expect(await assets.field(asset.id, `data.parameters.${key}.name`)).toBe(name);
    });
});
