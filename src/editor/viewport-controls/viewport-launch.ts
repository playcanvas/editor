import { Container, Button, BooleanInput, Label, Divider } from '@playcanvas/pcui';

import { TooltipHandle } from '@/common/tooltips';
import { config } from '@/editor/config';
import { profilerParam } from '@/editor/mcp/engine-version';

editor.once('load', () => {
    const root = editor.call('layout.root');
    const viewport = editor.call('layout.viewport');
    const legacyScripts = editor.call('settings:project').get('useLegacyScripts');

    const settings = editor.call('settings:projectUser');

    const releaseCandidate = config.engineVersions.releaseCandidate?.version;

    // panel
    const panel = new Container({
        class: ['control-strip', 'top-right']
    });
    viewport.append(panel);

    editor.method('layout.toolbar.launch', () => {
        return panel;
    });

    // launch
    const launch = new Container({
        class: 'launch',
        enabled: false
    });
    editor.on('scene:load', () => {
        launch.enabled = true;
    });
    editor.on('scene:unload', () => {
        launch.enabled = false;
    });

    const buttonLaunch = new Button({
        class: 'control-strip-btn',
        icon: 'E131',
        text: 'Launch'
    });
    launch.append(buttonLaunch);
    editor.method('layout.toolbar.launch:button', () => buttonLaunch);

    const tooltipLaunch = TooltipHandle.attach({
        target: buttonLaunch.dom,
        text: 'Launch the scene (Shift-click to open in popup)',
        align: 'right',
        root: root
    });
    // Prevent the tooltip from intercepting mouse events when moving to adjacent buttons
    tooltipLaunch.style.pointerEvents = 'none';

    const launchOptions = {};

    // the last launched window, so launch:start can adopt an already-open app
    let lastLaunch: { window: Window } | null = null;

    const launchApp = (
        deviceOptions: {
            webgpu?: boolean;
            webgl2?: boolean;
            webgl1?: boolean;
            [key: string]: boolean | undefined;
        } = {},
        popup?: boolean
    ) => {
        let url = config.url.launch + config.scene.id;

        const query = [];

        if (deviceOptions.webgpu) {
            query.push('device=webgpu');
        } else if (deviceOptions.webgl2) {
            query.push('device=webgl2');
        } else if (deviceOptions.webgl1) {
            query.push('device=webgl1');
        }

        if (launchOptions.debug) {
            query.push('debug=true');
        }

        if (launchOptions.concatenate) {
            query.push('concatenateScripts=true');
        }

        if (launchOptions.disableBundles) {
            query.push('useBundles=false');
        }

        if (launchOptions.ministats) {
            query.push('ministats=true');
        }

        if (launchOptions.inspector) {
            query.push('inspector=true');
        }

        // the editor relays the launch page to MCP, so it opens no socket of its own
        const withMcp = editor.call('mcp:status') === 'connected';

        const params = new URLSearchParams(location.search);
        let version = config.engineVersions.current?.version ?? '';
        if (params.has('use_local_engine')) {
            query.push(`use_local_engine=${params.get('use_local_engine')}`);
        } else if (releaseCandidate && launchOptions.releaseCandidate) {
            version = releaseCandidate;
            query.push(`version=${version}`);
        } else {
            const engineVersion = editor.call('settings:session').get('engineVersion');
            if (engineVersion && engineVersion !== 'current') {
                version = config.engineVersions[engineVersion].version;
                query.push(`version=${version}`);
            }
        }

        if (launchOptions.profiler) {
            query.push(`${profilerParam(version)}=true`);
        }

        if (params.has('use_local_frontend')) {
            query.push(`use_local_frontend=${params.get('use_local_frontend')}`);
        }

        if (query.length) {
            url += `?${query.join('&')}`;
        }

        const features = popup ? 'popup' : undefined;
        const launcher = window.open('', '_blank', features);
        if (launcher) {
            launcher.opener = null;
            launcher.location = url;
            lastLaunch = { window: launcher };
            if (withMcp) {
                editor.call('mcp:relay:attach', launcher);
            }
        }
    };

    editor.method('launch:window', () => lastLaunch);

    // MCP reads the tick-box state so launch_start picks the same engine as the button
    editor.method('launch:options', () => ({ ...launchOptions }));

    // MCP launches record their window here too, so there is one source of truth
    editor.method('launch:window:track', (win: Window) => {
        lastLaunch = { window: win };
    });

    buttonLaunch.on('click', (e: MouseEvent) => launchApp({}, e.shiftKey));

    const panelOptions = new Container({
        class: 'options',
        hidden: true
    });
    launch.append(panelOptions);

    const createButton = (name, title) => {
        const launch = new Container({
            class: 'launch',
            enabled: false
        });
        panelOptions.append(launch);

        editor.on('scene:load', () => {
            launch.enabled = true;
        });
        editor.on('scene:unload', () => {
            launch.enabled = false;
        });

        const button = new Button({
            icon: 'E131',
            text: title
        });
        launch.append(button);

        const divider = new Divider();
        divider.on('click', (e: MouseEvent) => e.stopPropagation());

        launch.append(divider);
        launch.on('click', (e: MouseEvent) => launchApp({ [name]: true }, e.shiftKey));

        return button;
    };

    const createOption = (name: string, title: string) => {
        const panel = new Container({
            class: `launch-option-${name}`
        });
        panelOptions.append(panel);

        const option = new BooleanInput({
            class: 'tick',
            value: false
        });
        option.style.marginTop = '6px';
        panel.append(option);

        option.on('click', (e: MouseEvent) => {
            e.stopPropagation();
        });

        const label = new Label({
            text: title
        });
        panel.append(label);

        panel.on('click', () => {
            option.value = !option.value;
        });

        launchOptions[name] = false;
        option.on('change', (value: boolean) => {
            launchOptions[name] = value;
        });

        return option;
    };

    const launchWithWebGpu = createButton('webgpu', `Launch with WebGPU${editor.projectEngineV2 ? '' : ' (beta)'}`);

    const tooltipPreferWebGpu = TooltipHandle.attach({
        target: launchWithWebGpu.parent.dom,
        text: `Launch the scene using WebGPU${editor.projectEngineV2 ? '' : ' (beta)'}.`,
        align: 'right',
        root: root
    });
    tooltipPreferWebGpu.class.add('launch-tooltip');

    const launchWithWebGL2 = createButton('webgl2', 'Launch with WebGL 2.0');
    const tooltipPreferWebGl2 = TooltipHandle.attach({
        target: launchWithWebGL2.parent.dom,
        text: 'Launch the scene using WebGL 2.0.',
        align: 'right',
        root: root
    });
    tooltipPreferWebGl2.class.add('launch-tooltip');

    const launchWithWebGL1 = createButton('webgl1', 'Launch with WebGL 1.0');
    const tooltipPreferWebGl1 = TooltipHandle.attach({
        target: launchWithWebGL1.parent.dom,
        text: 'Launch the scene using WebGL 1.0.',
        align: 'right',
        root: root
    });
    tooltipPreferWebGl1.class.add('launch-tooltip');
    launchWithWebGL1.parent.hidden = editor.projectEngineV2;

    const optionProfiler = createOption('profiler', 'Profiler');
    const tooltipProfiler = TooltipHandle.attach({
        target: optionProfiler.parent.dom,
        text: 'Open the Inspector on its Performance tab, recording from the start of the application. Requires Engine 2.23 or later.',
        align: 'right',
        root: root
    });
    tooltipProfiler.class.add('launch-tooltip');

    const optionDebug = createOption('debug', 'Debug');

    let suspendDebug = false;
    optionDebug.value = settings.get('editor.launchDebug');
    settings.on('editor.launchDebug:set', (value: boolean) => {
        suspendDebug = true;
        optionDebug.value = value;
        suspendDebug = false;
    });
    optionDebug.on('change', (value: boolean) => {
        if (suspendDebug) {
            return;
        }
        settings.set('editor.launchDebug', value);
    });

    const tooltipDebug = TooltipHandle.attach({
        target: optionDebug.parent.dom,
        text: 'Enable the logging of warning and error messages to the JavaScript console.',
        align: 'right',
        root: root
    });
    tooltipDebug.class.add('launch-tooltip');

    if (!legacyScripts) {
        const optionConcatenate = createOption('concatenate', 'Concatenate Scripts (Classic)');
        const tooltipConcatenate = TooltipHandle.attach({
            target: optionConcatenate.parent.dom,
            text: 'Concatenate Classic scripts on launch to reduce scene load time.',
            align: 'right',
            root: root
        });
        tooltipConcatenate.class.add('launch-tooltip');
    }

    if (editor.call('users:hasFlag', 'hasBundles')) {
        const optionDisableBundles = createOption('disableBundles', 'Disable Asset Bundles');

        const tooltipBundles = TooltipHandle.attach({
            target: optionDisableBundles.parent.dom,
            text: 'Disable loading assets from Asset Bundles.',
            align: 'right',
            root: root
        });
        tooltipBundles.class.add('launch-tooltip');
    }

    // mini-stats
    const optionMiniStats = createOption('ministats', 'Mini stats');
    optionMiniStats.value = settings.get('editor.launchMinistats');
    settings.on('editor.launchMinistats:set', (value: boolean) => {
        if (value !== optionMiniStats.value) {
            optionMiniStats.value = value;
        }
    });
    optionMiniStats.on('change', (value: boolean) => {
        settings.set('editor.launchMinistats', value);
    });
    TooltipHandle.attach({
        target: optionMiniStats.parent.dom,
        text: 'Show the MiniStats in the launched application.',
        align: 'right',
        root: root
    }).class.add('launch-tooltip');

    // inspector
    const optionInspector = createOption('inspector', 'Inspector');
    optionInspector.value = settings.get('editor.launchInspector');
    settings.on('editor.launchInspector:set', (value: boolean) => {
        if (value !== optionInspector.value) {
            optionInspector.value = value;
        }
    });
    optionInspector.on('change', (value: boolean) => {
        settings.set('editor.launchInspector', value);
    });
    TooltipHandle.attach({
        target: optionInspector.parent.dom,
        text: 'Show the Inspector debug panel in the launched application. Requires Engine 2.23 or later.',
        align: 'right',
        root: root
    }).class.add('launch-tooltip');

    // release-candidate
    if (releaseCandidate) {
        const optionReleaseCandidate = createOption('releaseCandidate', 'Use Latest Engine');
        optionReleaseCandidate.value = settings.get('editor.launchReleaseCandidate');
        settings.on('editor.launchReleaseCandidate:set', (value: boolean) => {
            if (value !== optionReleaseCandidate.value) {
                optionReleaseCandidate.value = value;
            }
        });
        optionReleaseCandidate.on('change', (value: boolean) => {
            settings.set('editor.launchReleaseCandidate', value);
        });
        TooltipHandle.attach({
            target: optionReleaseCandidate.parent.dom,
            text: `Launch the scene using the latest engine release (version ${releaseCandidate}).`,
            align: 'right',
            root: root
        }).class.add('launch-tooltip');
    }

    editor.method('launch', launchApp);

    editor.call('hotkey:register', 'launch', {
        key: 'Enter',
        ctrl: true,
        callback: function () {
            if (editor.call('picker:isOpen')) {
                return;
            }
            launchApp();
        }
    });

    let timeout;

    // show dropdown menu
    launch.dom.addEventListener('mouseenter', () => {
        if (!editor.call('permissions:read') || !launch.enabled) {
            return;
        }

        panelOptions.hidden = false;
        if (timeout) {
            clearTimeout(timeout);
        }
    });

    // hide dropdown menu after a delay
    launch.dom.addEventListener('mouseleave', () => {
        if (!editor.call('permissions:write')) {
            return;
        }

        if (timeout) {
            clearTimeout(timeout);
        }
        timeout = setTimeout(() => {
            panelOptions.hidden = true;
            timeout = null;
        }, 50);
    });

    // cancel hide
    panel.dom.addEventListener('mouseenter', () => {
        if (!panelOptions.hidden && timeout) {
            clearTimeout(timeout);
        }
    });

    // hide options after a while
    panel.dom.addEventListener('mouseleave', () => {
        if (timeout) {
            clearTimeout(timeout);
        }
        timeout = setTimeout(() => {
            panelOptions.hidden = true;
            timeout = null;
        }, 50);
    });

    // fullscreen
    const buttonExpand = new Button({
        class: ['control-strip-btn', 'expand'],
        icon: 'E127'
    });
    panel.append(buttonExpand);
    panel.append(launch);

    buttonExpand.on('click', () => {
        editor.call('viewport:expand');
    });

    const tooltipExpand = TooltipHandle.attach({
        target: buttonExpand.dom,
        text: 'Hide Panels',
        align: 'top',
        root: root
    });

    editor.on('viewport:expand', (state: boolean) => {
        if (state) {
            tooltipExpand.text = 'Show Panels';
            buttonExpand.class.add('active');
        } else {
            tooltipExpand.text = 'Hide Panels';
            buttonExpand.class.remove('active');
        }

        tooltipExpand.hidden = true;
    });

    editor.on('toolbar:launch:refresh', () => {
        const { enableWebGpu, enableWebGl2 } = editor.call('settings:project').json();
        launchWithWebGpu.parent.hidden = enableWebGpu;
        launchWithWebGL2.parent.hidden = !enableWebGpu && enableWebGl2;
        launchWithWebGL1.parent.hidden = editor.projectEngineV2 || (!enableWebGpu && !enableWebGl2);
    });

    // collapse button text to icon-only when the viewport is too narrow
    const topLeft = document.querySelector('.control-strip.top-left');
    const minGap = 20;

    const topStrips = ':is(.control-strip.top-left, .control-strip.top-right)';
    const buttonSelector = [
        `${topStrips} > .pcui-button`,
        `${topStrips} > .control-strip-crumbs > .pcui-button`,
        `${topStrips} > .render > .pcui-button`,
        `${topStrips} > .camera > .pcui-button`,
        `${topStrips} > .launch > .pcui-button`
    ].join(', ');

    const restoreButtonText = () => {
        document.querySelectorAll(buttonSelector).forEach((btn) => {
            const text = btn.getAttribute('data-full-text');
            if (text !== null) {
                // scene:name handlers registered earlier already wrote the new name, keep it
                if (!btn.textContent) {
                    btn.textContent = text;
                }
                btn.removeAttribute('data-full-text');
            }
        });
    };

    const clearButtonText = () => {
        document.querySelectorAll(buttonSelector).forEach((btn) => {
            if (btn.textContent) {
                btn.setAttribute('data-full-text', btn.textContent);
                btn.textContent = '';
            }
        });
    };

    const updateCompact = () => {
        // restore text to measure full width
        restoreButtonText();

        const leftRect = topLeft.getBoundingClientRect();
        const rightRect = panel.dom.getBoundingClientRect();

        if (leftRect.right + minGap > rightRect.left) {
            clearButtonText();
        }
    };

    editor.on('viewport:resize', updateCompact);
    editor.on('scene:name', updateCompact);
});
