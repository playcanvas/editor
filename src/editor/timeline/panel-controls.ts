import { Panel } from '@playcanvas/pcui';

import { TooltipHandle } from '@/common/tooltips';

export function createControls(refresh: () => void) {
    const prefs = 'editor:layout:timeline:';
    const stored = (key: string) => editor.call('localStorage:get', prefs + key);
    const remember = (key: string, value: number | boolean) => editor.call('localStorage:set', prefs + key, value);
    const panel = new Panel({
        id: 'layout-timeline',
        headerText: 'TIMELINE',
        panelType: 'normal',
        collapsible: true,
        collapsed: stored('collapse') ?? true,
        resizable: 'top',
        height: Math.min(stored('height') || 260, Math.max(150, window.innerHeight / 3)),
        resizeMin: 150,
        resizeMax: 480,
        scrollable: true
    });
    const layout = editor.call('layout.root');
    layout.dom.classList.add('has-timeline');
    layout.append(panel);
    const body = document.createElement('div');
    body.className = 'tl-body';
    panel.content.dom.appendChild(body);
    const toolbar = document.createElement('div');
    toolbar.className = 'tl-actions';
    toolbar.addEventListener('click', (event) => event.stopPropagation());
    panel.header.dom.append(toolbar);
    const lanes = document.createElement('div');
    lanes.className = 'tl-lanes';
    const header = document.createElement('div');
    header.className = 'tl-ruler';
    const title = document.createElement('div');
    title.className = 'tl-title';
    const name = document.createElement('span');
    title.append(name);
    const ruler = document.createElement('canvas');
    ruler.setAttribute('aria-label', 'Timeline ruler');
    header.append(title, ruler);
    lanes.append(header);
    const fields = document.createElement('div');
    fields.className = 'tl-controls';
    const status = document.createElement('output');
    body.append(lanes, fields);

    const tooltip = TooltipHandle.make({ align: 'bottom', class: 'pcui-tooltip-clipboard' });
    let tooltipTarget: HTMLElement | undefined;
    function hideTooltip() {
        tooltip.hidden = true;
        tooltip.detach();
        tooltipTarget = undefined;
    }
    function updateTooltip() {
        if (!tooltipTarget) return;
        const text = tooltipTarget.dataset.tooltip!;
        if (tooltip.text !== text) tooltip.text = text;
        tooltip.class.toggle('inactive', tooltipTarget.matches(':disabled'));
    }
    function setTooltip(target: HTMLElement, text: string) {
        if (target.dataset.tooltip === undefined) {
            target.addEventListener('mouseenter', (event) => {
                if (event.buttons) return;
                tooltipTarget = target;
                updateTooltip();
                tooltip.attach(target);
            });
            target.addEventListener('mouseleave', hideTooltip);
        }
        target.dataset.tooltip = text;
        if (tooltipTarget === target) updateTooltip();
    }
    lanes.addEventListener('pointerdown', hideTooltip, true);
    lanes.addEventListener('scroll', hideTooltip);
    panel.on('collapse', hideTooltip);
    panel.on('destroy', () => tooltip.destroy());

    function button(parent: HTMLElement, label: string, action: (event: MouseEvent) => void) {
        const element = document.createElement('button');
        element.textContent = label;
        element.onclick = action;
        parent.append(element);
        return element;
    }

    function number(label: string, change: (n: number) => void) {
        const wrapper = document.createElement('label');
        wrapper.textContent = label + ' ';
        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.onkeydown = (event) => {
            event.stopPropagation();
            if (event.key === 'Enter') input.blur();
        };
        input.onchange = () => {
            if (Number.isFinite(input.valueAsNumber)) change(input.valueAsNumber);
            else refresh();
        };
        wrapper.append(input);
        fields.append(wrapper);
        return input;
    }

    function icon(path: string) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 20 20');
        svg.setAttribute('aria-hidden', 'true');
        const shape = document.createElementNS(svg.namespaceURI, 'path');
        shape.setAttribute('d', path);
        shape.setAttribute('fill-rule', 'evenodd');
        svg.append(shape);
        return svg;
    }

    type ButtonIcon = string | { glyph: string };
    function setIcon(element: HTMLButtonElement, label: string, symbol: ButtonIcon) {
        setTooltip(element, label);
        element.setAttribute('aria-label', label);
        if (typeof symbol === 'string') {
            delete element.dataset.icon;
            element.replaceChildren(icon(symbol));
        } else {
            element.replaceChildren();
            element.dataset.icon = symbol.glyph;
        }
    }
    function iconButton(parent: HTMLElement, label: string, symbol: ButtonIcon, action: (event: MouseEvent) => void) {
        const element = button(parent, '', action);
        element.className = parent === toolbar ? 'tl-transport pcui-button' : 'tl-transport';
        setIcon(element, label, symbol);
        return element;
    }

    function releaseTooltip(target: HTMLElement) {
        if (tooltipTarget === target) hideTooltip();
    }

    return {
        panel,
        body,
        toolbar,
        lanes,
        header,
        title,
        name,
        ruler,
        fields,
        status,
        remember,
        hideTooltip,
        updateTooltip,
        setTooltip,
        releaseTooltip,
        button,
        number,
        setIcon,
        iconButton
    };
}
