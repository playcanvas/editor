import type { Entity } from 'playcanvas';

import { compile, Clock, evaluate } from '../../timeline-runtime/core/timeline.ts';
import type { PlaybackSettings } from '../../timeline-runtime/core/timeline.ts';
import { bindChannels, playback } from '../../timeline-runtime/playcanvas/binding.ts';
import type { Target } from '../../timeline-runtime/playcanvas/binding.ts';

import { graphReference } from './graph-reference.ts';
import { checkSound } from './sound.ts';
interface Events {
    on(name: string, callback: (path: string) => void): { unbind(): void };
}

interface PreviewTarget {
    get(path: string): unknown;
    observer: Events;
    viewportEntity: Target;
}

interface Host extends Events {
    call(name: 'viewport:render'): void;
}

// Writes owned channels only on the viewport representation, never on the authoring observer.
export function previewAll(
    host: Host,
    bindings: { target: PreviewTarget; input: unknown }[],
    endTick?: number,
    startTick = 0,
    onStop?: () => void,
    settings?: PlaybackSettings,
    report?: (message?: string) => void
) {
    const tracks = bindings.map(({ target, input }) => ({
        entity: target.viewportEntity,
        target,
        doc: compile(input),
        graphId: graphReference(target)
    }));
    const rows = tracks.flatMap(({ target, doc }) => {
        const entity = target.viewportEntity;
        if (!entity) throw Error('No viewport binding');
        const angles = target.get('rotation');
        const rotation = Array.isArray(angles) ? { x: angles[0], y: angles[1], z: angles[2] } : undefined;
        return bindChannels(entity, doc, rotation).map((binding) => ({ target, ...binding }));
    });
    // Disabling a parent also pauses or restarts independent child slots in the engine.
    for (const row of rows) {
        if (
            row.property !== 'enabled' ||
            !row.doc.keys.some(
                (k) =>
                    evaluate(row.doc, k.tick, row.baseline, 'enabled') !== row.baseline ||
                    evaluate(row.doc, 0, row.baseline, 'enabled') !== row.baseline
            )
        )
            continue;
        const root = row.entity as Entity;
        for (const node of root.find?.((n) => !!(n as Entity).sound) ?? []) {
            const entity = node as Entity;
            if (Object.values(entity.sound!.slots).some((slot) => slot.autoPlay || slot.instances.length))
                throw Error('Move independently playing or Auto Play sound to a separate entity: ' + entity.path);
        }
    }
    const clock = new Clock(undefined, endTick, startTick, settings);
    let player: ReturnType<typeof playback>;
    let closed = false;
    let frame = 0;

    function write(): void {
        player.sample();
        host.call('viewport:render');
    }

    function stop(): void {
        if (closed) return;
        closed = true;
        cancelAnimationFrame(frame);
        clock.stop();
        for (const subscription of subscriptions) subscription.unbind();
        window.removeEventListener('pagehide', leave);
        if (player?.pending) report?.();
        player?.stop();
        onStop?.();
        host.call('viewport:render');
    }

    const leave = () => stop();
    const subscriptions = [
        host.on('scene:unload', leave),
        ...tracks
            .filter(({ doc }) => doc.keys.some((key) => key.anim))
            .flatMap(({ target }) => [
                target.observer.on('destroy', leave),
                target.observer.on('*:set', (path) => {
                    if (path === 'components.anim' || path.startsWith('components.anim.')) stop();
                })
            ]),
        ...tracks
            .filter(({ doc }) => doc.keys.some((key) => key.sound))
            .flatMap(({ target }) => [
                target.observer.on('destroy', leave),
                ...['*:set', '*:unset'].map((event) =>
                    target.observer.on(event, (path) => {
                        if (path === 'components.sound' || path.startsWith('components.sound.')) stop();
                    })
                )
            ]),
        ...rows.flatMap((row) => [
            row.target.observer.on('destroy', leave),
            row.target.observer.on('*:set', (path) => {
                if (path === row.kind || path.startsWith(row.kind + '.')) {
                    const value = row.target.get(row.kind);
                    // A scene edit may also change unkeyed axes of a sparse rotation.
                    if (row.kind === 'rotation' && row.get && Array.isArray(value)) {
                        Object.assign(row.get(), { x: value[0], y: value[1], z: value[2] });
                    }
                    for (const sibling of rows) {
                        if (sibling.target !== row.target || sibling.kind !== row.kind) continue;
                        sibling.baseline = Array.isArray(value) ? value[sibling.index] : Number(value);
                    }
                    stop();
                }
            })
        ])
    ];
    window.addEventListener('pagehide', leave);
    function fail(error: unknown) {
        stop();
        report?.(String(error) + '. Check playback assets and retry Play.');
    }
    try {
        player = playback(
            tracks,
            rows,
            clock,
            leave,
            (bones) => {
                const editor = host as unknown as { call(name: 'entities:get', id: string): Events | undefined };
                for (const bone of bones) {
                    if (!('getGuid' in bone) || typeof bone.getGuid !== 'function') continue;
                    const observer = editor.call('entities:get', bone.getGuid());
                    if (observer)
                        subscriptions.push(
                            observer.on('*:set', (path) => {
                                if (/^(position|rotation|scale)(\.|$)/.test(path)) stop();
                            })
                        );
                }
                if (player) {
                    host.call('viewport:render');
                    report?.();
                    if (clock.playing) frame = requestAnimationFrame(update);
                }
            },
            fail,
            () => (host as unknown as { call(name: 'camera:current'): Entity }).call('camera:current')
        );
        if (player.pending) report?.('Loading Anim…');
    } catch (error) {
        stop();
        throw error;
    }

    function render(action?: () => void): void {
        if (closed) throw Error('Preview closed');
        try {
            action?.();
            write();
        } catch (error) {
            fail(error);
            if (!report) throw error;
        }
    }

    function update(): void {
        if (closed) return;
        const previous = clock.tick;
        const cycle = clock.cycle;
        clock.update();
        if (clock.tick !== previous || clock.cycle !== cycle) render();
        if (clock.playing) frame = requestAnimationFrame(update);
    }

    return {
        rotationFor(target: PreviewTarget, angles: number[]) {
            const result = [...angles];
            for (const row of rows) {
                if (!closed && row.target === target && row.kind === 'rotation') {
                    result[row.index] = evaluate(row.doc, clock.tick, row.baseline, row.property);
                }
            }
            return result;
        },
        get tick() {
            return clock.tick;
        },
        get closed() {
            return closed;
        },
        get playing() {
            return player.playing;
        },
        play(withSound = false) {
            cancelAnimationFrame(frame);
            render(() => {
                if (withSound) {
                    for (const { target, doc, entity } of tracks) checkSound(target, entity as Entity, doc);
                }
                player.play(withSound);
            });
            if (clock.playing) frame = requestAnimationFrame(update);
        },
        pause() {
            cancelAnimationFrame(frame);
            render(() => player.pause());
        },
        seek(tick: number) {
            cancelAnimationFrame(frame);
            render(() => player.seek(tick));
        },
        stop: leave
    };
}
