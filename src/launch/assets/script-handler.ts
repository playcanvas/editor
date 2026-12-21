import type { ScriptHandler } from 'playcanvas';

/**
 * Imports a module. The import() has to be in the launch page's own code: see
 * {@link createScriptHandler}.
 *
 * @param url - The absolute URL of the module.
 * @returns A promise of the module's namespace object.
 */
const importModule = (url: string): Promise<unknown> => import(url);

/**
 * Extends the engine's ScriptHandler so the launch page imports each ESM script before the engine
 * does.
 *
 * The engine imports a script by its URL alone, and the url-map service worker (src/sw/url-map.sw.ts)
 * adds the asset id and branch the server needs. Safari 27.3 sends import() calls made by a module
 * from another origin straight to the network, past the page's service worker, and the engine is
 * such a module: it is served from playcanvas.com, not the launch page's origin, so its import() of
 * a script would reach the server unmapped and fail with a 401. An import() in the launch page's own
 * code still goes through the service worker, and once it has loaded the module, the engine's
 * import() of the same URL finds it in the module map and makes no request. Once Safari sends the
 * engine's imports through the service worker again, the launch page can go back to the engine's
 * own ScriptHandler.
 *
 * @param Base - The engine's ScriptHandler.
 * @param load - Imports the module at a URL; tests pass their own.
 * @returns The ScriptHandler to give the app as a resource handler.
 */
const createScriptHandler = (Base: typeof ScriptHandler, load = importModule): typeof ScriptHandler =>
    class extends Base {
        _loadModule(url: string, callback: (...args: unknown[]) => void) {
            const next = () => super._loadModule(url, callback);

            // on a page with an opaque origin the engine resolves the URL against its own URL instead,
            // and such a page has no service worker to go through anyway
            if (location.origin === 'null') {
                next();
                return;
            }

            // the URL the engine's _loadModule imports, query included, so both import the same module
            const moduleUrl = new URL(url, location.origin + location.pathname).toString();

            // a failure here is the engine's to report: its own import() fails the same way
            load(moduleUrl).then(next, next);
        }
    };

export { createScriptHandler };
