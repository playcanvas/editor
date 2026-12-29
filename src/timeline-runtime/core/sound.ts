import { TPS } from './time.ts';

export type SoundClip = {
    slot: string;
    durationTick: number;
    clipInTick?: number;
    loop?: boolean;
    pitch?: number;
    volume?: number;
    pan?: number;
    fadeInTick?: number;
    fadeOutTick?: number;
};

export function soundClip(clip: SoundClip, tick: number): SoundClip {
    if (Array.isArray(clip)) throw Error('Invalid Sound clip');
    if (
        !clip ||
        Object.keys(clip).some(
            (k) =>
                ![
                    'slot',
                    'durationTick',
                    'clipInTick',
                    'loop',
                    'pitch',
                    'volume',
                    'pan',
                    'fadeInTick',
                    'fadeOutTick'
                ].includes(k)
        )
    )
        throw Error('Invalid Sound clip');
    const {
        slot,
        durationTick,
        clipInTick = 0,
        pan = 0,
        fadeInTick = 0,
        fadeOutTick = 0,
        pitch = 1,
        volume = 1,
        loop = false
    } = clip;
    if (
        typeof slot !== 'string' ||
        !slot.trim() ||
        !Number.isSafeInteger(durationTick) ||
        durationTick <= 0 ||
        !Number.isSafeInteger(tick + durationTick) ||
        !Number.isSafeInteger(clipInTick) ||
        clipInTick < 0 ||
        typeof loop !== 'boolean' ||
        !Number.isFinite(pitch) ||
        pitch <= 0 ||
        !Number.isFinite(volume) ||
        volume < 0 ||
        volume > 1 ||
        !Number.isFinite(pan) ||
        Math.abs(pan) > 1 ||
        !Number.isSafeInteger(fadeInTick) ||
        fadeInTick < 0 ||
        !Number.isSafeInteger(fadeOutTick) ||
        fadeOutTick < 0 ||
        fadeInTick + fadeOutTick > durationTick
    )
        throw Error('Invalid Sound clip at ' + tick);
    return { ...clip };
}

type SoundRange = {
    startTime: number;
    duration: number;
    loop: boolean;
    pitch: number;
};

// Input keys are compiled in ascending time order. Each track owns its slots.
export function validateOverlap(keys: { tick: number; sound?: SoundClip }[], allows: (slot: string) => boolean) {
    const ends = new Map<string, number>();
    for (const { tick, sound } of keys) {
        if (sound) {
            const clip = sound;
            if (tick < (ends.get(clip.slot) ?? 0) && !allows(clip.slot))
                throw Error('Overlapping Sound clips: ' + clip.slot);
            ends.set(clip.slot, tick + clip.durationTick);
        }
    }
}

export function resolveSound(
    clip: SoundClip,
    tick: number,
    slot: SoundRange,
    duration: number,
    componentPitch: number
) {
    const a = slot.startTime;
    const b = slot.duration === 0 ? duration : Math.min(duration, a + slot.duration);
    const rate = componentPitch * slot.pitch * (clip.pitch ?? 1);
    // Keep fractional sample lengths but remove floating point noise at integral ticks.
    const raw = (b - a) * TPS;
    const length = Math.abs(raw - Math.round(raw)) <= Number.EPSILON * duration * TPS * 4 ? Math.round(raw) : raw;
    if (
        ![duration, a, slot.duration, componentPitch, slot.pitch, rate, length].every(Number.isFinite) ||
        a < 0 ||
        componentPitch <= 0 ||
        slot.pitch <= 0 ||
        rate <= 0 ||
        (clip.clipInTick ?? 0) >= length
    )
        throw Error('Invalid Sound range or pitch: ' + clip.slot);
    return { clip, tick, a, b, length, rate, loop: clip.loop ?? slot.loop };
}

export function clipGain(clip: SoundClip, elapsed: number) {
    const { volume = 1, fadeInTick = 0, fadeOutTick = 0, durationTick } = clip;
    if (elapsed < 0 || elapsed >= durationTick) return 0;
    if (elapsed < fadeInTick) return (volume * elapsed) / fadeInTick;
    if (durationTick - elapsed < fadeOutTick) return (volume * (durationTick - elapsed)) / fadeOutTick;
    return volume;
}

// Evaluate a single voice at an absolute timeline tick. A seek never resets the clip origin.
export function soundAt(sound: ReturnType<typeof resolveSound>, now: number, start: number, end: number) {
    const { clip, tick, a, length, rate, loop } = sound;
    const elapsed = now - tick;
    const remaining = Math.min(end - now, clip.durationTick - elapsed);
    if (now < start || elapsed < 0 || remaining <= 0) return;
    const position = (clip.clipInTick ?? 0) + elapsed * rate;
    if (!Number.isFinite(position)) throw Error('Invalid Sound position: ' + clip.slot);
    if (!loop && position >= length) return;
    return {
        slot: clip.slot,
        offset: a + (position % length) / TPS,
        remainingSeconds: (loop ? remaining : Math.min(remaining, (length - position) / rate)) / TPS,
        gain: clipGain(clip, elapsed),
        pan: clip.pan ?? 0
    };
}
