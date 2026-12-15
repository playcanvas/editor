import * as pc from 'playcanvas';
import config from './data/config.json';

window.pc = pc;

const sceneUrls = import.meta.glob('./data/scenes/**/*.json', { eager: true, query: '?url', import: 'default' });
const createConfigUrl = (data, urls) => {
    const next = JSON.parse(JSON.stringify(data));
    if (Array.isArray(next.scenes)) {
        next.scenes.forEach((scene) => {
            if (scene.url) {
                scene.url = getSceneUrl(scene.url);
            }
        });
    }
    return URL.createObjectURL(new Blob([JSON.stringify(next)], { type: 'application/json' }));
};

export const getSceneUrl = url => sceneUrls[`./data/${url}`] || url;
export const configUrl = createConfigUrl(config);

const modules = import.meta.glob('./scripts/**/*.mjs');
const scriptUrls = import.meta.glob('./scripts/**/*.js', { eager: true, query: '?url', import: 'default' });
const loadModule = pc.ScriptHandler.prototype._loadModule;
const loadScriptAsset = pc.ScriptHandler.prototype._loadScript;
const getScriptPaths = (url) => {
    const marker = '/scripts/';
    const pathname = new URL(url, window.location.href).pathname;
    const index = pathname.indexOf(marker);

    if (index === -1) {
        return null;
    }

    const encodedPath = pathname.slice(index + marker.length);
    return {
        modulePath: `./scripts/${decodeURIComponent(encodedPath)}`,
        assetPath: `scripts/${encodedPath}`,
        relativeAssetPath: `./scripts/${encodedPath}`
    };
};
const toLowerCamelCase = str => str[0].toLowerCase() + str.substring(1);

pc.ScriptHandler.prototype._loadModule = function (url, callback) {
    const paths = getScriptPaths(url);
    const importer = paths && modules[paths.modulePath];

    if (!importer) {
        loadModule.call(this, url, callback);
        return;
    }

    importer().then((module) => {
        const scripts = this._app.assets.getByUrl(paths.relativeAssetPath)?.data?.scripts ||
            this._app.assets.getByUrl(paths.assetPath)?.data?.scripts;

        for (const key in module) {
            const item = module[key];
            if (item.prototype instanceof pc.Script) {
                const name = item.scriptName ?? toLowerCamelCase(item.name);
                pc.registerScript(item, name, this._app);
                if (scripts) {
                    this._app.scripts.addSchema(name, scripts[name]);
                }
            }
        }

        callback(null, url, null);
    }).catch(callback);
};

pc.ScriptHandler.prototype._loadScript = function (url, callback) {
    const paths = getScriptPaths(url);
    loadScriptAsset.call(this, (paths && scriptUrls[paths.modulePath]) || url, callback);
};

const main = async () => {
    await import('./bootstrap/index.mjs');
};

main().catch((err) => {
    console.error(err);
});
