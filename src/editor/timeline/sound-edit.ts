import type { Entity, Sound } from 'playcanvas';

import type { SoundClip } from '../../timeline-runtime/core/sound.ts';
import { resolveSound, validateOverlap } from '../../timeline-runtime/core/sound.ts';
import type { Key, PositionTimeline } from '../../timeline-runtime/core/timeline.ts';
import { compile, TPS } from '../../timeline-runtime/core/timeline.ts';

export type SoundRef = { tick: number; slot: string };
export type Change = { from?: SoundRef; to?: { tick: number; clip: SoundClip } };

export function emptyKey(key: Key) {
    return !key.anim && !key.sound && !key.transform;
}

// Remove all sources first so a group can move into its own previous positions.
export function patchSounds(doc: PositionTimeline, changes: Change[], end: number, overlap: (slot: string) => boolean) {
    const keys = new Map<number, Key>();
    for (const k of doc.keys) {
        const key = { ...k };
        if (k.sound && changes.some(({ from }) => from?.tick === k.tick && from.slot === k.sound?.slot))
            delete key.sound;
        if (!emptyKey(key)) keys.set(k.tick, key);
    }
    for (const { to } of changes) {
        if (!to) continue;
        const { tick, clip } = to;
        if (tick >= end) throw Error('Sound must start before End');
        const key: Key = keys.get(tick) ?? { tick };
        if (key.sound) throw Error('Sound already starts here: ' + key.sound.slot);
        key.sound = clip;
        keys.set(tick, key);
    }
    const next = compile({ keys: [...keys.values()].sort((a, b) => a.tick - b.tick) });
    if (changes.some((c) => c.to)) validateOverlap(next.keys, overlap);
    return next;
}

export function soundSource(entity: Entity | undefined, name: string) {
    const component = entity?.sound;
    const slot = component?.slot(name);
    if (!component || !slot || !slot.asset) return;
    const registry = component.system.app.assets;
    const asset = registry.get(slot.asset);
    if (!asset || asset.type !== 'audio') return;
    return { component, slot, asset, registry, buffer: (asset.resource as Sound | undefined)?.buffer };
}
export function describe(entity: Entity | undefined, clip: SoundClip, tick = 0) {
    const src = soundSource(entity, clip.slot);
    if (!src?.buffer) return;
    const sound = resolveSound(clip, tick, src.slot, src.buffer.duration, src.component.pitch);
    return {
        ...sound,
        buffer: src.buffer,
        natural: Math.ceil((sound.length - (clip.clipInTick ?? 0)) / sound.rate)
    };
}

export function shifted(clip: SoundClip, tick: number, mode: 'move' | 'left' | 'right', delta: number, rate: number) {
    const next = { ...clip };
    if (mode === 'left') {
        next.clipInTick = (clip.clipInTick ?? 0) + Math.round(delta * rate);
        next.durationTick -= delta;
    } else if (mode === 'right') next.durationTick += delta;
    return { tick: mode === 'right' ? tick : tick + delta, clip: next };
}

export function validateEdit(entity: Entity | undefined, clip: SoundClip, old?: SoundClip) {
    const info = describe(entity, clip);
    if (!info) throw Error('Audio unavailable. Check the Sound component.');
    if (
        !info.loop &&
        clip.durationTick > info.natural &&
        (!old ||
            old.durationTick !== clip.durationTick ||
            old.clipInTick !== clip.clipInTick ||
            old.pitch !== clip.pitch ||
            old.slot !== clip.slot ||
            old.loop !== clip.loop)
    )
        throw Error('Clip exceeds source. Shorten Duration or enable Loop.');
    return info;
}

export function choices(observer: { get(path: string): unknown } | undefined, entity: Entity | undefined) {
    const slots = Object.values((observer?.get('components.sound.slots') ?? {}) as Record<string, { name: string }>);
    return slots.map(({ name }) => {
        const src = soundSource(entity, name);
        const reason = !name?.trim()
            ? 'Empty name'
            : slots.filter((s) => s.name === name).length > 1
              ? 'Duplicate name'
              : !src
                ? 'Assign an audio asset'
                : src.slot.autoPlay
                  ? 'Turn off Auto Play'
                  : '';
        return { name, reason };
    });
}

export const seconds = (ticks: number) => Number((ticks / TPS).toFixed(6));
