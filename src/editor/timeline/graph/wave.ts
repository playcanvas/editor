import { envelopeGain, interpolate } from '../../../timeline-runtime/core/interpolation.ts';
import type { Point } from '../../../timeline-runtime/core/interpolation.ts';
import { TPS } from '../../../timeline-runtime/core/time.ts';

// Spend at most eight samples per visible CSS pixel, independent of the zoom level.
export function plotWave(
    from: Point,
    to: Point,
    start: number,
    width: number,
    ticksPerPixel: number,
    lineTo: (x: number, value: number) => void
) {
    const curve = to.curve;
    if (curve?.mode !== 'oscillator' || width <= 0) return;
    const cycles = (ticksPerPixel * curve.freq) / TPS;
    const envelope = curve.envelope;
    const period = envelope ? envelope.attack + envelope.decay + envelope.sustain + envelope.release : 0;
    const seconds = ticksPerPixel / TPS;
    const density = Math.max(cycles, period ? seconds / period : 0);
    const sample = (x: number) => interpolate(from, to, start + x * ticksPerPixel);
    if (density < 1) {
        const steps = Math.ceil(width * Math.max(2, density * 8));
        for (let i = 0; i <= steps; i++) {
            const x = (width * i) / steps;
            lineTo(x, sample(x));
        }
        return;
    }

    for (let x = 0; x < width; x++) {
        const span = Math.min(1, width - x);
        const mid = x + span / 2;
        const elapsed = Math.max(0, (start - from.tick) / TPS + x * seconds);
        // Include an attack peak and a loop boundary even when uniform samples alias.
        const phase = period ? elapsed % period : 0;
        const boundary = phase ? period - phase : 0;
        const attack = envelope?.attack ?? 0;
        const peak = attack >= phase ? attack - phase : boundary + attack;
        const duration = span * seconds;
        if (curve.waveform !== 'noise' && span * cycles >= 1) {
            // A full periodic cycle spans both amplitude limits around the local baseline.
            const t = (start + mid * ticksPerPixel - from.tick) / (to.tick - from.tick);
            const base = (1 - t) * from.value + t * to.value;
            if (curve.waveform === 'bounce') {
                // Only the partial first flight or the following peak can be tallest.
                const first = elapsed * curve.freq;
                const index = Math.floor(first);
                const flight = Math.max(0.5, first - index);
                const keep = 1 - curve.decay;
                const height = keep ** index * Math.max(4 * flight * (1 - flight), keep);
                lineTo(mid, base);
                lineTo(mid, base + curve.scale * height);
                continue;
            }
            let gain = 1;
            if (envelope) {
                gain = Math.max(envelopeGain(envelope, elapsed), envelopeGain(envelope, elapsed + duration));
                if (peak <= duration && period) {
                    gain = Math.max(gain, attack || envelope.decay ? 1 : envelope.sustainLevel);
                }
            }
            const amplitude = Math.abs(curve.scale) * gain;
            lineTo(mid, base - amplitude);
            lineTo(mid, base + amplitude);
        } else {
            // Estimate Noise or a slowly varying carrier under a fast envelope.
            let low = Infinity,
                high = -Infinity;
            for (let i = 0; i < 8; i++) {
                let offset = (span * (i + 0.5)) / 8;
                if (period && i === 0 && boundary < duration) offset = boundary / seconds;
                if (period && i === 1 && peak <= duration) {
                    // Sample just before an instantaneous decay.
                    offset = (peak - (envelope?.decay ? 0 : Math.min(attack, peak) * 1e-6)) / seconds;
                }
                const value = sample(x + offset);
                low = Math.min(low, value);
                high = Math.max(high, value);
            }
            lineTo(mid, low);
            lineTo(mid, high);
        }
    }
}
