import { copyCurve, resolveHandle } from '../../../timeline-runtime/core/interpolation.ts';
import type { Curve, Handle, Oscillator, Waveform } from '../../../timeline-runtime/core/interpolation.ts';
import { compile, TPS } from '../../../timeline-runtime/core/timeline.ts';
import type { Key } from '../../../timeline-runtime/core/timeline.ts';

export type Channel = { group: 'position' | 'rotation' | 'scale'; axis: 'x' | 'y' | 'z' };
export type Edit = { keys: Key[]; tick: number };
export type Interval = { keys: Key[]; a?: Key; b: Key; channel: Channel };

export function sample(key: Key | undefined, { group, axis }: Channel) {
    const value = key?.transform?.[group]?.[axis];
    if (!key || value === undefined) return;
    return { tick: key.tick, value, curve: key.transform?.curves?.[group]?.[axis] };
}

function patch(key: Key, { group, axis }: Channel, fields: Curve, replace = false) {
    const transform = key.transform!;
    const curves = transform.curves;
    const vector = curves?.[group];
    const prior = vector?.[axis];
    const curve = replace || prior?.mode === 'oscillator' ? fields : { ...prior, ...fields };
    return { ...key, transform: { ...transform, curves: { ...curves, [group]: { ...vector, [axis]: curve } } } };
}

export function oscillatorDefaults(): Oscillator & { waveform: 'sine' };
export function oscillatorDefaults<T extends Waveform>(waveform: T): Oscillator & { waveform: T };
export function oscillatorDefaults(waveform: Waveform = 'sine'): Oscillator {
    if (waveform === 'bounce') return { mode: 'oscillator', waveform, scale: 1, freq: 1, decay: 0.5 };
    if (waveform === 'noise') return { mode: 'oscillator', waveform, scale: 0.1, freq: 100, seed: 0 };
    return { mode: 'oscillator', waveform, scale: 1, freq: 1, offset: 0 };
}

export function setOscillator({ keys, b, channel }: Interval, curve: Oscillator): Edit {
    const next = keys.map((k) => (k === b ? patch(k, channel, curve, true) : k));
    return { keys: compile({ keys: next }).keys, tick: b.tick };
}

export function changeMode({ keys, b, channel }: Interval, mode: NonNullable<Curve['mode']>): Edit | undefined {
    const last = sample(b, channel);
    if (!last || (last.curve?.mode ?? 'linear') === mode) return;
    if (mode === 'oscillator') return setOscillator({ keys, b, channel }, oscillatorDefaults());
    const next = keys.map((k) => {
        if (k !== b) return k;
        if (mode !== 'bezier') return patch(k, channel, { mode }, true);
        return patch(k, channel, {
            mode,
            handles: last.curve?.handles ?? 'aligned',
            in: resolveHandle(last.curve, 'in', 0),
            out: resolveHandle(last.curve, 'out', 0)
        });
    });
    return { keys: compile({ keys: next }).keys, tick: b.tick };
}

// The visible tangent determines the opposite slope, never its length.
export function tangent(
    { keys, a, b, channel }: Interval,
    side: 'in' | 'out',
    change: Handle | NonNullable<Curve['handles']>,
    outer = false
): Edit | undefined {
    const first = sample(a, channel),
        last = sample(b, channel);
    if (last?.curve?.mode !== 'bezier' || (!first && side === 'out')) return;
    const key = side === 'in' ? b : a;
    const curve = side === 'in' ? last.curve : first!.curve;
    const other = side === 'in' ? 'out' : 'in';
    const edited = outer ? other : side;
    const opposite = outer ? side : other;
    const handles = typeof change === 'string' ? change : (curve?.handles ?? 'aligned');
    if (typeof change === 'string' && (curve?.handles ?? 'aligned') === change) return;
    const slope = first ? ((last.value - first.value) * TPS) / (last.tick - first.tick) : 0;
    const handle = typeof change === 'string' ? resolveHandle(curve, side, slope) : change;
    const fields: Curve = { handles, [edited]: handle };
    if (handles === 'aligned' && (outer || curve?.[opposite])) {
        fields[opposite] = { weight: curve?.[opposite]?.weight ?? 1 / 3, slope: handle.slope };
    }
    // Freeze a previously implicit opposite tangent when unlinking an active neighbor.
    if (change === 'free' && !curve?.[other]) {
        const adjacent =
            side === 'in'
                ? keys.find((k) => k.tick > b.tick && sample(k, channel))
                : keys.findLast((k) => k.tick < first!.tick && sample(k, channel));
        if (adjacent && (side === 'in' ? sample(adjacent, channel)?.curve : curve)?.mode === 'bezier')
            fields[other] = resolveHandle(curve, other, handle.slope);
    }
    // Only one curve changes during a handle drag. Validate the full track on commit.
    copyCurve(fields);
    return { keys: keys.map((k) => (k === key ? patch(k, channel, fields) : k)), tick: b.tick };
}

export function movePoints(
    { keys, b, channel }: Interval,
    ticks: Set<number>,
    delta: number,
    dy: number,
    shift: (ticks: Set<number>, delta: number) => { keys: Key[]; delta: number } | undefined
): Edit | undefined {
    const { group, axis } = channel;
    const moved = delta ? shift(ticks, delta) : { keys, delta: 0 };
    if (!moved || (!moved.delta && !dy)) return;
    // Sound-only and Anim-only keys may be crossed. Transform order must stay intact.
    let previous = -1;
    for (const k of keys) {
        if (!k.transform) continue;
        const next = k.tick + (ticks.has(k.tick) ? moved.delta : 0);
        if (next <= previous) return;
        previous = next;
    }
    const changed = !dy
        ? moved.keys
        : moved.keys.map((k) => {
              if (!ticks.has(k.tick - moved.delta)) return k;
              const transform = k.transform;
              const vector = transform?.[group];
              if (vector?.[axis] === undefined) return k;
              if (!Number.isFinite(vector[axis] + dy)) throw Error('Invalid transform');
              return { ...k, transform: { ...transform, [group]: { ...vector, [axis]: vector[axis]! + dy } } };
          });
    return { keys: changed, tick: b.tick + (ticks.has(b.tick) ? moved.delta : 0) };
}
