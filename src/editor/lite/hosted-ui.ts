import type { Button, Container, Element } from '@playcanvas/pcui';

import { TooltipHandle } from '@/common/tooltips';
import { config } from '@/editor/config';

const MSG = 'Not available in lite mode';

// pickers backed entirely by hosted REST services. `picker:project` itself stays: it is the shell the
// scene picker lives in, so its hosted-only menus are hidden instead
const PICKERS = [
    'picker:builds-publish',
    'picker:publish:new',
    'picker:publish:download',
    'picker:versioncontrol',
    'picker:versioncontrol:diffPicker',
    'picker:store:cms',
    'picker:team:management',
    'picker:project:cms'
];

const PROJECT_MENUS = ['builds-publish', 'version control', 'team'];

const PROJECT_PICKER = 'picker-project';
const EXPORT_BTN = '[data-action="project-export"]';
const PROJECTS_BTN = '.project-cms-button';
const STORE_BTN = '.pcui-asset-panel-btn-store';
const VERSION_BTN = '.pcui-button.version';
const REPO_URL = 'https://github.com/playcanvas/editor';

type WithUi<T> = HTMLElement & { ui?: T };

// the `editor` global only exists once the core entry has evaluated, so defer past module eval and
// subscribe to 'loaded', which fires after every 'load' handler has built its toolbar
document.addEventListener('DOMContentLoaded', () =>
    editor.once('loaded', () => {
        // a TooltipHandle is only owned by the module that attached it, so find it by the hover it
        // answers, and give the element one of its own if it has none
        const retitle = (dom: HTMLElement) => {
            dom.dispatchEvent(new MouseEvent('mouseover'));
            const tip = document.querySelector<WithUi<TooltipHandle>>('.pcui-tooltip:not(.pcui-hidden)');
            dom.dispatchEvent(new MouseEvent('mouseout'));
            if (tip?.ui) {
                tip.ui.text = MSG;
            } else {
                TooltipHandle.attach({ target: dom, text: MSG, align: 'bottom' });
            }
        };

        const off = (el: Element | null | undefined) => {
            if (!el) {
                return;
            }
            retitle(el.dom);
            el.enabled = false;

            // the project picker re-enables its buttons on every open
            el.on('enable', () => {
                el.enabled = false;
            });
        };

        const button = (dom: WithUi<Button> | null | undefined) => off(dom?.ui);

        button(document.querySelector<WithUi<Button>>('[data-toolbar-id="publish"]'));

        const strip: Container | null = editor.call('layout.toolbar.scene');
        button(strip?.dom.querySelector<WithUi<Button>>('[data-action="project-home"]'));
        button(strip?.dom.querySelector<WithUi<Button>>('[data-action="version-control"]'));
        button(document.querySelector<WithUi<Button>>(EXPORT_BTN));
        button(document.querySelector<WithUi<Button>>(PROJECTS_BTN));

        // the store is unreachable rather than merely disabled, and its tooltip is the shared legacy one
        const store = document.querySelector<WithUi<Button>>(STORE_BTN)?.ui;
        if (store) {
            store.hidden = true;
        }

        // hosted renders `v<version>` and opens the matching release notes; lite mode has no release,
        // so drop the `v` and swap the button for a real link to the repo, keeping its styling
        const badge = document.querySelector<HTMLElement>(VERSION_BTN);
        if (badge) {
            const link = document.createElement('a');
            for (const { name, value } of Array.from(badge.attributes)) {
                link.setAttribute(name, value);
            }
            link.classList.remove('updated');
            link.href = REPO_URL;
            link.target = '_blank';
            link.rel = 'noopener';
            link.title = 'View the editor on GitHub';
            link.style.textDecoration = 'none';
            link.textContent = config.version;
            badge.replaceWith(link);
        }

        // toggleMenu alone is not enough: the sidebar's `li { display: flex }` outranks pcui's
        // hidden class, and refreshUI() unhides every menu on each open. the picker's own `hidden`
        // class (used by registerPanel) does hide the item and survives refreshUI
        const menus = document.querySelector(`.${PROJECT_PICKER} .left > .ui-list`);
        for (const name of PROJECT_MENUS) {
            menus?.querySelector(`li.${name.replace(' ', '-')}`)?.classList.add('hidden');
            editor.call('picker:project:toggleMenu', name, false);
        }

        for (const name of PICKERS) {
            editor.methodRemove(name);
            editor.method(name, () => editor.call('status:text', MSG));
        }
    })
);
