import type { Observer } from '@playcanvas/observer';
import { Button } from '@playcanvas/pcui';

import { BASE_HREF } from '@/common/base-href';
import { TooltipHandle } from '@/common/tooltips';

editor.once('load', () => {
    const projectUserSettings = editor.call('settings:projectUser');

    const toolbar = editor.call('layout.toolbar');

    const button = new Button({
        class: 'pc-icon',
        icon: 'E130'
    });

    const publishButton = toolbar.dom.querySelector('.publish-download');
    toolbar.appendBefore(button, publishButton);
    editor.call('toolbar:register', { id: 'code-editor', label: 'Code Editor', group: 'main', button });

    button.on('click', (e: MouseEvent) => {
        editor.call('picker:codeeditor', undefined, undefined, e.shiftKey);
    });

    editor.method(
        'picker:codeeditor',
        (asset?: Observer, options?: Record<string, unknown>, popup?: boolean, ideOverride?: string) => {
            // open the code editor external editor
            const ide = ideOverride || projectUserSettings.get('editor.codeEditor');
            if (ide === 'vscode' || ide === 'cursor' || ide === 'antigravity-ide') {
                if (asset) {
                    window.open(editor.call('assets:idePath', ide, asset));
                    return;
                }
            }

            // open the new code editor - try to focus existing tab if it exists
            const projectId = config.project?.id;
            let url = `${BASE_HREF}editor/code/${projectId}`;

            const query = [];
            const params = new URLSearchParams(location.search);
            if (asset) {
                query.push(`tabs=${asset.get('id')}`);
            }
            if (params.has('version')) {
                query.push('version');
            }
            if (params.has('use_local_frontend')) {
                query.push(`use_local_frontend=${params.get('use_local_frontend')}`);
            }
            if (params.has('use_local_engine')) {
                query.push(`use_local_engine=${params.get('use_local_engine')}`);
            }
            if (query.length) {
                url += `?${query.join('&')}`;
            }

            const baseName = `codeeditor:${projectId}`;
            const name = popup ? `${baseName}:popup` : baseName;
            const features = popup ? 'popup' : undefined;

            const wnd = window.open('', name, features);
            try {
                // check if the window is already open and if it has the code editor loaded
                if (wnd?.editor?.isCodeEditor) {
                    if (asset) {
                        wnd.editor.call('integration:selectWhenReady', asset.get('id'), options || {});
                    }
                    wnd?.focus();
                    return;
                }

                // if the window is not open or does not have the code editor loaded, set the location
                // and wait for the code editor to mark itself as ready
                if (asset) {
                    const onmessage = (event: MessageEvent) => {
                        if (event.data !== 'ready') {
                            return;
                        }
                        wnd.editor.call('integration:selectWhenReady', asset.get('id'), options || {});
                        window.removeEventListener('message', onmessage);
                    };
                    window.addEventListener('message', onmessage);
                }
                wnd.location = url;
                wnd?.focus();
            } catch (ex) {
                // accessing wnd will throw an exception if it is at a different domain
                const newWnd = window.open(url, name, features);
                newWnd?.focus();
            }
        }
    );

    TooltipHandle.attach({
        target: button.dom,
        text: 'Code Editor (Shift-click to open in popup)',
        align: 'left',
        root: editor.call('layout.root')
    });

    editor.call('hotkey:register', 'code-editor', {
        key: 'i',
        ctrl: true,
        callback: function () {
            editor.call('picker:codeeditor');
        }
    });
});
