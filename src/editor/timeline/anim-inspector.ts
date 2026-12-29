import { BooleanInput, Label, LabelGroup, NumericInput, SelectInput } from '@playcanvas/pcui';
import type { Container } from '@playcanvas/pcui';
import type { Entity } from 'playcanvas';

import { TPS } from '../../timeline-runtime/core/timeline';
import type { Key, Motion } from '../../timeline-runtime/core/timeline';
import { graphLayer, resolveMotions } from '../../timeline-runtime/playcanvas/motion';

type State = { name: string; loop?: boolean };

export function graphOptions(entity: Entity | undefined, graphId: number | null) {
    const anim = entity?.anim;
    if (!entity || !anim?.baseLayer) return;
    const graph = graphLayer(entity, graphId);
    if (!graph) return;
    const entries = graph.transitions.filter((t: { from: string }) => t.from === 'START');
    const states: State[] = graph.states.filter((s: State) => !['START', 'END', 'ANY'].includes(s.name));
    const initial =
        entries.length === 1 && !entries[0].conditions?.length
            ? states.find((s) => s.name === entries[0].to)
            : undefined;
    return { layer: anim.baseLayer.name, states, initial };
}

// These fields have no Observer binding. Every change goes through Timeline history.
export function animInspector(section: Container, edit: (key: Key, value?: Motion) => void) {
    const toggle = new BooleanInput();
    const layer = new SelectInput();
    const state = new SelectInput();
    const asset = new Label();
    const offset = new NumericInput({ hideSlider: true, precision: 6 });
    const speed = new NumericInput({ hideSlider: true, precision: 6 });
    const loop = new SelectInput({
        options: [
            { v: 'on', t: 'On' },
            { v: 'off', t: 'Off' }
        ]
    });
    const warning = new Label({ class: 'tl-anim-warning' });
    const fields = {
        Anim: toggle,
        Layer: layer,
        State: state,
        Asset: asset,
        'Clip In (s)': offset,
        Speed: speed,
        Loop: loop
    };
    const groups = Object.entries(fields).map(([text, field]) => {
        const dom = field instanceof NumericInput ? field.input : field.dom;
        dom.setAttribute('aria-label', text);
        if (field instanceof BooleanInput) dom.setAttribute('role', 'checkbox');
        const group = new LabelGroup({ text, field });
        section.append(group);
        return group;
    });
    section.append(warning);
    let current: Key | undefined;
    let target: Entity;
    let graphId: number | null;
    let end = 0;
    let updating = false;
    const options = (names: string[]) => names.map((v) => ({ v, t: v }));
    function validate(value: Motion) {
        if (!Number.isFinite(value.speed) || value.speed <= 0) throw Error('Speed must be positive');
        const [result] = resolveMotions(
            target,
            { keys: [{ tick: 0, anim: value }] },
            Math.max(1, end - current!.tick),
            graphId
        );
        return target.anim!.system.app.assets.get(result.id)!.name;
    }
    function show(message = '') {
        if (!current) return;
        updating = true;
        try {
            const value = current.anim;
            toggle.value = !!value;
            toggle.dom.setAttribute('aria-checked', String(!!value));
            groups.forEach((group, i) => {
                group.hidden = i > 0 && !value;
            });
            if (value) {
                const graph = graphOptions(target, graphId);
                layer.options = options(graph ? [graph.layer] : []);
                layer.value = value.layer;
                state.options = options(graph?.states.map((s) => s.name) ?? []);
                state.value = value.state;
                offset.value = value.clipInTick / TPS;
                speed.value = value.speed;
                loop.value = value.loop ? 'on' : 'off';
                asset.text = '—';
                try {
                    asset.text = validate(value);
                } catch (error) {
                    message ||= String(error);
                }
                if (current.tick >= end) message ||= 'Key starts at or after Timeline End';
            }
            warning.hidden = !message;
            warning.text = message;
        } finally {
            updating = false;
        }
    }
    function change(patch: Partial<Motion> = {}) {
        if (updating || !current) return;
        const graph = graphOptions(target, graphId);
        const selected = patch.state ?? current.anim?.state ?? graph?.initial?.name;
        const choice = graph?.states.find((s) => s.name === selected);
        if (!choice || !graph) return show('Check the graph, START transition and animation assignments.');
        const value = {
            clipInTick: 0,
            speed: 1,
            ...current.anim,
            layer: graph.layer,
            state: choice.name,
            loop: patch.state || !current.anim ? (choice.loop ?? true) : current.anim.loop,
            ...patch
        };
        try {
            validate(value);
        } catch (error) {
            show(String(error));
            return;
        }
        edit(current, value);
    }
    toggle.on('change', (on: boolean) => {
        if (updating || !current) return;
        if (on) change();
        else edit(current);
    });
    layer.on('change', (layer: string) => change({ layer }));
    state.on('change', (state: string) => change({ state }));
    offset.on('change', (seconds: number) => change({ clipInTick: Math.round(seconds * TPS) }));
    speed.on('change', (speed: number) => change({ speed }));
    loop.on('change', (value: string) => change({ loop: value === 'on' }));
    return {
        sync(entity: Entity, id: number | null, key: Key, until: number) {
            section.hidden = false;
            if (current === key && target === entity && graphId === id && end === until) return;
            graphId = id;
            current = key;
            target = entity;
            end = until;
            show();
        },
        hide() {
            current = undefined;
            section.hidden = true;
        },
        refresh: () => show()
    };
}
