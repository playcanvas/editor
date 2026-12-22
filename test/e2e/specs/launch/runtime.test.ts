import type { Page } from '@playwright/test';

import { createEsmScript } from '../../lib/common';
import { JOB_TEST_TIMEOUT, READY_TIMEOUT } from '../../lib/constants';
import { expect, test } from '../../lib/fixtures';
import { waitForFrame } from '../../lib/ready';
import { uniqueName } from '../../lib/utils';

const DEVICES = ['webgl2', 'webgpu'];
const THROW_MSG = 'intentional e2e error';

// throws once from update(), not initialize(): an initialize() throw aborts
// AppBase.start() before its first requestAnimationFrame, so the app never reaches
// frame 1 and the launch readiness wait can never pass
const scriptText = (name: string) => `
import { Script } from 'playcanvas';

export class E2eThrow extends Script {
    static scriptName = '${name}';

    initialize() {
        this.thrown = false;
    }

    update() {
        if (this.thrown) {
            return;
        }
        this.thrown = true;
        throw new Error('${THROW_MSG}');
    }
}
`.trim();

const device = (page: Page) => page.evaluate(() => {
    const gd = window.pc.app.graphicsDevice;
    return { type: gd.deviceType as string, isWebGPU: !!gd.isWebGPU, isWebGL2: !!gd.isWebGL2 };
});

test.describe('runtime', () => {
    test('boot scene', async ({ project, openLaunch }) => {
        const launch = await openLaunch(project.sceneId);

        const state = await launch.evaluate(() => {
            const app = window.pc.app;
            return {
                frame: app.frame as number,
                children: app.scene.root.children.length as number,
                splash: !!document.getElementById('application-splash-wrapper')
            };
        });

        expect(state.frame).toBeGreaterThan(0);
        expect(state.splash).toBe(false);
        expect(state.children).toBeGreaterThan(0);

        // a single rendered frame is not a running app; prove the tick loop advances
        await waitForFrame(launch);
    });

    test('keep the canvas size on resize at DPR 2 without window fill', async ({ context, editorPage, project, openLaunch }) => {
        await context.addInitScript(() => {
            Object.defineProperty(window, 'devicePixelRatio', { value: 2 });
        });

        const original = await editorPage.evaluate(() => {
            const settings = window.editor.call('settings:project') as Observer;
            const values = { width: 320, height: 180, fillMode: 'NONE', resolutionMode: 'AUTO', useDevicePixelRatio: true };
            const previous = Object.fromEntries(Object.keys(values).map(path => [path, settings.get(path)]));
            for (const [path, value] of Object.entries(values)) {
                settings.set(path, value);
            }
            return previous;
        });

        try {
            const launch = await openLaunch(project.sceneId);
            await launch.evaluate(() => {
                window.dispatchEvent(new Event('resize'));
                window.dispatchEvent(new Event('resize'));
            });

            const canvas = launch.locator('#application-canvas');
            const size = await canvas.evaluate((element: HTMLCanvasElement) => ({
                cssWidth: element.clientWidth,
                cssHeight: element.clientHeight,
                bufferWidth: element.width,
                bufferHeight: element.height
            }));
            expect(size).toEqual({ cssWidth: 320, cssHeight: 180, bufferWidth: 640, bufferHeight: 360 });
        } finally {
            await editorPage.evaluate((previous) => {
                const settings = window.editor.call('settings:project') as Observer;
                for (const [path, value] of Object.entries(previous)) {
                    settings.set(path, value);
                }
            }, original);
        }
    });

    for (const name of DEVICES) {
        test(`create device (device: ${name})`, async ({ project, openLaunch }) => {
            const launch = await openLaunch(project.sceneId, { device: name });

            const tooltip = launch.locator('#application-tooltips .tooltip');
            await expect(tooltip).toHaveCount(1);

            // a headless runner without the api falls back to webgl2 and says so
            const text = (await tooltip.innerText()).trim();
            test.skip(text.includes('not supported'), text);

            const gd = await device(launch);
            expect(gd.type).toBe(name);
            expect(name === 'webgpu' ? gd.isWebGPU : gd.isWebGL2).toBe(true);
        });
    }

    test('report script error', async ({ context, editorPage, project, openLaunch, errors }) => {
        test.setTimeout(JOB_TEST_TIMEOUT);
        errors.allow(new RegExp(THROW_MSG));

        // the registry name is the class's static scriptName, which must be an identifier,
        // so strip the hyphens uniqueName puts in the filename
        const file = uniqueName('throw');
        const script = file.replace(/[^a-z0-9]/gi, '');
        const assetId = await createEsmScript(editorPage, `${file}.mjs`, scriptText(script));

        const guid = await editorPage.evaluate((name) => {
            return window.editor.api.globals.entities.create({ name } as CreateEntityArguments).get('resource_id') as string;
        }, uniqueName('thrower'));

        try {
            await editorPage.evaluate(async ({ guid, script }) => {
                const entities = window.editor.api.globals.entities;
                await entities.addScript([entities.get(guid)!], script);
            }, { guid, script });

            // the throw lands on the first frame, so listen before the page is created
            const raised = context.waitForEvent('weberror', {
                predicate: error => error.error().message.includes(THROW_MSG),
                timeout: READY_TIMEOUT
            });

            const launch = await openLaunch(project.sceneId);

            await expect(launch.locator('#application-console:not(.hidden) p.error').first()).toContainText(THROW_MSG);
            expect((await raised).error().message).toContain(THROW_MSG);
            expect(errors.list.some(m => m.includes(THROW_MSG))).toBe(true);

            // the throw must not stall the tick loop
            await waitForFrame(launch);
        } finally {
            await editorPage.evaluate(async ({ guid, id }) => {
                const { entities, assets } = window.editor.api.globals;
                const entity = entities.get(guid);
                if (entity) {
                    await entities.delete([entity]);
                }
                const asset = assets.get(id);
                if (asset) {
                    await assets.delete([asset]);
                }
            }, { guid, id: assetId });
        }
    });

    test('open profiler', async ({ project, openLaunch }) => {
        const launch = await openLaunch(project.sceneId, { profile: true });

        // the inspector on its Performance tab, already recording
        await expect(launch.locator('.pci-tab.pci-active')).toHaveText('Performance');
        await expect(launch.locator('.pci-record')).toHaveAttribute('aria-label', 'Stop');
    });
});
