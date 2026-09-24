import { Button } from '@playcanvas/pcui';

import { backend, UNSUPPORTED } from '@/common/backend';
import { TooltipHandle } from '@/common/tooltips';

editor.once('load', () => {
    const toolbar = editor.call('layout.toolbar');

    const button = new Button({
        class: ['pc-icon', 'publish-download'],
        icon: 'E237'
    });
    toolbar.append(button);
    editor.call('toolbar:register', { id: 'publish', label: 'Publish / Download', group: 'main', button });

    // the picker lists builds, so it needs the backend's publishing service
    const supported = !!backend().publishing;
    button.enabled = supported;

    button.on('click', () => {
        editor.call('picker:builds-publish');
    });

    editor.on('picker:builds-publish:open', () => {
        button.class.add('active');
    });

    editor.on('picker:builds-publish:close', () => {
        button.class.remove('active');
    });

    TooltipHandle.attach({
        target: button.dom,
        text: supported ? 'Publish / Download' : UNSUPPORTED,
        align: 'left',
        root: editor.call('layout.root')
    });
});
