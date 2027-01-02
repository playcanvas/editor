import { Overlay, Container, Label, Button } from '@playcanvas/pcui';

editor.once('load', () => {
    const root = editor.call('layout.root');

    const overlay = new Overlay({
        class: 'help-controls',
        clickable: true,
        hidden: true
    });

    overlay.dom.addEventListener(
        'mousewheel',
        (evt) => {
            evt.stopPropagation();
        },
        { passive: true }
    );

    // header
    const header = new Container({
        class: 'header'
    });
    overlay.append(header);

    const title = new Label({
        text: 'CONTROLS'
    });
    header.append(title);

    // close
    const btnClose = new Button({
        icon: 'E132'
    });
    btnClose.on('click', () => {
        overlay.hidden = true;
    });
    header.append(btnClose);

    // top image
    const imgTop = new Image();
    imgTop.src = `${config.url.frontend}static/img/help-controls.svg`;
    imgTop.classList.add('top');
    imgTop.draggable = false;
    overlay.append(imgTop);

    const container = new Container({
        class: 'container'
    });
    overlay.append(container);

    const legacyScripts = editor.call('settings:project').get('useLegacyScripts');

    const items = [
        {
            buttons: ['Ctrl', '$+', 'Enter'],
            title: 'Launch',
            icons: ['&#57649;']
        },
        {
            buttons: ['Ctrl', '$+', 'E'],
            title: 'New Entity',
            icons: ['&#57632;']
        },
        {
            buttons: ['Ctrl', '$+', 'C'],
            title: 'Copy Entity / Asset',
            icons: ['&#58193;']
        },
        {
            buttons: ['Ctrl', '$+', 'V'],
            title: 'Paste Entity / Asset',
            icons: ['&#58184;']
        },
        {
            buttons: ['Ctrl', '$+', 'Shift', '$+', 'V'],
            title: 'Paste Assets (keep folder structure)',
            icons: ['&#58184;']
        },
        {
            buttons: ['Delete', '$/', 'Ctrl', '$+', 'Backspace'],
            title: 'Delete Selected',
            icons: ['&#57636;']
        },
        {
            buttons: ['Ctrl', '$+', 'D'],
            title: 'Duplicate Entity',
            icons: ['&#57638;']
        },
        {
            buttons: ['N', '$/', 'F2'],
            title: 'Rename Entity / Asset',
            icons: ['&#57895;']
        },
        {
            buttons: ['F'],
            title: 'Focus on Entity',
            icons: ['&#58120;']
        },
        {
            buttons: ['Esc'],
            title: 'Clear Selection',
            icons: ['&#57650;']
        },
        {
            buttons: ['Shift', '$+', 'X'],
            title: 'Previous Selection',
            icons: ['&#57671;']
        },
        {
            buttons: ['Ctrl', '$+', 'Z'],
            title: 'Undo',
            icons: ['&#57620;']
        },
        {
            buttons: ['Ctrl', '$+', 'Y', '$/', 'Ctrl', '$+', 'Shift', '$+', 'Z'],
            title: 'Redo',
            icons: ['&#57621;']
        },
        {
            buttons: ['Ctrl', '$+', 'B'],
            title: 'Bake / Recalculate Lights',
            icons: ['&#57745;']
        },
        {
            buttons: ['Space'],
            title: 'Toggle All Panels',
            icons: ['&#57639;']
        },
        {
            buttons: ['1', '2', '3'],
            title: 'Translate / Rotate / Scale Gizmo',
            icons: ['&#57618;', '&#57619;', '&#57617;']
        },
        {
            buttons: ['4'],
            title: 'Resize Element Gizmo',
            icons: ['&#57666;']
        },
        {
            buttons: ['L'],
            title: 'Toggle space: World / Local ',
            icons: ['&#57879;']
        },
        {
            buttons: ['Numpad 1', '$/', 'Ctrl', '$+', 'Numpad 1'],
            title: 'Front / Back Camera',
            icons: ['&#57874;']
        },
        {
            buttons: ['Numpad 3', '$/', 'Ctrl', '$+', 'Numpad 3'],
            title: 'Right / Left Camera',
            icons: ['&#57874;']
        },
        {
            buttons: ['Numpad 7', '$/', 'Ctrl', '$+', 'Numpad 7'],
            title: 'Top / Bottom Camera',
            icons: ['&#57874;']
        },
        {
            buttons: ['Numpad 5'],
            title: 'Toggle Perspective / Orthographic',
            icons: ['&#57874;']
        },
        {
            buttons: ['Numpad 0'],
            title: 'Perspective Camera',
            icons: ['&#57874;']
        },
        {
            buttons: ['Shift', '$+', '?'],
            title: 'Controls',
            icons: ['&#57654;']
        },
        {
            buttons: ['Ctrl', '$+', 'Space'],
            title: 'How do I...?',
            icons: ['&#57656;']
        }
    ];

    if (!legacyScripts) {
        items.push({
            buttons: ['Ctrl', '$+', 'I'],
            title: 'Open Code Editor',
            icons: ['&#57648;']
        });

        items.push({
            buttons: ['Ctrl', '$+', 'S'],
            title: 'New Checkpoint',
            icons: ['&#58265;']
        });
    }

    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const row = document.createElement('div');
        row.classList.add('row');

        const buttons = document.createElement('div');
        buttons.classList.add('buttons');
        row.appendChild(buttons);

        for (let i = 0; i < item.buttons.length; i++) {
            const buttonLabel = item.buttons[i];
            const button = document.createElement('div');
            const divider = buttonLabel.startsWith('$');
            let sign = '';
            if (divider) {
                sign = buttonLabel.slice(1);
            }

            button.classList.add(divider ? 'divider' : 'button');
            if (sign === '+') {
                button.classList.add('plus');
            }
            if (sign === '/') {
                button.classList.add('or');
            }

            button.textContent = divider ? sign : buttonLabel;
            buttons.appendChild(button);
        }

        const title = document.createElement('div');
        title.classList.add('title');
        title.textContent = item.title;
        row.appendChild(title);

        for (let i = 0; i < item.icons.length; i++) {
            const iconHtml = item.icons[i];
            const icon = document.createElement('div');
            icon.classList.add('icon');
            icon.innerHTML = iconHtml;
            title.appendChild(icon);
        }

        container.append(row);
    }

    root.append(overlay);

    editor.method('help:controls', () => {
        overlay.hidden = false;
    });

    const onKey = function (e: KeyboardEvent) {
        if (e.keyCode === 27) {
            overlay.hidden = true;
        }
    };

    overlay.on('show', () => {
        editor.emit('help:controls:open');
        window.addEventListener('keydown', onKey);

        editor.emit('picker:open', 'controls');
    });

    overlay.on('hide', () => {
        editor.emit('help:controls:close');
        window.removeEventListener('keydown', onKey);

        editor.emit('picker:close', 'controls');
    });

    // hotkey
    editor.call('hotkey:register', 'help:controls', {
        key: '?',
        shift: true,
        callback: function () {
            editor.call('help:controls');
        }
    });
});
