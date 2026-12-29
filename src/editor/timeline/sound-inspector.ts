import { BooleanInput, Label, LabelGroup, NumericInput, SelectInput } from '@playcanvas/pcui';
import type { Container } from '@playcanvas/pcui';
import type { Entity } from 'playcanvas';

import type { SoundClip } from '../../timeline-runtime/core/sound';
import { TPS } from '../../timeline-runtime/core/timeline';
import type { Key } from '../../timeline-runtime/core/timeline';

import { choices, describe, seconds } from './sound-edit';

type Observer = { get(path: string): unknown };

export function slotPicker() {
    const menu = document.createElement('div');
    menu.className = 'tl-slot-menu';
    menu.setAttribute('role', 'menu');
    menu.tabIndex = -1;
    let closing = false;
    function close() {
        if (closing) return;
        closing = true;
        menu.remove();
        menu.replaceChildren();
        closing = false;
    }
    menu.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
    };
    menu.addEventListener('focusout', (e) => {
        if (!menu.contains(e.relatedTarget as Node | null)) close();
    });
    return {
        close,
        open(
            x: number,
            y: number,
            target: Observer,
            entity: Entity,
            key: Key | undefined,
            add: (name: string) => void
        ) {
            close();
            const list = choices(target, entity);
            if (!list.length) menu.textContent = 'Add a Slot in the Sound component.';
            for (const { name, reason } of list) {
                const item = document.createElement('button');
                const issue = reason || (key?.sound ? 'Sound already set' : '');
                item.disabled = !!issue;
                item.textContent = (name || '(empty)') + (issue ? ' — ' + issue : '');
                item.onclick = () => {
                    close();
                    add(name);
                };
                menu.append(item);
            }
            document.body.append(menu);
            menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 6)) + 'px';
            menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px';
            menu.focus({ preventScroll: true });
        }
    };
}

export function soundInspector(
    section: Container,
    add: (key: Key, name: string) => void,
    edit: (key: Key, clip: SoundClip, value?: SoundClip) => void
) {
    const toggle = new BooleanInput();
    toggle.dom.setAttribute('role', 'checkbox');
    const slot = new SelectInput();
    const loop = new SelectInput({
        options: [
            { v: 'inherit', t: 'Inherit' },
            { v: 'on', t: 'On' },
            { v: 'off', t: 'Off' }
        ]
    });
    const warning = new Label({ class: 'tl-anim-warning' });
    const groups = new Map<string, LabelGroup>();
    const inputs = new Map<string, NumericInput>();
    let key: Key | undefined;
    let clip: SoundClip | undefined;
    let observer: Observer;
    let target: Entity;
    let writing = false;
    function group(text: string, field: BooleanInput | NumericInput | SelectInput) {
        (field instanceof NumericInput ? field.input : field.dom).setAttribute('aria-label', text);
        const row = new LabelGroup({ text, field });
        groups.set(text, row);
        section.append(row);
    }
    group('Sound', toggle);
    group('Slot', slot);
    const numbers = [
        ['Duration (s)', 'durationTick', 1],
        ['Clip In (s)', 'clipInTick', 0],
        ['Volume', 'volume', 1],
        ['Pan', 'pan', 0],
        ['Fade In (s)', 'fadeInTick', 0],
        ['Fade Out (s)', 'fadeOutTick', 0],
        ['Pitch', 'pitch', 1]
    ] as const;
    for (const [text, field] of numbers) {
        const input = new NumericInput({ hideSlider: true, precision: 6 });
        inputs.set(field, input);
        group(text, input);
        input.on('change', (n: number) => {
            if (writing || !key || !clip) return;
            const next = { ...clip, [field]: field.endsWith('Tick') ? Math.round(n * TPS) : n };
            if (field === 'pan' && target.sound?.positional) delete next.pan;
            edit(key, clip, next);
        });
        input.input.addEventListener(
            'keydown',
            (e) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    input.input.value = String(input.value);
                    input.input.blur();
                }
            },
            true
        );
    }
    group('Loop', loop);
    section.append(warning);
    toggle.on('change', (enabled: boolean) => {
        if (writing || !key) return;
        if (!enabled && clip) edit(key, clip);
        if (enabled && !clip) {
            const first = choices(observer, target).find((item) => !item.reason);
            show();
            if (first) add(key, first.name);
        }
    });
    slot.on('change', (name: string) => {
        if (!writing && key && clip && name) edit(key, clip, { ...clip, slot: name });
    });
    loop.on('change', (name: string) => {
        if (writing || !clip || !key) return;
        const next = { ...clip };
        if (name === 'inherit') delete next.loop;
        else next.loop = name === 'on';
        edit(key, clip, next);
    });
    function show(message = '') {
        if (!key) return;
        writing = true;
        try {
            const list = choices(observer, target);
            const active = clip;
            const spatial = !!target.sound?.positional;
            const problem = list
                .filter((c) => c.reason)
                .map((c) => (c.name || '(empty)') + ' — ' + c.reason)
                .join(', ');
            toggle.value = !!active;
            toggle.enabled = !!active || list.some((item) => !item.reason);
            for (const [text, row] of groups) {
                row.hidden = text !== 'Sound' && (!active || (text === 'Pan' && spatial && active.pan === undefined));
            }
            if (active) {
                const options = list.filter((c) => !c.reason).map((c) => ({ v: c.name, t: c.name }));
                if (!options.some((o) => o.v === active.slot)) {
                    options.push({ v: active.slot, t: active.slot + ' (missing)' });
                    message ||= 'Check the Slot in the Sound component.';
                }
                slot.options = options;
                slot.value = active.slot;
                loop.value = active.loop === undefined ? 'inherit' : active.loop ? 'on' : 'off';
                for (const [, field, base] of numbers) {
                    const n = active[field] ?? base;
                    inputs.get(field)!.value = field.endsWith('Tick') ? seconds(n) : n;
                }
                if (spatial && active.pan !== undefined) message ||= '3D audio does not use Pan. Edit Pan to clear it.';
                try {
                    describe(target, active, key.tick);
                } catch (error) {
                    message ||= String(error);
                }
            }
            warning.text = message || problem || (!list.length ? 'Add a Slot in the Sound component.' : '');
            warning.hidden = !warning.text;
        } finally {
            writing = false;
        }
    }
    return {
        sync(entity: Entity, source: Observer, next: Key) {
            section.hidden = false;
            const selected = next.sound;
            if (next === key && selected === clip && entity === target) return;
            key = next;
            clip = selected;
            target = entity;
            observer = source;
            show();
        },
        refresh: show,
        hide() {
            key = undefined;
            clip = undefined;
            section.hidden = true;
        }
    };
}
