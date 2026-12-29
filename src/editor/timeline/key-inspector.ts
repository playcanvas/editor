import { BooleanInput, Button, LabelGroup, VectorInput } from '@playcanvas/pcui';
import type { Container } from '@playcanvas/pcui';

import type { Key, Transform } from '../../timeline-runtime/core/timeline';

import { graphIcon } from './graph/icon';

// Keep the Entity inspector bound to its Observer throughout the preview.
export function transformInspector(section: Container, openGraph: (button: HTMLElement) => void) {
    function field(text: string, input: BooleanInput | VectorInput) {
        input.dom.setAttribute('aria-label', text);
        if (input instanceof BooleanInput) input.dom.setAttribute('role', 'checkbox');
        const row = new LabelGroup({ text, field: input });
        section.append(row);
        return row;
    }
    const toggle = new BooleanInput();
    field('Transform', toggle);
    const enabled = new BooleanInput();
    const fields = [field('Enabled', enabled)];
    let current: Key | undefined;
    let sample: () => Transform;
    let edit: (key: Key) => void;
    let writing = false;
    let sliding = false;
    toggle.on('change', (on: boolean) => {
        if (writing || !current) return;
        const next = { ...current };
        if (on) next.transform = sample();
        else delete next.transform;
        edit(next);
    });
    enabled.on('change', (value: boolean) => {
        if (!writing && current?.transform) edit({ ...current, transform: { ...current.transform, enabled: value } });
    });
    const axes = (['position', 'rotation', 'scale'] as const).flatMap((path) => {
        const vector = new VectorInput({ dimensions: 3, value: [0, 0, 0], precision: 6 });
        fields.push(field(path[0].toUpperCase() + path.slice(1), vector));
        return vector.inputs.map((input, i) => {
            const axis = (['x', 'y', 'z'] as const)[i];
            const item = { path, axis, input, displayed: input.value };
            input.on('change', () => {
                if (!writing && !sliding) commit();
            });
            input.on('slider:mousedown', () => {
                sliding = true;
            });
            input.on('slider:mouseup', () => {
                sliding = false;
                commit();
            });
            return item;
        });
    });
    const open = new Button({ text: 'OPEN GRAPH EDITOR', class: 'tl-open-graph' });
    open.dom.prepend(graphIcon());
    open.on('click', () => openGraph(open.dom));
    section.append(open);
    function commit() {
        if (!current?.transform) return;
        const transform = { ...current.transform };
        let changed = false;
        for (const { path, axis, input, displayed } of axes) {
            const value = input.value;
            if (!Number.isFinite(value) || value === displayed) continue;
            transform[path] = { ...transform[path], [axis]: value };
            changed = true;
        }
        if (changed) edit({ ...current, transform });
    }
    function update(key?: Key) {
        if (current === key) return;
        current = key;
        writing = true;
        try {
            section.hidden = !key;
            toggle.value = !!key?.transform;
            open.hidden = !toggle.value;
            for (const row of fields) row.hidden = !toggle.value;
            const fallback = key?.transform ? sample() : undefined;
            enabled.value = key?.transform?.enabled ?? fallback?.enabled ?? true;
            if (fallback) enabled.dom.dataset.timelineProperty = 'enabled';
            else delete enabled.dom.dataset.timelineProperty;
            for (const item of axes) {
                const { input, path, axis } = item;
                input.dom.classList.toggle('tl-key-value', !!fallback);
                if (!fallback) {
                    delete input.dom.dataset.timelineProperty;
                    continue;
                }
                input.dom.dataset.timelineProperty = path + '.' + axis;
                input.value = key?.transform?.[path]?.[axis] ?? fallback[path]![axis]!;
                item.displayed = input.value;
            }
        } finally {
            writing = false;
        }
    }
    return {
        link(guid: string, key: Key, read: () => Transform, change: (key: Key) => void) {
            sample = read;
            edit = change;
            update(key);
            return {
                guid,
                tick: key.tick,
                update,
                edit,
                release() {
                    sliding = false;
                    update();
                }
            };
        }
    };
}
