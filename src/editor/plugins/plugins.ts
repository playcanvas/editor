// the name becomes a script url, so only built-in plugins may load
const PLUGINS = new Set(['asset-texture-lod', 'entities-to-obj']);

editor.once('load', () => {
    const pluginsLoading = {};
    const plugins = {};
    const projectSettings = editor.call('settings:project');

    editor.method('plugins:load', (name: string, fn?: (err: Error | null) => void) => {
        if (!PLUGINS.has(name)) {
            if (fn) {
                fn(new Error('invalid plugin name'));
            }
            return;
        }

        if (pluginsLoading[name] || plugins[name]) {
            return;
        }

        pluginsLoading[name] = true;

        let loaded = false;
        const element = document.createElement('script');
        element.async = false;

        element.addEventListener('error', (err: Event) => {
            if (loaded) {
                return;
            }

            loaded = true;
            delete pluginsLoading[name];
            editor.emit('plugins:load:error', name, err);

            editor.call('status:error', `plugins:load:error ${name}`);

            if (fn) {
                fn(err);
            }
        });

        element.onload = element.onreadystatechange = function () {
            if (loaded) {
                return;
            }

            if (this.readyState && this.readyState !== 'loaded' && this.readyState === 'complete') {
                return;
            }

            loaded = true;
            delete pluginsLoading[name];
            plugins[name] = element;
            editor.emit('plugins:load', name);
            editor.emit(`plugins:load:${name}`);

            editor.call('status:text', `plugins:load ${name}`);

            if (fn) {
                fn(null);
            }
        };

        element.src = `${config.url.frontend}js/plugins/${name}.js`;

        document.head.appendChild(element);

        editor.emit('plugins:loading', name);
    });

    editor.method('plugins:unload', (name: string) => {
        if (!plugins[name]) {
            return;
        }

        document.head.removeChild(plugins[name]);
        delete plugins[name];

        editor.emit('plugins:removed', name);
    });

    const pluginsPreload = projectSettings.get('plugins');
    if (pluginsPreload) {
        for (let i = 0; i < pluginsPreload.length; i++) {
            const plugin = pluginsPreload[i];
            editor.call('plugins:load', plugin);
        }
    }
});
