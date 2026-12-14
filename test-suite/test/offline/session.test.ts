import { editorSceneUrl, OFFLINE, OFFLINE_SCENE_ID } from '../../lib/config';
import { expect, test } from '../../lib/fixtures';
import type { ProjectState } from '../../lib/pages/common';
import { EditorShell } from '../../lib/pages/common';
import { HierarchyPanel } from '../../lib/pages/hierarchy';
import { waitForEditor } from '../../lib/ready';

test.skip(!OFFLINE, 'covers the offline backend only');

// long enough that the editor would render its thumbnails before the worker controls the page
const SW_DELAY = 4000;

let baseline: ProjectState;

test.describe('offline session', () => {
    test.beforeEach(async ({ editorPage }) => {
        baseline = await new EditorShell(editorPage).snapshot();
    });

    test.afterEach(async ({ editorPage }) => {
        await new EditorShell(editorPage).restore(baseline);
    });

    test('isolate each context', async ({ editorPage, browser }) => {
        const id = await new HierarchyPanel(editorPage).createEntity({ name: 'isolated' });
        await new EditorShell(editorPage).flushScene();

        // a fresh context is a fresh shared worker, seeded without this worker's edits
        const context = await browser.newContext();
        const other = await context.newPage();
        await other.goto(editorSceneUrl(OFFLINE_SCENE_ID));
        await waitForEditor(other);
        const hierarchy = new HierarchyPanel(other);
        expect(await hierarchy.rootName()).toBe('Root');
        expect(await hierarchy.exists(id)).toBe(false);
        await context.close();
    });

    test('load thumbnails on a first visit', async ({ browser }) => {
        const context = await browser.newContext();

        // a slow service worker install is what lets a first visit's thumbnails reach the server
        await context.route('**/url-map.sw.js', async (route) => {
            await new Promise((resolve) => {
                setTimeout(resolve, SW_DELAY);
            });
            await route.continue();
        });
        const missing: string[] = [];
        const page = await context.newPage();
        page.on('response', res => res.status() === 404 && missing.push(res.url()));
        await page.goto(editorSceneUrl(OFFLINE_SCENE_ID));
        await waitForEditor(page);

        // nothing announces a settled <img>, so poll until the asset panel's thumbnails have
        await page.waitForFunction(() => {
            const thumbs = Array.from(document.querySelectorAll('img')).filter(img => img.src.includes('/thumbnail/'));
            return thumbs.length > 0 && thumbs.every(img => img.complete);
        });
        await context.close();
        expect(missing).toEqual([]);
    });

    test('gate unsupported services', async ({ editorPage }) => {
        const unsupported = await editorPage.evaluate(() => (window.config as { unsupported?: string[] }).unsupported);
        expect(unsupported).toEqual(expect.arrayContaining(['projectManagement', 'branches', 'checkpoints', 'publishing']));
    });
});
