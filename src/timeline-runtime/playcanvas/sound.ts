import type { Asset, Entity, GraphNode, Sound, SoundComponent } from 'playcanvas';

import { resolveSound, soundAt, validateOverlap } from '../core/sound.ts';
import { TPS, evaluate } from '../core/timeline.ts';
import type { Clock, PositionTimeline } from '../core/timeline.ts';

import { load } from './load.ts';
import type { Track } from './motion.ts';

const owners = new WeakMap<Entity, Set<string>>();
export type Camera = () => Entity | undefined;
type Flag = { entity: Track['entity']; property: string; baseline: number; doc: PositionTimeline };

function spatial(entity: Entity, component: SoundComponent, camera?: Camera) {
    const manager = component.system.app.soundManager;
    const point = entity.getPosition().clone();
    if (!camera) {
        if (!component.system.app.systems.audiolistener?.current) throw Error('Missing AudioListener: ' + entity.path);
        return point;
    }
    const view = camera();
    if (!view) throw Error('Missing viewport camera');
    // Express the camera-local point in the shared listener's frame, without moving that listener.
    point.sub(view.getPosition());
    view.getRotation().clone().invert().transformVector(point, point);
    manager.listener.getOrientation().transformVector(point, point);
    return point.add(manager.listener.getPosition());
}

// Split only at authored visibility changes. Uncontrolled parents are checked live.
function visibility(entity: Entity, flags: Flag[]) {
    const controlled: Flag[] = [];
    const parents: GraphNode[] = [];
    for (let node: GraphNode | null = entity; node; node = node.parent) {
        const flag = flags.find((f) => f.entity === node && f.property === 'enabled');
        if (flag) controlled.push(flag);
        else parents.push(node);
    }
    const edges = [
        ...new Set(controlled.flatMap((f) => f.doc.keys.filter((k) => k.anim || k.transform).map((k) => k.tick)))
    ].sort((a, b) => a - b);
    const visible = (tick: number) => controlled.every((f) => evaluate(f.doc, tick, f.baseline, 'enabled'));
    return {
        live: () => parents.every((p) => (p as unknown as { _enabled?: boolean })._enabled ?? p.enabled),
        edges: edges.filter((t) => t > 0 && visible(t) !== visible(t - 1)),
        visible
    };
}

export async function prepareSound(
    rows: Track[],
    flags: Flag[],
    signal: AbortSignal,
    interrupt: () => void,
    fail: (error: unknown) => void,
    camera?: Camera
) {
    const assets = new Map<Asset, Entity>();
    const release: (() => void)[] = [];
    signal.addEventListener('abort', () => release.forEach((fn) => fn()), { once: true });
    const clips = rows.flatMap(({ entity: target, doc }) => {
        if (!doc.keys.some((k) => k.sound)) return [];
        const entity = target as Entity;
        const mask = visibility(entity, flags);
        const local = new Set<string>();
        validateOverlap(doc.keys, (name) => !!entity.sound?.slot(name)?.overlap);
        return doc.keys.flatMap(({ tick, sound: clip }) => {
            if (!clip) return [];
            const component = entity.sound;
            const slot = component?.slot(clip.slot);
            const app = component?.system.app;
            const asset = slot?.asset && app?.assets.get(slot.asset);
            const label = entity.path + ' / ' + clip.slot + ' at ' + tick / TPS + 's';
            if (!component || !app || !slot || !asset || asset.type !== 'audio')
                throw Error('Missing Sound slot or audio: ' + label);
            if (slot.autoPlay) throw Error('Turn off Auto Play: ' + label);
            const positional = component.positional;
            if (positional) {
                if (clip.pan !== undefined) throw Error('Remove pan for 3D Sound: ' + label);
                spatial(entity, component, camera);
            }
            if (!local.has(clip.slot)) {
                const names = owners.get(entity) ?? new Set<string>();
                if (names.has(clip.slot)) throw Error('Sound slot already controlled: ' + label);
                if (slot.isPlaying) console.warn('Independent Sound slot already playing: ' + label);
                names.add(clip.slot);
                owners.set(entity, names);
                local.add(clip.slot);
                release.push(() => names.delete(clip.slot));
            }
            assets.set(asset, entity);
            return {
                entity,
                component,
                slot,
                clip,
                tick,
                asset,
                manager: app.soundManager,
                mask,
                label,
                positional
            };
        });
    });
    const manager = clips[0]!.manager;
    const context = manager.context!;
    if (!context || manager.suspended) throw Error('Sound unavailable or suspended');
    const guard = () => {
        if (!signal.aborted) interrupt();
    };
    document.addEventListener(
        'visibilitychange',
        () => {
            if (document.hidden) guard();
        },
        { signal }
    );
    window.addEventListener('pagehide', guard, { signal });
    for (const asset of assets.keys()) {
        for (const event of ['remove', 'unload']) {
            const handle = asset.on(event, () => fail(Error('Sound asset changed: ' + asset.name)));
            release.push(() => handle.off());
        }
    }
    const unlock = context.state === 'running' ? Promise.resolve() : context.resume();
    const loads = [...assets]
        .filter(([asset]) => !asset.resource)
        .map(([asset, entity]) => load(asset, entity, signal, entity.sound!.system.app.assets));
    await Promise.all([unlock, ...loads]);
    signal.throwIfAborted();
    for (const asset of assets.keys()) {
        const handle = asset.on('change', () => fail(Error('Sound asset changed: ' + asset.name)));
        release.push(() => handle.off());
    }
    if (manager.suspended || context.state !== 'running') {
        guard();
        signal.throwIfAborted();
        throw Error('Sound requires user activation');
    }
    context.addEventListener(
        'statechange',
        () => {
            if (context.state !== 'running') guard();
        },
        { signal }
    );
    const suspend = manager.on('suspend', guard);
    release.push(() => suspend.off());
    const resolved = clips.map((item) => {
        const buffer = (item.asset.resource as Sound)?.buffer;
        if (!buffer) throw Error('Missing Sound buffer: ' + item.label);
        const sound = resolveSound(item.clip, item.tick, item.slot, buffer.duration, item.component.pitch);
        return { ...item, buffer, sound };
    });
    const output = context.createGain();
    output.gain.value = manager.volume;
    output.connect(context.destination);
    const volume = manager.on('volumechange', () => {
        output.gain.value = manager.volume;
    });
    const meter = context.createAnalyser();
    meter.fftSize = 2048;
    output.connect(meter);
    const levels = new Float32Array(meter.fftSize);
    let warned = false;
    type Voice = { stop: () => void; update: () => void; start: number; index: number };
    const voices = new Map<string, Voice>();
    let timer: ReturnType<typeof setInterval> | undefined;
    release.push(() => {
        clearInterval(timer);
        volume.off();
        const close = () => {
            for (const voice of voices.values()) voice.stop();
            output.disconnect();
            meter.disconnect();
        };
        if (signal.reason === 'pause' && context.state === 'running' && voices.size) {
            output.gain.setValueAtTime(output.gain.value, context.currentTime);
            output.gain.linearRampToValueAtTime(0, context.currentTime + 0.004);
            setTimeout(close, 10);
        } else close();
    });

    function schedule(index: number, id: string, first: number, end: number, start: number) {
        const { entity, component, slot, clip, tick, buffer, sound, positional } = resolved[index]!;
        const sample = soundAt(sound, first, first, end);
        if (!sample) return;
        if (voices.size >= 512) throw Error('Too many simultaneous Timeline sounds');
        const source = context.createBufferSource();
        const gain = context.createGain();
        const panner = positional ? context.createPanner() : undefined;
        const pan = sample.pan ? context.createStereoPanner() : undefined;
        const update = () => {
            if (!panner) return;
            const point = spatial(entity, component, camera);
            panner.positionX.value = point.x;
            panner.positionY.value = point.y;
            panner.positionZ.value = point.z;
        };
        const disconnect = () => {
            source.onended = null;
            source.disconnect();
            gain.disconnect();
            pan?.disconnect();
            panner?.disconnect();
            voices.delete(id);
        };
        let started = false;
        voices.set(id, {
            start,
            index,
            update,
            stop: () => {
                if (started) source.stop();
                disconnect();
            }
        });
        source.buffer = buffer;
        source.loop = sound.loop;
        source.loopStart = sound.a;
        source.loopEnd = sound.b;
        source.playbackRate.value = sound.rate;
        const level = component.volume * slot.volume;
        gain.gain.setValueAtTime(level * sample.gain, start);
        const peak = level * (clip.volume ?? 1);
        const time = (delta: number) => start + (tick + delta - first) / TPS;
        if (clip.fadeInTick && tick + clip.fadeInTick > first)
            gain.gain.linearRampToValueAtTime(peak, time(clip.fadeInTick));
        if (clip.fadeOutTick) {
            const fade = clip.durationTick - clip.fadeOutTick;
            if (tick + fade > first) gain.gain.setValueAtTime(peak, time(fade));
            gain.gain.linearRampToValueAtTime(0, time(clip.durationTick));
        }
        source.connect(gain);
        if (panner) {
            panner.distanceModel = component.distanceModel as DistanceModelType;
            panner.refDistance = component.refDistance;
            panner.maxDistance = component.maxDistance;
            panner.rolloffFactor = component.rollOffFactor;
            update();
            gain.connect(panner).connect(output);
        } else if (pan) {
            pan.pan.value = sample.pan;
            gain.connect(pan).connect(output);
        } else gain.connect(output);
        source.onended = disconnect;
        source.start(start, sample.offset);
        started = true;
        source.stop(start + sample.remainingSeconds);
    }

    return (clock: Clock) => {
        if (timer !== undefined) {
            for (const voice of voices.values()) voice.update();
            return;
        }
        const origin = clock.continuousTick;
        const wall = performance.now();
        const initial = context.currentTime;
        let anchor = initial;
        const length = clock.endTick - clock.startTick;
        let driftCount = 0;
        function pump(now = context.currentTime) {
            if (signal.aborted || !clock.playing) return;
            const drift = now - initial - (performance.now() - wall) / 1000;
            driftCount = Math.abs(drift - (anchor - initial)) > 0.016 ? driftCount + 1 : 0;
            if (driftCount >= 4) {
                anchor = initial + drift;
                driftCount = 0;
                for (const voice of voices.values()) if (voice.start > now) voice.stop();
            }
            const current = origin + Math.round((now - anchor) * TPS);
            const horizon = current + TPS / 10;
            if (!warned) {
                meter.getFloatTimeDomainData(levels);
                if (levels.some((x) => Math.abs(x) > 1)) {
                    warned = true;
                    console.warn('Timeline mix exceeds full scale. Reduce clip volume.');
                }
            }
            const cycle = Math.max(0, Math.floor((current - clock.startTick) / length));
            for (const [index, item] of resolved.entries()) {
                const { asset, buffer, entity, component, slot, clip, tick, mask, label, positional } = item;
                if (
                    (asset.resource as Sound)?.buffer !== buffer ||
                    entity.sound !== component ||
                    component.slot(clip.slot) !== slot ||
                    slot.asset !== asset.id ||
                    component.positional !== positional ||
                    slot.autoPlay
                )
                    throw Error('Sound changed. Check slot and retry: ' + label);
                if (!component.enabled || !mask.live()) {
                    for (const voice of voices.values()) if (voice.index === index) voice.stop();
                    continue;
                }
                for (let lap = cycle; lap <= cycle + 128 && (clock.settings.loop || lap === 0); lap++) {
                    const shift = length * lap;
                    if (clock.startTick + shift >= horizon) break;
                    const stop = Math.min(clock.endTick, tick + clip.durationTick);
                    let segment = Math.max(clock.startTick, tick);
                    for (const boundary of [...mask.edges, stop]) {
                        if (boundary <= segment) continue;
                        const end = Math.min(stop, boundary);
                        const first = Math.max(current - shift, segment);
                        if (first + shift >= horizon) break;
                        const id = index + '/' + lap + '/' + segment;
                        if (first < end && !voices.has(id) && mask.visible(first)) {
                            schedule(index, id, first, end, Math.max(now, anchor + (first + shift - origin) / TPS));
                        }
                        if (end === stop) break;
                        segment = end;
                    }
                }
            }
        }
        // Use the same audio quantum for the anchor and the first sample.
        // A second clock read can skip the beginning of a clip on Play or Seek.
        pump(initial);
        timer = setInterval(() => {
            try {
                pump();
            } catch (error) {
                fail(error);
            }
        }, 25);
    };
}
