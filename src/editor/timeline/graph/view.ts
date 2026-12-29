import { Button, Container, Label, Menu, Panel, SelectInput } from '@playcanvas/pcui';

import type { Key } from '../../../timeline-runtime/core/timeline';

import { graphCanvas } from './canvas';
import { changeMode, movePoints, sample as axisSample, setOscillator, tangent } from './edit';
import type { Edit } from './edit';
import { graphIcon } from './icon';
import { oscillatorDialog } from './oscillator';

type Host = {
    select: (tick: number, ticks: Set<number>) => void;
    focusKeys: (only?: number) => void;
    closed: () => void;
    deleteSelected: () => void;
    playing: () => boolean;
    editable: () => boolean;
    snap: (anchor: number, dt: number) => number;
    shift: Parameters<typeof movePoints>[4];
    preview: (draft?: Edit) => void;
    commit: (source: Key[], from: number, edit: Edit) => void;
};

const channels = (['position', 'rotation', 'scale'] as const).flatMap((group) =>
    (['x', 'y', 'z'] as const).map((axis, i) => ({
        group,
        axis,
        color: ['#ff8179', '#8fda94', '#70baff'][i],
        label: group[0].toUpperCase() + group.slice(1) + ' ' + axis.toUpperCase()
    }))
);

function createView(close: () => void, host: Host) {
    const hierarchy = editor.call('layout.hierarchy');
    const sidebar = new Panel({
        class: 'tl-graph',
        headerText: 'GRAPH EDITOR',
        panelType: 'normal',
        width: Math.max(196, hierarchy.dom.offsetWidth),
        scrollable: true,
        collapsible: true,
        collapseHorizontally: true,
        resizable: 'right',
        resizeMin: 196,
        resizeMax: 512
    });
    editor.call('layout.root').append(sidebar);
    const root = sidebar.dom;
    const side = document.createElement('div');
    const mode = new SelectInput({
        class: 'tl-graph-mode',
        enabled: false,
        options: ['Bezier', 'Constant', 'Linear', 'Oscillator'].map((t) => ({ t, v: t.toLowerCase() }))
    });
    mode.dom.setAttribute('aria-label', 'Interpolation');
    mode.dom.prepend(graphIcon());
    sidebar.append(new Label({ text: 'Transform', class: 'tl-graph-title' }));
    const info = document.createElement('div');
    info.className = 'tl-graph-warning';
    info.setAttribute('role', 'status');
    const controls = new Container({ class: 'inspector-controls' });
    const exit = new Button({ icon: 'E131', class: 'back' });
    exit.dom.setAttribute('aria-label', 'Close graph editor');
    sidebar.header.append(controls);
    controls.append(exit);
    exit.dom.onmousedown = (e) => e.stopPropagation();
    exit.on('click', (e) => {
        e.stopPropagation();
        close();
    });
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'Transform graph');
    side.className = 'tl-graph-axes';
    sidebar.content.dom.append(side);
    canvas.className = 'tl-graph-canvas';
    // Scene hover picking is driven by window mouse events even when its canvas is hidden.
    editor.emit('viewport:hover', false);
    canvas.onmouseenter = () => editor.emit('viewport:hover', false);
    canvas.onmousemove = canvas.ondragover = (event: MouseEvent) => event.stopPropagation();
    document.getElementById('layout-viewport')!.prepend(canvas, mode.dom, info);
    let draft: Edit | undefined;
    let menu: Menu | undefined;
    let cancelDialog: (() => void) | undefined;
    let warning = '';
    function alignedNotice(side: 'in' | 'out') {
        const point = side === 'in' ? b : a;
        const other = side === 'in' ? keys.find((k) => k.tick > b.tick && axisSample(k, selected)) : point;
        return point &&
            other &&
            axisSample(point, selected)?.curve?.handles !== 'free' &&
            axisSample(other, selected)?.curve?.mode === 'bezier' &&
            (side === 'in' || keys.some((k) => k.tick < point.tick && axisSample(k, selected)))
            ? 'Aligned · adjacent curve changes'
            : '';
    }
    const interval = () => ({ keys, a, b, channel: selected });
    function finish(commit: boolean) {
        const result = draft;
        draft = undefined;
        warning = '';
        host.preview();
        if (commit && result && host.editable()) {
            try {
                host.commit(keys, b.tick, result);
            } catch (error) {
                warning = String(error);
            }
        }
        render();
    }
    function preview(make: () => Edit | undefined) {
        if (!host.editable()) {
            plot.cancel();
            return;
        }
        try {
            draft = make();
        } catch (error) {
            warning = String(error);
            draft = undefined;
        }
        host.preview(draft);
        render();
    }
    function apply(make: () => Edit | undefined) {
        if (!host.editable() || plot.dragging) return;
        try {
            const result = make();
            if (result) host.commit(keys, b.tick, result);
        } catch (error) {
            warning = String(error);
        }
        render();
    }
    const plot = graphCanvas(canvas, {
        playing: host.playing,
        editable: host.editable,
        select: host.select,
        move(ticks, anchor, dt, dv) {
            const delta = host.snap(anchor, dt);
            warning = '';
            preview(() => {
                const moved = movePoints(interval(), ticks, delta, dv, host.shift);
                if (!moved && (delta || dv)) warning = 'Move blocked';
                return moved;
            });
        },
        handle(side, weight, slope, outer) {
            warning = alignedNotice(side);
            preview(() => tangent(interval(), side, { weight, slope }, outer));
        },
        oscillator(event) {
            const curve = axisSample(b, selected)?.curve;
            if (curve?.mode !== 'oscillator' || cancelDialog) return;
            cancelDialog = oscillatorDialog(
                event,
                curve,
                (next) => preview(() => setOscillator(interval(), next)),
                (commit) => {
                    cancelDialog = undefined;
                    finish(commit);
                }
            );
        },
        menu(side, event) {
            menu?.destroy();
            menu = new Menu({
                class: 'tl-graph-menu',
                items: (['aligned', 'free'] as const).map((value) => ({
                    text: value === 'aligned' ? 'Aligned' : 'Free',
                    onSelect: () => apply(() => tangent(interval(), side, value))
                }))
            });
            editor.call('layout.root').append(menu);
            menu.position(event.clientX, event.clientY);
            menu.hidden = false;
        },
        finish
    });
    let syncing = false;
    mode.on('change', () => {
        if (syncing) return;
        if (!host.editable() || plot.dragging) return;
        apply(() => changeMode(interval(), mode.value as Parameters<typeof changeMode>[1]));
    });
    let selected = channels[0];
    let selection: Set<number>;
    let keys: Key[], a: Key | undefined, b: Key, time: number;
    const buttons = channels.map((channel) => {
        const button = document.createElement('button');
        button.textContent = channel.label;
        button.style.setProperty('--axis', channel.color);
        button.onclick = () => {
            plot.cancel();
            if (selected === channel) return;
            selected = channel;
            // Other selected keys may have no value on the new axis.
            if (selection.size > 1) host.focusKeys(b.tick);
            else render();
        };
        side.append(button);
        return button;
    });
    let cachedKeys: Key[] | undefined;
    let cachedChannel: typeof selected | undefined;
    let samples: NonNullable<ReturnType<typeof axisSample>>[] = [];
    function render() {
        const { group, color } = selected;
        const end = draft?.keys.find((k) => k.tick === draft?.tick) ?? b;
        const list = draft?.keys ?? keys;
        if (cachedKeys !== list || cachedChannel !== selected) {
            cachedKeys = list;
            cachedChannel = selected;
            samples = [];
            for (const key of list) {
                const point = axisSample(key, selected);
                if (point) samples.push(point);
            }
        }
        const previous = list.findLast((key) => key.tick < end.tick && axisSample(key, selected));
        if (!draft) a = previous;
        const first = axisSample(previous, selected);
        const last = axisSample(end, selected);
        mode.enabled = !!last && host.editable();
        syncing = true;
        mode.value = last ? (last.curve?.mode ?? 'linear') : '';
        syncing = false;
        info.textContent = warning;
        info.hidden = !warning;
        buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(selected === channels[i])));
        plot.update(
            {
                samples,
                selection: draft ? new Set(Array.from(selection, (t) => t + (end.tick - b.tick))) : selection,
                a: first,
                b: last,
                before: first && samples.findLast((point) => point.tick < first.tick),
                after: samples.find((point) => point.tick > end.tick),
                end: end.tick,
                color,
                degrees: group === 'rotation'
            },
            draft?.tick ?? time
        );
    }
    // Keep pointer input inside this viewport, including native middle-click scrolling.
    root.onmousedown = (e) => {
        if (e.button === 1) e.preventDefault();
        e.stopPropagation();
    };
    root.onauxclick = (e) => e.preventDefault();
    root.onwheel = (e) => e.stopPropagation();
    root.onkeydown = (e) => {
        if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
            plot.cancel();
            return;
        }
        if (e.key === 'Delete' && e.target === canvas && !e.repeat && !plot.dragging && host.editable()) {
            e.preventDefault();
            host.deleteSelected();
        }
        if (e.key === 'Escape') {
            if (plot.dragging) plot.cancel();
            else close();
        }
        e.stopPropagation();
    };
    mode.dom.onkeydown = root.onkeydown;
    canvas.onkeydown = root.onkeydown;
    // Focus can move from a Sound band to its point without changing the selected tick.
    canvas.onfocus = () => host.focusKeys();
    canvas.onmousedown = root.onmousedown;
    canvas.onauxclick = root.onauxclick;
    canvas.focus({ preventScroll: true });
    return {
        center: plot.center,
        update(list: Key[], key: Key, tick: number, ticks: Set<number>) {
            const changed = keys !== list || b !== key;
            if (changed || !host.editable()) {
                cancelDialog?.();
                if (changed || plot.dragging) plot.cancel();
                if (menu) menu.hidden = true;
            }
            if (!changed && selection === ticks && mode.enabled === (!!axisSample(key, selected) && host.editable())) {
                if (time !== tick) {
                    time = tick;
                    if (!draft) plot.setTime(tick);
                }
                return;
            }
            selection = ticks;
            time = tick;
            if (changed) {
                warning = '';
                keys = list;
                b = key;
                if (!cachedKeys) selected = channels.find((channel) => axisSample(key, channel)) ?? channels[0];
            }
            render();
        },
        destroy() {
            cancelDialog?.();
            menu?.destroy();
            plot.destroy();
            mode.dom.remove();
            mode.destroy();
            info.remove();
            canvas.remove();
            sidebar.destroy();
        }
    };
}

export function graphEditor(host: Host) {
    let view: ReturnType<typeof createView> | undefined;
    let owner: string;
    let focus: HTMLElement | undefined;
    function close() {
        if (!view) return;
        const restore = document.activeElement?.closest('.tl-graph, .tl-graph-canvas, .tl-graph-mode');
        view.destroy();
        view = undefined;
        if (restore && focus?.isConnected) focus.focus({ preventScroll: true });
        focus = undefined;
    }
    return {
        get active() {
            return !!view;
        },
        center(tick: number) {
            view?.center(tick);
        },
        open(button: HTMLElement, target: string) {
            owner = target;
            if (view) return;
            focus = button;
            view = createView(() => {
                close();
                host.closed();
            }, host);
        },
        sync(target: string, keys: Key[], key: Key | undefined, tick: number, ticks?: Set<number>) {
            if (key && ticks && target === owner) view?.update(keys, key, tick, ticks);
            else close();
        },
        close
    };
}
