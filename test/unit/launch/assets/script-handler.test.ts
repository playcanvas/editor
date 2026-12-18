import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import type { AppBase, ScriptHandler } from 'playcanvas';

import { createScriptHandler } from '../../../../src/launch/assets/script-handler';

describe('createScriptHandler', () => {
    const g = globalThis as Record<string, unknown>;
    let events: string[];

    // stands in for the engine's ScriptHandler, whose _loadModule does the engine's import()
    class EngineScriptHandler {
        _loadModule(url: string, callback: (err: null, url: string) => void) {
            events.push(`engine ${url}`);
            callback(null, url);
        }
    }

    const createHandler = (load: (url: string) => Promise<unknown>) => {
        const Handler = createScriptHandler(EngineScriptHandler as unknown as typeof ScriptHandler, load);
        return new Handler({} as AppBase);
    };

    // resolves once the engine's _loadModule has called back
    const loadModule = (handler: ScriptHandler, url: string) =>
        new Promise<void>((resolve) => {
            handler._loadModule(url, () => resolve());
        });

    beforeEach(() => {
        events = [];
        g.location = { origin: 'https://launch.playcanvas.com', pathname: '/123456' };
    });

    afterEach(() => {
        delete g.location;
    });

    it('imports the script itself before the engine does', async () => {
        const handler = createHandler((url) => {
            events.push(`launch ${url}`);
            return Promise.resolve({});
        });

        await loadModule(handler, '/api/assets/files/keyboard_controls.mjs');

        expect(events).to.deep.equal([
            'launch https://launch.playcanvas.com/api/assets/files/keyboard_controls.mjs',
            'engine /api/assets/files/keyboard_controls.mjs'
        ]);
    });

    it('imports the URL the engine imports, query included', async () => {
        const imported: string[] = [];
        const handler = createHandler((url) => {
            imported.push(url);
            return Promise.resolve({});
        });

        await loadModule(handler, '/api/assets/files/keyboard_controls.mjs?t=1a2b3c');

        expect(imported).to.deep.equal([
            'https://launch.playcanvas.com/api/assets/files/keyboard_controls.mjs?t=1a2b3c'
        ]);
    });

    it('leaves the engine to import until its own import has settled', async () => {
        let settle!: () => void;
        const imported = new Promise<void>((resolve) => {
            settle = resolve;
        });
        const handler = createHandler(() => imported);

        const loaded = loadModule(handler, '/api/assets/files/keyboard_controls.mjs');
        await Promise.resolve();
        expect(events).to.deep.equal([]);

        settle();
        await loaded;
        expect(events).to.deep.equal(['engine /api/assets/files/keyboard_controls.mjs']);
    });

    it('still lets the engine import when its own import fails', async () => {
        const handler = createHandler(() => Promise.reject(new Error('Importing a module script failed.')));

        await loadModule(handler, '/api/assets/files/keyboard_controls.mjs');

        expect(events).to.deep.equal(['engine /api/assets/files/keyboard_controls.mjs']);
    });

    it('leaves a page with an opaque origin to the engine', () => {
        g.location = { origin: 'null', pathname: '/123456' };
        const imported: string[] = [];
        const handler = createHandler((url) => {
            imported.push(url);
            return Promise.resolve({});
        });

        handler._loadModule('/api/assets/files/keyboard_controls.mjs', () => events.push('callback'));

        expect(imported).to.deep.equal([]);
        expect(events).to.deep.equal(['engine /api/assets/files/keyboard_controls.mjs', 'callback']);
    });
});
