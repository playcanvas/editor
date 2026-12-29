import type { Asset, Entity } from 'playcanvas';

import { soundSource } from './sound-edit.ts';

// The registry shares an AudioBuffer across slots. Reimport creates a new buffer.
const cache = new WeakMap<AudioBuffer, Float32Array[]>();
const amplitude = new WeakMap<AudioBuffer, number>();
export function peaks(buffer: AudioBuffer, samples: number) {
    let levels = cache.get(buffer);
    if (!levels) {
        const first = new Float32Array(Math.ceil(buffer.length / 64) * 2);
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
            const data = buffer.getChannelData(channel);
            for (let i = 0; i < data.length; i++) {
                const j = (i >> 6) * 2;
                first[j] = Math.min(first[j], data[i]);
                first[j + 1] = Math.max(first[j + 1], data[i]);
            }
        }
        let peak = 0;
        for (const sample of first) peak = Math.max(peak, Math.abs(sample));
        amplitude.set(buffer, peak || 1);
        levels = [first];
        cache.set(buffer, levels);
    }
    let step = 64;
    let index = 0;
    while (step * 2 <= samples && levels[index].length > 2) {
        const prev = levels[index++];
        if (!levels[index]) {
            const next = new Float32Array(Math.ceil(prev.length / 4) * 2);
            for (let i = 0; i < prev.length; i += 4) {
                next[i / 2] = Math.min(prev[i], prev[i + 2] ?? 0);
                next[i / 2 + 1] = Math.max(prev[i + 1], prev[i + 3] ?? 0);
            }
            levels.push(next);
        }
        step *= 2;
    }
    return { data: levels[index], step, peak: amplitude.get(buffer)! };
}

export function waveLoader(refresh: () => void) {
    const watched = new Map<Asset, () => void>();
    function watch(entity: Entity | undefined, name: string) {
        const src = soundSource(entity, name);
        if (!src || watched.has(src.asset)) return;
        const { asset, registry } = src;
        const events = ['load', 'error', 'unload', 'change', 'remove'].map((event) =>
            asset.on(event, () => queueMicrotask(refresh))
        );
        watched.set(asset, () => events.forEach((e) => e.off()));
        if (!src.buffer && !asset.loading) registry.load(asset);
    }
    function clear() {
        for (const release of watched.values()) release();
        watched.clear();
    }
    return { watch, clear };
}
