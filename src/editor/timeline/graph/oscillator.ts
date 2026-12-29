import { BooleanInput, Button, Container, LabelGroup, NumericInput, Panel, SelectInput } from '@playcanvas/pcui';

import {
    validDecay,
    validEnvelope,
    validFrequency,
    validOscillator,
    validScale,
    waveforms
} from '../../../timeline-runtime/core/interpolation';
import type { Oscillator, Waveform } from '../../../timeline-runtime/core/interpolation';
import { button } from '../../pickers/project-management/components/button';

import { oscillatorDefaults } from './edit';

function waveformGroup(shape: Waveform) {
    return shape === 'noise' || shape === 'bounce' ? shape : 'periodic';
}

export function oscillatorDialog(
    event: MouseEvent,
    initial: Oscillator,
    preview: (curve: Oscillator) => void,
    finish: (commit: boolean) => void
) {
    const dialog = document.createElement('dialog');
    dialog.className = 'tl-oscillator';
    dialog.setAttribute('aria-label', 'Oscillator');
    const panel = new Panel({ headerText: 'OSCILLATOR', panelType: 'normal' });
    const dismiss = button({ kind: 'icon', size: 'sm', icon: 'E132', label: 'Close oscillator', class: 'close' });
    panel.header.append(dismiss);
    dismiss.on('click', () => close());
    const waveform = new SelectInput({ options: waveforms.map((v) => ({ v, t: v[0].toUpperCase() + v.slice(1) })) });
    waveform.value = initial.waveform;
    const scale = new NumericInput({ hideSlider: true, precision: 6, value: initial.scale });
    const freq = new NumericInput({ hideSlider: true, precision: 6, value: initial.freq });
    const settings = {
        periodic: oscillatorDefaults(),
        noise: oscillatorDefaults('noise'),
        bounce: oscillatorDefaults('bounce')
    };
    const fields = {
        periodic: new NumericInput({
            hideSlider: true,
            precision: 6,
            value: initial.offset ?? settings.periodic.offset
        }),
        noise: new NumericInput({ hideSlider: true, precision: 0, value: initial.seed ?? settings.noise.seed }),
        bounce: new NumericInput({ hideSlider: true, precision: 6, value: initial.decay ?? settings.bounce.decay })
    };
    for (const [text, field] of [
        ['Waveform', waveform],
        ['Scale', scale],
        ['Freq (Hz)', freq]
    ] as const) {
        const el = field instanceof NumericInput ? field.input : field.dom;
        el.setAttribute('aria-label', text);
        panel.append(new LabelGroup({ text, field }));
    }
    const groups = ['periodic', 'noise', 'bounce'] as const;
    const labels = { periodic: 'Offset (s)', noise: 'Seed', bounce: 'Decay' };
    let active = waveformGroup(initial.waveform);
    const rows = groups.map((name) => {
        const field = fields[name];
        field.input.setAttribute('aria-label', labels[name]);
        const row = new LabelGroup({ text: labels[name], field });
        row.hidden = name !== active;
        panel.append(row);
        return row;
    });
    const toggle = new BooleanInput({ value: !!initial.envelope });
    toggle.dom.setAttribute('aria-label', 'Envelope');
    toggle.dom.setAttribute('role', 'checkbox');
    const envelopeRow = new LabelGroup({ text: 'Envelope', field: toggle });
    panel.append(envelopeRow);
    const defaults = initial.envelope ?? { attack: 0.25, decay: 0.25, sustain: 0.25, sustainLevel: 0.5, release: 0.25 };
    function stage(text: string, value: number) {
        const field = new NumericInput({ hideSlider: true, precision: 6, value });
        field.input.setAttribute('aria-label', text);
        const row = new LabelGroup({ text, field });
        panel.append(row);
        return { row, field };
    }
    const attack = stage('Attack (s)', defaults.attack);
    const decay = stage('Decay (s)', defaults.decay);
    const sustain = stage('Sustain (s)', defaults.sustain);
    const sustainLevel = stage('Sustain level', defaults.sustainLevel);
    const release = stage('Release (s)', defaults.release);
    const stages = [attack, decay, sustain, sustainLevel, release];
    function showEnvelope() {
        envelopeRow.hidden = active === 'bounce';
        for (const { row } of stages) row.hidden = envelopeRow.hidden || !toggle.value;
        if (dialog.open) position();
    }
    showEnvelope();
    const buttons = new Container({ class: 'tl-oscillator-actions' });
    const cancel = new Button({ text: 'Cancel' });
    const apply = new Button({ text: 'Apply' });
    buttons.append(cancel);
    buttons.append(apply);
    panel.append(buttons);
    dialog.append(panel.dom);
    document.body.append(dialog);
    dialog.showModal();
    window.addEventListener('resize', position);
    position();
    function position() {
        dialog.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - dialog.offsetWidth)) + 'px';
        dialog.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - dialog.offsetHeight)) + 'px';
    }
    function update() {
        const envelope =
            active !== 'bounce' && toggle.value
                ? {
                      attack: Number(attack.field.input.value),
                      decay: Number(decay.field.input.value),
                      sustain: Number(sustain.field.input.value),
                      sustainLevel: Number(sustainLevel.field.input.value),
                      release: Number(release.field.input.value)
                  }
                : undefined;
        const amplitude = Number(scale.input.value);
        const hz = Number(freq.input.value);
        const shape = waveform.value as Waveform;
        const raw = fields[active].input.value.trim();
        const parameter = Number(raw);
        apply.enabled =
            (!envelope || (stages.every(({ field }) => field.input.value.trim()) && validEnvelope(envelope))) &&
            !!raw &&
            (active !== 'noise' || Number.isSafeInteger(parameter)) &&
            (active !== 'bounce' || validDecay(parameter)) &&
            !!scale.input.value.trim() &&
            validOscillator(amplitude, hz, active === 'periodic' ? parameter : 0);
        if (!apply.enabled) return;
        const common = { mode: 'oscillator' as const, scale: amplitude, freq: hz };
        if (shape === 'bounce') {
            preview({ ...common, waveform: shape, decay: parameter });
            return;
        }
        const modulation = envelope ? { envelope } : {};
        if (shape === 'noise') preview({ ...common, waveform: shape, seed: parameter, ...modulation });
        else preview({ ...common, waveform: shape, offset: parameter, ...modulation });
    }
    // Periodic waves share settings. Noise and Bounce each retain their own.
    waveform.on('change', (value: Waveform) => {
        const group = waveformGroup(value);
        if (active !== group) {
            // An invalid envelope or waveform-specific field must not discard valid inputs.
            const amplitude = Number(scale.input.value);
            const hz = Number(freq.input.value);
            if (scale.input.value.trim() && validScale(amplitude)) settings[active].scale = amplitude;
            if (validFrequency(hz)) settings[active].freq = hz;
            active = group;
            rows.forEach((row, i) => {
                row.hidden = groups[i] !== active;
            });
            showEnvelope();
            const next = settings[active];
            scale.value = next.scale;
            freq.value = next.freq;
        }
        update();
    });
    toggle.on('change', () => {
        showEnvelope();
        update();
    });
    for (const field of [scale, freq, ...Object.values(fields), ...stages.map((s) => s.field)]) {
        field.input.addEventListener('input', update);
        field.on('change', update);
    }
    function close(commit = false) {
        if (!dialog.open) return;
        window.removeEventListener('resize', position);
        dialog.close();
        panel.destroy();
        dialog.remove();
        finish(commit);
    }
    cancel.on('click', () => close());
    apply.on('click', () => {
        update();
        if (apply.enabled) close(true);
    });
    dialog.oncancel = (e) => {
        e.preventDefault();
        close();
    };
    dialog.addEventListener(
        'keydown',
        (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
            }
        },
        true
    );
    dialog.onkeydown = (e) => e.stopPropagation();
    dialog.onwheel = (e) => e.stopPropagation();
    return () => close();
}
