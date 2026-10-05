import { Button, Container, Label } from '@playcanvas/pcui';

import { PROJECT_ID, USER_ID } from '@/backend/config-base';
import { installProjectSync } from '@/backend/project';
import { installRestShim } from '@/backend/rest-shim';
import { installSocketShim } from '@/backend/socket';
import { replaced, restRequest } from '@/backend/worker-client';

import { DEFAULT_CONFIG } from './editor-config';
import type { StorageState } from './persist';

type Storage = { state: StorageState; aside: boolean; changed: boolean };

// what the toolbar alert says about where the Sandbox is kept, when it isn't simply saved
const WARNINGS: Record<Exclude<StorageState, 'saved'>, string> = {
    memory: "This browser can't save the sandbox, so it resets when you close the last tab.",
    full: 'This browser is out of space for the sandbox, so new changes aren\'t saved. Delete assets to free space.',
    failed: "The sandbox couldn't be saved in this browser, so recent changes may be lost when you close the last tab."
};
const ASIDE =
    "An earlier sandbox couldn't be opened. It's kept in this browser until you start a New Project from the projects dialog.";

// must land before any editor module reads it
window.config = DEFAULT_CONFIG;

// the hosted shell injects the metrics client; nothing is reported locally
window.metrics = { increment: () => undefined };

// every realtime, messenger, relay and REST client reaches the local backend through these
installRestShim();
installSocketShim();
installProjectSync('Editor');

// the shell's config is static, while the session's tips live in the worker. the intro reads them
// seconds after the scene loads, well after this answers
restRequest('GET', `/api/users/${USER_ID}`).then(({ status, body }) => {
    if (status === 200) {
        DEFAULT_CONFIG.self.flags.tips = (body as { flags: { tips: Record<string, boolean> } }).flags.tips;
    }
});

// a url naming a scene the Sandbox no longer has opens the project's scene picker instead of failing
// to load
if (DEFAULT_CONFIG.scene.id) {
    restRequest('GET', `/api/scenes/${DEFAULT_CONFIG.scene.id}`).then(({ status }) => {
        if (status === 404) {
            location.replace(`/editor/project/${PROJECT_ID}${location.search}`);
        }
    });
}

let storage: Storage = { state: 'saved', aside: false, changed: false };

// asked once the Sandbox holds work, so a visitor who only looks around never sees the prompt
let persisting = false;

// leaving can only drop work that isn't saved. a listener, since `console.ts` owns `onbeforeunload`
window.addEventListener('beforeunload', (e) => {
    if (storage.state !== 'saved' && !replaced()) {
        e.preventDefault();
    }
});

document.addEventListener('DOMContentLoaded', () => {
    window.editor.once('load', () => {
        const alert = new Container({ class: 'toolbar-alert', hidden: true });
        const label = new Label();
        const close = new Button({ class: 'close', icon: 'E132' });
        alert.append(label);
        alert.append(close);
        window.editor.call('layout.root').append(alert);

        // dismissed until what it says changes
        let dismissed = '';
        close.on('click', () => {
            dismissed = label.text;
            alert.hidden = true;
        });

        const render = () => {
            const text = storage.state === 'saved' ? (storage.aside ? ASIDE : '') : WARNINGS[storage.state];
            label.text = text;
            alert.hidden = !text || text === dismissed;
        };

        window.editor.on('messenger:sandbox.storage', (data: Storage) => {
            storage = data;
            render();
            if (storage.changed && storage.state === 'saved' && !persisting) {
                persisting = true;
                navigator.storage?.persist?.().catch(() => undefined);
            }
        });
        render();
    });
});
