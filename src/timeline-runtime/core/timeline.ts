import { controls, copyCurve, interpolate } from './interpolation.ts';
import type { Curve, Sample } from './interpolation.ts';
import { soundClip } from './sound.ts';
import type { SoundClip } from './sound.ts';
import { TPS } from './time.ts';

export { TPS };

const groups = ['position', 'rotation', 'scale'] as const;
const axes = ['x', 'y', 'z'] as const;
type Group = (typeof groups)[number];
type Vector = Partial<Record<(typeof axes)[number], number>>;
export type Transform = Partial<Record<Group, Vector>> & {
    enabled?: boolean;
    curves?: Partial<Record<Group, Partial<Record<keyof Vector, Curve>>>>;
};
export const frameTick = (frame: number, fps: number) => Math.round((frame * TPS) / fps);
export const frameAt = (tick: number, fps: number) => Math.round((tick * fps) / TPS);
export type Property = `${Group}.${(typeof axes)[number]}` | 'enabled';
export type Motion = { layer: string; state: string; speed: number; clipInTick: number; loop: boolean };
export type Key = { tick: number; transform?: Transform; anim?: Motion; sound?: SoundClip };

// Only Anim keys interrupt a motion. Build once, then sample independently of seek order.
export function motionKeys(doc: PositionTimeline, getDefault: () => Motion) {
    const clips = doc.keys.flatMap(({ tick, anim }) => (anim ? [{ tick, anim }] : []));
    if (clips.length && clips[0].tick > 0) clips.unshift({ tick: 0, anim: getDefault() });
    return clips;
}

// Index of the first entry strictly after tick in an ascending sequence.
export function upperBound(keys: readonly { tick: number }[], tick: number) {
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (keys[mid].tick <= tick) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

export function motionAt<T extends { tick: number }>(clips: T[], tick: number, end: number) {
    if (!isTick(tick) || !isTick(end) || !end) throw Error('Invalid motion time');
    const time = Math.min(tick, end - 1);
    const clip = clips[upperBound(clips, time) - 1];
    return clip && { clip, elapsed: time - clip.tick };
}

export function sourceTime(motion: Motion, elapsed: number, duration: number) {
    const ticks = Math.round(duration * TPS);
    const source = motion.clipInTick + Math.round(elapsed * motion.speed);
    if (
        !isTick(elapsed) ||
        !isTick(motion.clipInTick) ||
        !Number.isSafeInteger(ticks) ||
        motion.clipInTick >= ticks ||
        !isTick(source) ||
        motion.speed <= 0
    )
        throw Error('Invalid motion range');
    return motion.loop ? (source % ticks) / TPS : source >= ticks ? duration : source / TPS;
}
export interface PositionTimeline {
    keys: Key[];
}

function isTick(value: unknown): value is number {
    return Number.isSafeInteger(value) && Number(value) >= 0;
}

export function range(doc: PositionTimeline) {
    const startTick = doc.keys[0]?.tick ?? 0;
    return { startTick, lengthTick: (doc.keys.at(-1)?.tick ?? 0) - startTick };
}

export function moveKeys(doc: PositionTimeline, start: number): PositionTimeline {
    const delta = start - range(doc).startTick;
    return compile({ ...doc, keys: doc.keys.map((key) => ({ ...key, tick: key.tick + delta })) });
}
export function compile(input: unknown): PositionTimeline {
    const doc = input as PositionTimeline;
    if (
        !doc ||
        'ticksPerSecond' in doc ||
        'id' in doc ||
        'timeline' in doc ||
        'property' in doc ||
        'startTick' in doc ||
        'lengthTick' in doc ||
        !Array.isArray(doc.keys) ||
        doc.keys.length > 10000
    ) {
        throw new Error('Unsupported timeline channel');
    }
    let previous = -1;
    const keys = doc.keys.map((key): Key => {
        if (
            !key ||
            !isTick(key.tick) ||
            key.tick <= previous ||
            Object.keys(key).some((name) => !['tick', 'transform', 'anim', 'sound'].includes(name))
        ) {
            throw Error('Invalid or unordered key');
        }
        previous = key.tick;
        const { tick, transform, anim } = key;
        if (
            'anim' in key &&
            (!anim ||
                typeof anim !== 'object' ||
                Array.isArray(anim) ||
                Object.keys(anim).length !== 5 ||
                typeof anim.layer !== 'string' ||
                !anim.layer.trim() ||
                typeof anim.state !== 'string' ||
                !anim.state.trim() ||
                !isTick(anim.clipInTick) ||
                !Number.isFinite(anim.speed) ||
                anim.speed <= 0 ||
                typeof anim.loop !== 'boolean')
        )
            throw Error('Invalid Anim key');
        const result: Key = { tick };
        if ('transform' in key) {
            if (
                !transform ||
                typeof transform !== 'object' ||
                Array.isArray(transform) ||
                !Object.keys(transform).length
            )
                throw Error('Invalid transform');
            const copy: Transform = {};
            if ('enabled' in transform) {
                if (typeof transform.enabled !== 'boolean') throw Error('Invalid enabled flag');
                copy.enabled = transform.enabled;
            }
            for (const name of Object.keys(transform) as (keyof Transform)[]) {
                if (name === 'enabled' || name === 'curves') continue;
                const vector = transform[name];
                if (
                    !groups.includes(name) ||
                    !vector ||
                    typeof vector !== 'object' ||
                    Array.isArray(vector) ||
                    !Object.keys(vector).length
                )
                    throw Error('Invalid transform vector');
                for (const axis of Object.keys(vector) as (keyof Vector)[]) {
                    if (!axes.includes(axis) || !Number.isFinite(vector[axis])) throw Error('Invalid transform axis');
                }
                copy[name] = { ...vector };
            }

            if ('curves' in transform) {
                const curves = transform.curves;
                if (!curves || typeof curves !== 'object' || Array.isArray(curves) || !Object.keys(curves).length)
                    throw Error('Invalid curves');
                copy.curves = {};
                for (const group of Object.keys(curves) as Group[]) {
                    const entries = curves[group];
                    if (
                        !groups.includes(group) ||
                        !entries ||
                        typeof entries !== 'object' ||
                        Array.isArray(entries) ||
                        !Object.keys(entries).length
                    )
                        throw Error('Invalid curve group');
                    const dest: Partial<Record<keyof Vector, Curve>> = {};
                    for (const axis of Object.keys(entries) as (keyof Vector)[]) {
                        if (!axes.includes(axis) || copy[group]?.[axis] === undefined)
                            throw Error('Missing curve axis');
                        dest[axis] = copyCurve(entries[axis]!);
                    }
                    copy.curves[group] = dest;
                }
            }
            result.transform = copy;
        } else if (!anim && !key.sound) throw Error('Empty key');
        if ('sound' in key) result.sound = soundClip(key.sound!, tick);
        if (anim) result.anim = { ...anim };
        return result;
    });
    if (['clips', 'groups', 'post', 'mute', 'lock'].some((field) => field in doc))
        throw Error('Unsupported Timeline track data');
    return { keys };
}

const curves = new WeakMap<Key[], Map<Property, Sample[]>>();
const visibilityStart = new WeakMap<Key[], number>();
function curvesFor(keys: Key[]) {
    const cached = curves.get(keys);
    if (cached) return cached;
    const map = new Map<Property, Sample[]>();
    function add(property: Property, tick: number, value: number, curve?: Curve) {
        if (!map.has(property)) map.set(property, []);
        const samples = map.get(property)!;
        const point: Sample = { tick, value, curve };
        if (curve?.mode === 'bezier' && samples.length) point.incoming = controls(samples[samples.length - 1], point);
        samples.push(point);
    }
    for (const { tick, transform } of keys) {
        if (!transform) continue;
        const { enabled } = transform;
        for (const group of groups) {
            const vector = transform[group];
            if (!vector) continue;
            for (const axis of axes) {
                const value = vector[axis];
                if (value !== undefined) add(`${group}.${axis}`, tick, value, transform.curves?.[group]?.[axis]);
            }
        }
        if (enabled !== undefined) add('enabled', tick, Number(enabled));
    }
    // A delayed track controls visibility even when it only contains transforms.
    const first = keys.find((k) => k.anim || k.transform);
    if (first && first.tick > 0) {
        if (!map.has('enabled')) map.set('enabled', []);
        visibilityStart.set(keys, first.tick);
    }
    curves.set(keys, map);
    return map;
}
export function properties(doc: PositionTimeline) {
    return [...curvesFor(doc.keys).keys()];
}
export function evaluate(
    doc: PositionTimeline,
    tick: number,
    baseline: number,
    property: Property = 'position.x'
): number {
    const keys = curvesFor(doc.keys).get(property) ?? [];
    if (property === 'enabled' && tick < (visibilityStart.get(doc.keys) ?? 0)) return 0;
    const t = tick;
    if (!keys.length || t < keys[0].tick || (property !== 'enabled' && t > keys[keys.length - 1].tick)) return baseline;
    const lo = upperBound(keys, t);
    if (!lo) return keys[0].value;
    const left = keys[lo - 1];
    if (property === 'enabled' || lo === keys.length) return left.value;
    const right = keys[lo];
    return interpolate(left, right, t);
}

export type PlaybackSettings = { fps: number; loop: boolean };

export function playbackSettings({ fps = 30, loop = false }: Partial<PlaybackSettings> = {}): PlaybackSettings {
    if (!Number.isFinite(fps) || fps <= 0 || fps > TPS || typeof loop !== 'boolean')
        throw Error('Invalid Timeline playback settings');
    return { fps, loop };
}

export class Clock {
    readonly settings: PlaybackSettings;
    private readonly now: () => number;
    private anchor = 0;
    private origin = 0;
    tick = 0;
    // Position before display frame sampling, relative to the current traversal.
    continuousTick: number;
    cycle = 0;
    playing = false;
    readonly startTick: number;
    readonly endTick: number;

    constructor(now = () => performance.now(), endTick = 6 * TPS, startTick = 0, settings?: PlaybackSettings) {
        this.settings = playbackSettings(settings);
        this.endTick = endTick;
        if (!isTick(this.endTick) || !this.endTick) throw new RangeError('Invalid playback end');
        if (!isTick(startTick) || startTick >= this.endTick) throw new RangeError('Invalid playback start');
        this.continuousTick = this.tick = this.startTick = startTick;
        this.now = now;
    }

    play(): void {
        if (this.playing) return;
        if (this.tick >= this.endTick || this.tick < this.startTick) this.tick = this.startTick;
        this.cycle = 0;
        this.continuousTick = this.origin = this.tick;
        this.anchor = this.now();
        this.playing = true;
    }

    update(): void {
        if (!this.playing) return;
        const elapsed = Math.round(((this.now() - this.anchor) * TPS) / 1000);
        const { fps, loop } = this.settings;
        const duration = this.endTick - this.startTick;
        const offset = this.origin - this.startTick + elapsed;
        if (offset >= duration && !loop) {
            this.continuousTick = this.tick = this.endTick;
            this.playing = false;
            return;
        }
        // Wrap real elapsed ticks before sampling, so incomplete frames never lengthen a loop.
        const local = offset % duration;
        this.cycle = Math.floor(offset / duration);
        this.continuousTick = this.startTick + local;
        const frame = frameAt(local, fps);
        const nearest = frameTick(frame, fps);
        const sampled = this.startTick + (nearest > local ? frameTick(frame - 1, fps) : nearest);
        this.tick = offset < duration ? Math.max(this.origin, sampled) : sampled;
    }

    pause(): void {
        this.update();
        this.playing = false;
    }

    seek(tick: number): void {
        if (!isTick(tick)) throw new RangeError('Invalid timeline tick');
        this.playing = false;
        this.cycle = 0;
        this.continuousTick = this.tick = tick;
    }

    stop(): void {
        this.seek(this.startTick);
    }
}
