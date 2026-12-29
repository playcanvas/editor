export * from '../core/document.ts';
import type { Entity, GraphNode } from 'playcanvas';

import { evaluate, properties } from '../core/timeline.ts';
import type { Clock, Key, Property, PositionTimeline } from '../core/timeline.ts';

import { bindMotions, prepareMotions } from './motion.ts';
import type { Track } from './motion.ts';
import { prepareSound } from './sound.ts';
import type { Camera } from './sound.ts';
type Vec = { x: number; y: number; z: number };
export type Target = {
    enabled: boolean;
    getLocalPosition(): Vec;
    setLocalPosition(x: number, y: number, z: number): void;
    getLocalEulerAngles(): Vec;
    setLocalEulerAngles(x: number, y: number, z: number): void;
    getLocalScale(): Vec;
    setLocalScale(x: number, y: number, z: number): void;
};
// GraphNode.enabled includes the parent state. Preserve the local checkbox even under a disabled parent.
function localEnabled(entity: Target) {
    return (entity as Target & { _enabled?: boolean })._enabled ?? entity.enabled;
}

export function capture(
    entity: Target,
    tick: number,
    rotation: Vec
): Key & { transform: { enabled: boolean; position: Vec; rotation: Vec; scale: Vec } } {
    const copy = ({ x, y, z }: Vec) => ({ x, y, z });
    return {
        tick,
        transform: {
            enabled: localEnabled(entity),
            position: copy(entity.getLocalPosition()),
            rotation: copy(rotation),
            scale: copy(entity.getLocalScale())
        }
    };
}
export function bindChannels(entity: Target, doc: PositionTimeline, authoredRotation?: Vec) {
    // A partial rotation must not inherit flipped axes from the preceding frame.
    const rotation = authoredRotation ?? { ...entity.getLocalEulerAngles() };
    return properties(doc).map((property) => ({ ...access(entity, property, rotation), doc, property }));
}
function access(entity: Target, property: Property, rotation: Vec) {
    if (property === 'enabled') {
        const read = () => Number(localEnabled(entity));
        return { kind: property, baseline: read(), index: -1, read, entity, get: undefined };
    }
    const [kind, axis] = property.split('.') as [string, keyof Vec];
    const get = () =>
        kind === 'position' ? entity.getLocalPosition() : kind === 'rotation' ? rotation : entity.getLocalScale();
    const read = () => get()[axis];
    const binding = { kind, index: ['x', 'y', 'z'].indexOf(axis), baseline: read(), read, entity, get };
    return binding;
}
type Binding = ReturnType<typeof bindChannels>[number];
export function apply(
    bindings: Binding[],
    tick: number,
    mode: 'sample' | 'restore' | 'stop' = 'sample',
    pose?: () => void
) {
    const vectors = new Map<Target, Map<string, Vec>>();
    for (const { entity, doc, baseline, kind, get, property } of bindings) {
        const value = mode === 'sample' ? evaluate(doc, tick, baseline, property) : baseline;
        if (!get) {
            entity.enabled = Boolean(value);
            continue;
        }
        if (!vectors.has(entity)) vectors.set(entity, new Map());
        const target = vectors.get(entity)!;
        if (!target.has(kind)) {
            const { x, y, z } = get();
            target.set(kind, { x, y, z });
        }
        target.get(kind)![property.at(-1) as keyof Vec] = value;
    }
    pose?.();
    for (const [entity, props] of vectors)
        for (const [kind, { x, y, z }] of props) {
            if (kind === 'position') entity.setLocalPosition(x, y, z);
            else if (kind === 'rotation') entity.setLocalEulerAngles(x, y, z);
            else entity.setLocalScale(x, y, z);
        }
}

export function playback(
    tracks: Track[],
    bindings: Binding[],
    clock: Clock,
    leave: () => void,
    ready: (bones: GraphNode[]) => void,
    fail: (error: unknown) => void,
    camera?: Camera,
    interrupted?: () => void
) {
    const controller = new AbortController();
    const listeners = tracks.flatMap(({ entity }) => {
        const target = entity as Entity;
        return target.on ? [target.on('destroy', leave)] : [];
    });
    let motions: ReturnType<typeof bindMotions> | undefined;
    let requested = false;
    let applied = false;
    const hasSound = tracks.some(({ doc }) => doc.keys.some((key) => key.sound));
    let audio: AbortController | undefined;
    let schedule: Awaited<ReturnType<typeof prepareSound>> | undefined;
    function silence(reason?: string) {
        audio?.abort(reason);
        audio = undefined;
        schedule = undefined;
    }
    function start() {
        if (requested && motions && (!audio || schedule)) clock.play();
    }
    function stop() {
        requested = false;
        silence();
        controller.abort();
        for (const handle of listeners) handle.off();
        motions?.release();
        motions = undefined;
        if (applied) apply(bindings, clock.tick, 'restore');
        applied = false;
    }
    function sample() {
        if (!motions || (requested && audio && !schedule && !clock.playing)) return;
        applied = true;
        apply(bindings, clock.tick, 'sample', () => motions?.seek(clock.tick));
        if (schedule && clock.playing) schedule(clock);
        if (!clock.playing && clock.tick === clock.endTick && requested) {
            requested = false;
            silence();
        }
    }
    function prepare(attempt = 0) {
        if (controller.signal.aborted) return;
        if (attempt > 2) throw Error('Anim assets changed while loading');
        const pending = prepareMotions(tracks, controller.signal);
        if (pending) {
            pending
                .then(() => prepare(attempt + 1))
                .catch((error) => {
                    if (!controller.signal.aborted) fail(error);
                });
            return;
        }
        motions = bindMotions(tracks, clock.endTick, leave);
        start();
        if (attempt) sample();
        ready(motions.bones);
    }
    try {
        prepare();
    } catch (error) {
        stop();
        throw error;
    }
    return {
        stop,
        sample,
        get pending() {
            return !motions && !controller.signal.aborted;
        },
        get playing() {
            return !motions || (audio && !schedule) ? requested : clock.playing;
        },
        play(withSound = true) {
            if (audio || (clock.playing && (!withSound || !hasSound))) return;
            requested = true;
            if (!hasSound || !withSound) return start();
            const attempt = (audio = new AbortController());
            const timer = setTimeout(() => fail(Error('Sound unlock or load timed out')), 20000);
            attempt.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
            prepareSound(
                tracks,
                bindings,
                attempt.signal,
                () => {
                    silence();
                    if (interrupted) {
                        interrupted();
                        start();
                        return;
                    }
                    requested = false;
                    clock.pause();
                    ready([]);
                },
                fail,
                camera
            )
                .then((run) => {
                    clearTimeout(timer);
                    if (attempt.signal.aborted) return;
                    // A late unlock can finish loading several frames after the gesture.
                    if (clock.playing) {
                        clock.update();
                        if (!clock.playing) return sample();
                    }
                    schedule = run;
                    start();
                    if (motions) {
                        sample();
                        ready([]);
                    }
                })
                .catch((error) => {
                    if (!attempt.signal.aborted) fail(error);
                });
        },
        pause() {
            requested = false;
            silence('pause');
            clock.pause();
        },
        seek(tick: number) {
            requested = false;
            silence();
            clock.seek(tick);
        }
    };
}
