import { TPS } from './time.ts';

export type Handle = { weight: number; slope: number };
export const waveforms = ['sine', 'square', 'triangle', 'sawtooth', 'noise', 'bounce'] as const;
export type Waveform = (typeof waveforms)[number];
export type Envelope = { attack: number; decay: number; sustain: number; sustainLevel: number; release: number };
type PeriodicWaveform = Exclude<Waveform, 'noise' | 'bounce'>;
export type Oscillator = {
    mode: 'oscillator';
    scale: number;
    freq: number;
    handles?: never;
    in?: never;
    out?: never;
} & (
    | { waveform: PeriodicWaveform; offset?: number; envelope?: Envelope; seed?: never; decay?: never }
    | { waveform: 'noise'; seed: number; envelope?: Envelope; offset?: never; decay?: never }
    | { waveform: 'bounce'; decay: number; offset?: never; seed?: never; envelope?: never }
);
export type Curve =
    | Oscillator
    | {
          mode?: 'linear' | 'constant' | 'bezier';
          handles?: 'aligned' | 'free';
          in?: Handle;
          out?: Handle;
      };
export type Point = { tick: number; value: number; curve?: Curve };
type Controls = { x1: number; y1: number; x2: number; y2: number };
export type Sample = Point & { incoming?: Controls };

export function validDecay(value: number | undefined): value is number {
    return typeof value === 'number' && value >= 0 && value <= 1;
}

export function validScale(scale: number) {
    return Number.isFinite(scale) && Number.isFinite(Math.fround(scale));
}

// At least two ticks per period.
export function validFrequency(freq: number) {
    return freq > 0 && freq <= TPS / 2 && Number.isFinite(freq);
}

export function validOscillator(scale: number, freq: number, offset: number) {
    return (
        validScale(scale) &&
        validFrequency(freq) &&
        Number.isFinite(offset) &&
        Math.abs(offset) <= Number.MAX_SAFE_INTEGER / TPS
    );
}

export function validEnvelope(e: Envelope) {
    return (
        !!e &&
        typeof e === 'object' &&
        !Array.isArray(e) &&
        Object.keys(e).length === 5 &&
        [e.attack, e.decay, e.sustain, e.release].every(
            (v) => Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER / TPS
        ) &&
        Number.isFinite(e.sustainLevel) &&
        e.sustainLevel >= 0 &&
        e.sustainLevel <= 1
    );
}

// Use local elapsed time, independent of waveform phase and frequency.
export function envelopeGain(e: Envelope, elapsed: number) {
    const decayEnd = e.attack + e.decay;
    const sustainEnd = decayEnd + e.sustain;
    const period = sustainEnd + e.release;
    if (!period) return 0;
    const remainder = elapsed % period;
    // Keep decimal cycle boundaries stable when seeking to an exact tick.
    const t = period - remainder <= 4 * Number.EPSILON * elapsed ? 0 : remainder;
    if (t < e.attack) return t / e.attack;
    if (t < decayEnd) return 1 - (1 - e.sustainLevel) * ((t - e.attack) / e.decay);
    if (t < sustainEnd) return e.sustainLevel;
    return e.sustainLevel * ((period - t) / e.release);
}

export function copyCurve(curve: Curve): Curve {
    if (curve?.mode === 'oscillator') {
        const { waveform, scale, freq, offset = 0, seed, decay, envelope } = curve;
        const parameter = waveform === 'noise' ? 'seed' : waveform === 'bounce' ? 'decay' : 'offset';
        if (
            Array.isArray(curve) ||
            Object.keys(curve).some((k) => !['mode', 'waveform', 'scale', 'freq', parameter, 'envelope'].includes(k)) ||
            ('envelope' in curve && (waveform === 'bounce' || !envelope || !validEnvelope(envelope))) ||
            !waveforms.includes(waveform) ||
            !validOscillator(scale, freq, offset) ||
            (waveform === 'noise' && !Number.isSafeInteger(seed)) ||
            (waveform === 'bounce' && !validDecay(decay))
        )
            throw Error('Invalid oscillator');
        if (waveform === 'bounce') return { mode: 'oscillator', waveform, scale, freq, decay };
        const result: Oscillator =
            waveform === 'noise'
                ? { mode: 'oscillator', waveform, scale, freq, seed }
                : { mode: 'oscillator', waveform, scale, freq, offset };
        if (envelope) result.envelope = { ...envelope };
        return result;
    }
    if (
        !curve ||
        typeof curve !== 'object' ||
        Array.isArray(curve) ||
        !Object.keys(curve).length ||
        Object.keys(curve).some((k) => !['mode', 'handles', 'in', 'out'].includes(k)) ||
        ('mode' in curve && !['linear', 'constant', 'bezier'].includes(curve.mode!)) ||
        ('handles' in curve && !['aligned', 'free'].includes(curve.handles!))
    )
        throw Error('Invalid curve');
    const copy: Curve = {};
    if (curve.mode) copy.mode = curve.mode;
    if (curve.handles) copy.handles = curve.handles;
    for (const side of ['in', 'out'] as const) {
        if (!(side in curve)) continue;
        const h = curve[side];
        if (
            !h ||
            Object.keys(h).length !== 2 ||
            !Number.isFinite(h.weight) ||
            h.weight <= 0 ||
            h.weight > 0.5 ||
            !Number.isFinite(h.slope) ||
            !Number.isFinite(Math.fround(h.slope))
        )
            throw Error('Invalid curve handle');
        copy[side] = { ...h };
    }
    return copy;
}

function cubic(a: number, b: number, c: number, d: number, u: number) {
    const v = 1 - u;
    return v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d;
}

// Resolve only missing handles. Stored tangents survive changes to the adjacent interval.
export function resolveHandle(curve: Curve | undefined, side: 'in' | 'out', slope: number): Handle {
    if (side === 'out' && curve?.mode === 'constant') return { weight: 1 / 3, slope: 0 };
    if (side === 'out' && (curve?.mode === 'linear' || curve?.mode === 'oscillator')) return { weight: 1 / 3, slope };
    const opposite = side === 'in' ? curve?.out : curve?.in;
    return curve?.[side] ?? { weight: 1 / 3, slope: curve?.handles === 'free' ? slope : (opposite?.slope ?? slope) };
}

// Cache geometry with the incoming point, never on the serialized key.
export function controls(left: Point, right: Point): Controls {
    const seconds = (right.tick - left.tick) / TPS;
    const slope = (right.value - left.value) / seconds;
    const out = resolveHandle(left.curve, 'out', slope);
    const input = resolveHandle(right.curve, 'in', slope);
    return {
        x1: out.weight,
        y1: left.value + out.slope * out.weight * seconds,
        x2: 1 - input.weight,
        y2: right.value - input.slope * input.weight * seconds
    };
}

// Noise holds one deterministic sample per cycle so seeks and playback agree.
function wave(curve: Oscillator, cycles: number) {
    const index = Math.floor(cycles);
    const phase = cycles - index;
    switch (curve.waveform) {
        case 'sine':
            return Math.sin(2 * Math.PI * phase);
        case 'square':
            return phase < 0.5 ? 1 : -1;
        case 'triangle':
            return 1 - 4 * Math.abs(((phase + 0.25) % 1) - 0.5);
        case 'sawtooth':
            return 2 * phase - 1;
        case 'bounce':
            // One parabolic flight per cycle. Decay is the fraction lost on landing.
            return 4 * phase * (1 - phase) * (1 - curve.decay) ** index;
        case 'noise': {
            // Mix both halves of the integer seed. Seed zero retains the original sequence.
            const { seed } = curve;
            const salt = Math.imul(seed, 0x9e3779b1) ^ Math.imul(Math.floor(seed / 0x100000000), 0x85ebca6b);
            let n = (index + 1) ^ salt;
            n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
            n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
            return (n ^ (n >>> 16)) / 0x80000000;
        }
    }
}

export function interpolate(left: Point, right: Sample, tick: number) {
    if (tick >= right.tick) return right.value;
    if (tick <= left.tick || right.curve?.mode === 'constant') return left.value;
    const t = (tick - left.tick) / (right.tick - left.tick);
    if (right.curve?.mode !== 'bezier') {
        const base = (1 - t) * left.value + t * right.value;
        if (right.curve?.mode !== 'oscillator') return base;
        const { scale, freq, offset = 0 } = right.curve;
        const shift = offset * TPS;
        const raw = ((tick - left.tick - shift) * freq) / TPS;
        // Snap roundoff at discontinuities, without moving a neighboring tick.
        const boundary = Math.round(raw * 2) / 2;
        const tolerance = Math.min(
            freq / (4 * TPS),
            4 * Number.EPSILON * Math.max(1, Math.abs(raw), Math.abs((shift * freq) / TPS))
        );
        const cycles = Math.abs(raw - boundary) <= tolerance ? boundary : raw;
        const gain = right.curve.envelope ? envelopeGain(right.curve.envelope, (tick - left.tick) / TPS) : 1;
        const value = base + scale * gain * wave(right.curve, cycles);
        if (!Number.isFinite(cycles) || !Number.isFinite(value)) throw Error('Invalid curve result');
        return value;
    }
    const { x1, y1, x2, y2 } = right.incoming ?? controls(left, right);
    // Solve time independently of value: asymmetric handles change x(u).
    let lo = 0,
        hi = 1;
    for (let i = 0; i < 40; i++) {
        const u = (lo + hi) / 2;
        if (cubic(0, x1, x2, 1, u) < t) lo = u;
        else hi = u;
    }
    const value = cubic(left.value, y1, y2, right.value, (lo + hi) / 2);
    if (!Number.isFinite(value)) throw Error('Invalid curve result');
    return value;
}
