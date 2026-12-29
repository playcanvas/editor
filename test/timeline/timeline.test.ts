import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Asset, Entity } from 'playcanvas';

import { loadTimeline, previewAll, saveInstances, withDeadline } from '../../src/editor/timeline/adapter.ts';
import { nextTimelineName } from '../../src/editor/timeline/filename.ts';
import { changeMode, movePoints, oscillatorDefaults, tangent } from '../../src/editor/timeline/graph/edit.ts';
import { graphGrid, gridLabel } from '../../src/editor/timeline/graph/grid.ts';
import { plotWave } from '../../src/editor/timeline/graph/wave.ts';
import { generatedScript } from '../../src/editor/timeline/runtime-script.ts';
import { patchSounds, shifted } from '../../src/editor/timeline/sound-edit.ts';
import { checkSound } from '../../src/editor/timeline/sound.ts';
import { peaks } from '../../src/editor/timeline/waveform.ts';
import { continuousEuler } from '../../src/editor/viewport/gizmo/continuous-euler.ts';
import { parseDocument } from '../../src/timeline-runtime/core/document.ts';
import { controls, copyCurve, interpolate, waveforms } from '../../src/timeline-runtime/core/interpolation.ts';
import { resolveSound, soundAt, validateOverlap } from '../../src/timeline-runtime/core/sound.ts';
import type { SoundClip } from '../../src/timeline-runtime/core/sound.ts';
import {
    Clock,
    TPS,
    compile,
    evaluate,
    range,
    moveKeys,
    motionKeys,
    motionAt,
    sourceTime,
    frameAt,
    frameTick,
    upperBound
} from '../../src/timeline-runtime/core/timeline.ts';
import { apply, bindChannels, capture, playback } from '../../src/timeline-runtime/playcanvas/binding.ts';

import fixture from './position.json' with { type: 'json' };

for (const scenario of ['verification conflict', 'update conflict', 'unchanged', 'renamed', 'unmarked', 'legacy']) {
    test('runtime save: ' + scenario, async (t) => {
        t.mock.method(globalThis, 'fetch', async () => new Response('current'));
        const current = generatedScript('current');
        let original = generatedScript('older');
        if (scenario === 'unchanged') original = current;
        if (scenario === 'unmarked') original = 'current';
        if (scenario === 'legacy')
            original = '// PlayCanvas Timeline generated runtime SHA-256: ' + '0'.repeat(64) + '\nolder';
        const filename = scenario === 'renamed' ? 'custom.mjs' : 'timeline-group.mjs';
        let script = original;
        let writes = 0;
        let timeline = 7;
        const owner = {
            get: () => ({ timeline }),
            set: () => assert.fail('Do not replace the new binding'),
            addScript: async () => assert.fail(),
            removeScript: () => assert.fail()
        };
        const doc = parseDocument({
            schemaType: 'timeline',
            schemaVersion: 1,
            ownerGuid: 'owner',
            ticksPerSecond: TPS,
            startTick: 0,
            endTick: 6 * TPS,
            instances: []
        });
        const jsonAsset = { get: (key: string) => (key === 'type' ? 'json' : 'document') };
        let stored = doc;
        const ends: number[] = [];
        const api: Parameters<typeof saveInstances>[0] = {
            entities: { get: () => owner },
            realtime: { scenes: { current: { whenNothingPending: (done) => done() } } },
            assets: {
                get: () => jsonAsset,
                getAssetForScript: () => ({
                    get: (key) => (key === 'file.filename' ? filename : 'script')
                }),
                list: () => [],
                createScript: async () => assert.fail(),
                createJson: async () => assert.fail()
            },
            transport: {
                fetch: async (url) => {
                    if (url === 'document') return Response.json(stored);
                    if (scenario === 'verification conflict') timeline = 8;
                    return new Response(script);
                }
            },
            rest: {
                assets: {
                    assetUpdate: (_, data) => ({
                        on(event, callback) {
                            if (event === 'load')
                                return data.file.text().then((text) => {
                                    if (data.type === 'json') {
                                        stored = JSON.parse(text);
                                        ends.push(stored.endTick);
                                        callback(200);
                                        return;
                                    }
                                    writes++;
                                    if (scenario === 'update conflict') timeline = 8;
                                    script = text;
                                    callback(200);
                                });
                        }
                    })
                }
            }
        };
        const save = () => saveInstances(api, 'owner', []);
        if (scenario === 'update conflict') {
            await loadTimeline(api, { timeline });
            await assert.rejects(saveInstances(api, 'owner', [], 7 * TPS), /binding changed/i);
            assert.equal(timeline, 8);
            assert.deepEqual(ends, [7 * TPS, doc.endTick]);
            assert.deepEqual(stored, doc);
            assert.equal(writes, 1);
            assert.equal(script, current);
        } else if (scenario === 'verification conflict') {
            await assert.rejects(save(), /binding changed/i);
            assert.equal(timeline, 8);
            assert.equal(writes, 0);
            assert.equal(script, original);
        } else if (scenario === 'renamed') {
            await assert.rejects(save(), /filename/);
            assert.equal(writes, 0);
        } else {
            assert.equal(await save(), 7);
            assert.equal(await save(), 7);
            assert.equal(writes, 2);
            assert.equal(script, current);
        }
    });
}

test('pending graph freezes all rows and target removal cancels late completion', async () => {
    const graph = new Asset('Graph', 'animstategraph');
    const entity = new Entity('Loading');
    const sibling = new Entity('Sibling');
    const clock = new Clock();
    let requests = 0;
    const registry = { get: () => graph, load: () => requests++ };
    Object.defineProperty(entity, 'anim', { value: { stateGraphAsset: 1, system: { app: { assets: registry } } } });
    const anim = { layer: 'Base', state: 'Walk', speed: 1, clipInTick: 0, loop: true };
    const doc = compile(fixture);
    const tracks = [
        { entity, doc: compile({ keys: [{ tick: 0, anim }] }) },
        { entity: sibling, doc }
    ];
    let callbacks = 0;
    const player = playback(
        tracks,
        bindChannels(sibling, doc),
        clock,
        () => player.stop(),
        () => callbacks++,
        () => callbacks++
    );
    assert.equal(requests, 1);
    player.play();
    assert.equal(clock.playing, false);
    player.seek(TPS);
    player.seek(2 * TPS);
    player.sample();
    assert.equal(clock.tick, 2 * TPS);
    assert.equal(sibling.getLocalPosition().x, 0);
    entity.destroy();
    assert.equal(player.pending, false);
    for (const event of ['load', 'error', 'remove']) assert.equal(graph.hasEvent(event), false);
    graph.fire('load', graph);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(callbacks, 0);
    assert.equal(sibling.getLocalPosition().x, 0);
});

test('overlapping timelines roll back all claims and release on stop or target destruction', () => {
    const first = new Entity('First');
    const second = new Entity('Second');
    const doc = compile(fixture);
    const start = (...entities: Entity[]) => {
        const tracks = entities.map((entity) => ({ entity, doc }));
        const clock = new Clock();
        const player = playback(
            tracks,
            entities.flatMap((e) => bindChannels(e, doc)),
            clock,
            () => player.stop(),
            () => undefined,
            (err) => assert.fail(String(err))
        );
        assert.equal(player.pending, false);
        player.seek(2 * TPS);
        player.sample();
        return player;
    };
    const owner = start(first);
    assert.throws(() => start(second, first), /Timeline conflict: First/);
    assert.equal(first.getLocalPosition().x, 2);
    assert.equal(second.getLocalPosition().x, 0);
    const other = start(second);
    other.stop();
    other.stop();
    owner.stop();
    const both = start(first, second);
    second.destroy();
    assert.equal(first.getLocalPosition().x, 0);
    both.stop();
    start(first).stop();
});

test('a stalled operation times out', async () => {
    await assert.rejects(withDeadline(new Promise(() => undefined), 10), /timed out/);
});

for (const reason of ['invalid seek', 'external edit', 'scene unload']) {
    test(`preview closes and restores the scene after ${reason}`, (t) => {
        const globals = globalThis as Record<string, unknown>;
        for (const [name, value] of Object.entries({
            window: new EventTarget(),
            cancelAnimationFrame: () => undefined
        })) {
            const previous = Object.getOwnPropertyDescriptor(globals, name);
            t.after(() => {
                if (previous) Object.defineProperty(globals, name, previous);
                else delete globals[name];
            });
            globals[name] = value;
        }
        const viewportEntity = new Entity();
        const listeners = new Set<{ name: string; callback: (path: string) => void }>();
        const on = (name: string, callback: (path: string) => void) => {
            const subscription = { name, callback };
            listeners.add(subscription);
            return { unbind: () => listeners.delete(subscription) };
        };
        const emit = (event: string, path = '') => {
            for (const { callback, name } of listeners) if (name === event) callback(path);
        };
        const position = [0, 0, 0];
        const target = {
            viewportEntity,
            observer: { on },
            get: (path: string) => (path === 'position' ? position : undefined)
        };
        const session = previewAll({ on, call: () => undefined }, [{ target, input: fixture }]);
        session.seek(2 * TPS);
        assert.equal(viewportEntity.getLocalPosition().x, 2);
        if (reason === 'invalid seek') {
            assert.throws(() => session.seek(-1), RangeError);
        } else if (reason === 'external edit') {
            position[0] = 7;
            emit('*:set', 'position.0');
        } else {
            emit('scene:unload');
        }
        assert.equal(session.closed, true);
        assert.equal(viewportEntity.getLocalPosition().x, position[0]);
        assert.equal(listeners.size, 0);
    });
}

test('Gizmo Euler samples follow the authored branch over multiple revolutions', () => {
    const entity = new Entity();
    let previous = [15, 180, 30];
    for (let y = 180; y <= 900; y += 15) {
        entity.setLocalEulerAngles(15, y, 30);
        previous = continuousEuler(entity.getLocalEulerAngles().toArray(), previous);
        assert.deepEqual(previous.map(Math.round), [15, y, 30]);
    }
});

test('number Timeline JSON files after the highest suffix, without filling holes', () => {
    assert.equal(nextTimelineName([]), 'timeline.json');
    assert.equal(nextTimelineName(['timeline.json']), 'timeline-1.json');
    assert.equal(nextTimelineName(['timeline.json', 'timeline-1.json']), 'timeline-2.json');
    assert.equal(nextTimelineName(['timeline-10.json', 'timeline-2.json', 'timeline99.json']), 'timeline-11.json');
});

test('Anim time is absolute and retains clip offset across seeks and speed changes', () => {
    const anim = { layer: 'Base', state: 'Walk', clipInTick: TPS, speed: 1, loop: true };
    for (const speed of [0.5, 1, 2]) {
        for (const elapsed of [0, TPS, 3 * TPS, TPS - 1, TPS + 1, 0]) {
            assert.equal(
                sourceTime({ ...anim, speed }, elapsed, 2),
                ((TPS + Math.round(elapsed * speed)) % (2 * TPS)) / TPS
            );
        }
    }
    assert.equal(sourceTime({ ...anim, loop: false }, TPS * 10, 2), 2);
    assert.throws(() => sourceTime(anim, 0, 1));
    const key = { tick: 0, anim };
    assert.deepEqual(moveKeys(compile({ keys: [key] }), TPS).keys[0].anim, anim);
    for (const invalid of [null, [], {}, { ...anim, speed: 0 }, { ...anim, clipInTick: -1 }, { ...anim, state: '' }]) {
        assert.throws(() => compile({ keys: [{ ...key, anim: invalid }] }));
    }
});

test('Anim intervals ignore transform keys, sample End exclusively and support reverse seeks', () => {
    const anim = { layer: 'Base', state: 'Run', clipInTick: 7, speed: 0.5, loop: false };
    const key = { tick: 10, anim };
    const doc = compile({
        keys: [key, { tick: 12, transform: { enabled: true } }, { ...key, tick: 20, anim: { ...anim, state: 'Walk' } }]
    });
    const clips = motionKeys(doc, () => ({ ...anim, state: 'Idle' }));
    for (const [tick, state, elapsed] of [
        [0, 'Idle', 0],
        [9, 'Idle', 9],
        [10, 'Run', 0],
        [12, 'Run', 2],
        [19, 'Run', 9],
        [20, 'Walk', 0],
        [30, 'Walk', 9],
        [99, 'Walk', 9],
        [11, 'Run', 1]
    ] as const) {
        const sample = motionAt(clips, tick, 30)!;
        assert.equal(sample.clip.anim.state, state);
        assert.equal(sample.elapsed, elapsed);
    }
    assert.deepEqual(
        motionKeys({ keys: [] }, () => assert.fail()),
        []
    );
    assert.equal(motionKeys({ keys: [{ ...key, tick: 0 }] }, () => assert.fail()).length, 1);
    assert.throws(() => sourceTime(anim, -1, 1));
    assert.throws(() => sourceTime({ ...anim, speed: Number.MAX_VALUE }, 2, 1));
    for (const patch of [
        { layer: ' ' },
        { loop: 1 },
        { speed: Infinity },
        { speed: -1 },
        { clipInTick: 0.1 },
        { animationAssetId: 1 },
        { endTick: 12 }
    ]) {
        assert.throws(() => compile({ keys: [{ ...key, anim: { ...anim, ...patch } }] }));
    }
});

test('Timeline JSON round-trips all instances and rejects ambiguous targets', () => {
    const a = { targetGuid: 'a', keys: fixture.keys };
    const b = { targetGuid: 'b', name: 'Second', keys: moveKeys(compile(fixture), 0).keys };
    const doc = {
        schemaType: 'timeline',
        schemaVersion: 1,
        ownerGuid: 'owner',
        ticksPerSecond: TPS,
        fps: 30,
        loop: false,
        startTick: 0,
        endTick: 6 * TPS,
        instances: [a, b]
    };
    assert.deepEqual(parseDocument(JSON.parse(JSON.stringify(doc))), doc);
    assert.deepEqual(parseDocument({ ...doc, fps: undefined, loop: undefined }), doc);
    for (const patch of [{ fps: 0 }, { fps: -1 }, { fps: Infinity }, { fps: '24' }, { loop: 1 }]) {
        assert.throws(() => parseDocument({ ...doc, ...patch }));
    }
    assert.deepEqual(Object.keys(parseDocument(doc)).slice(0, 2), ['schemaType', 'schemaVersion']);
    for (const patch of [
        { schemaType: undefined },
        { schemaType: 'other' },
        { schemaVersion: 3 },
        { schemaVersion: '1' }
    ]) {
        assert.throws(() => parseDocument({ ...doc, ...patch }), /Invalid Timeline document/);
    }
    assert.throws(() => parseDocument({ ...doc, schemaVersion: 2 }), /Invalid Timeline document/);
    const anim = { layer: 'Base', state: 'Run', clipInTick: 0, speed: 1, loop: false };
    const instances = [{ targetGuid: 'a', keys: [{ tick: 10, anim }] }];
    assert.throws(() => parseDocument({ ...doc, schemaVersion: 2, instances }), /Invalid Timeline document/);
    assert.throws(() => parseDocument({ ...doc, instances: [{ ...a, anim }] }));
    assert.deepEqual(parseDocument({ ...doc, instances }), { ...doc, instances });
    assert.deepEqual(parseDocument({ ...doc, instances: [] }).instances, []);
    assert.throws(() => parseDocument({ ...doc, endTick: 0 }));
    assert.throws(() => parseDocument({ ...doc, instances: [a, a] }));
    const timeline = { id: 'legacy', keys: fixture.keys };
    for (const invalid of [
        { targetGuid: 'b', timeline },
        { ...b, timeline },
        { ...b, id: 'legacy' },
        { ...b, keys: null }
    ]) {
        assert.throws(() => parseDocument({ ...doc, instances: [a, invalid] }));
    }
});

test('pause exactly at End, resume a manual pause, restart at zero after End', () => {
    let ms = 0;
    const clock = new Clock(() => ms, 2 * TPS);
    clock.play();
    ms = 500;
    clock.pause();
    ms = 1000;
    clock.play();
    assert.equal(clock.tick, TPS / 2);
    ms = 3200;
    clock.update();
    assert.equal(clock.playing, false);
    assert.equal(clock.tick, 2 * TPS);
    assert.equal(evaluate(compile(fixture), clock.tick, 0), 2);
    clock.play();
    assert.equal(clock.tick, 0);
    assert.equal(clock.playing, true);
});

test('position, clip boundaries, nonzero baseline, last key and reverse seeks', () => {
    const doc = compile(fixture);
    const times = [0, 1, 2, 3, 3.9, 4, 1.5, 4, 2];
    assert.deepEqual(
        times.map((t) => evaluate(doc, t * TPS, -5)),
        [-5, 0, 2, 4, -5, -5, 1, -5, 2]
    );
});

test('absolute clock, pause, seek, replay and stop', () => {
    let ms = 500;
    const clock = new Clock(() => ms);
    clock.play();
    ms += 2000;
    clock.pause();
    ms += 99999;
    clock.update();
    assert.equal(evaluate(compile(fixture), clock.tick, -1), 2);
    clock.play();
    ms += 500;
    clock.update();
    assert.equal(evaluate(compile(fixture), clock.tick, -1), 3);
    clock.seek(TPS);
    assert.equal(clock.playing, false);
    assert.equal(evaluate(compile(fixture), clock.tick, -1), 0);
    clock.play();
    ms += 8000;
    clock.update();
    assert.equal(clock.playing, false);
    assert.equal(clock.tick, 6 * TPS);
    clock.play();
    assert.equal(clock.tick, 0);
    clock.stop();
    assert.equal(clock.playing, false);
    assert.throws(() => clock.seek(-1));
});

test('compiled timeline contains only keys', () => {
    assert.deepEqual(compile({ ...fixture, schemaVersion: 1, slot: 'target' }), fixture);
});

test('reject invalid data before changing the project', () => {
    for (const patch of [
        { id: '' },
        { property: 'script' },
        { startTick: -1 },
        { startTick: 1.5 },
        { keys: [{ tick: -1, value: 0 }] },
        { lengthTick: 0 },
        { keys: null },
        { keys: [fixture.keys[0], fixture.keys[0]] },
        { keys: [{ tick: 0, value: NaN }] }
    ])
        assert.throws(() => compile({ ...fixture, ...patch }));
});

test('keyless clips preserve the original value', () => {
    const empty = compile({ ...fixture, keys: [] });
    assert.equal(evaluate(empty, 0, 17), 17);
});

test('derive clip range from absolute ticks, including single and empty tracks', () => {
    const doc = compile(fixture);
    assert.deepEqual(range(doc), { startTick: TPS, lengthTick: 2 * TPS });
    const single = compile({ ...doc, keys: doc.keys.slice(1) });
    assert.deepEqual(range(single), { startTick: 3 * TPS, lengthTick: 0 });
    assert.equal(evaluate(single, 3 * TPS, 1), 4);
    assert.equal(evaluate(single, 3 * TPS + 1, 1), 1);
    assert.deepEqual(range(compile({ ...doc, keys: [] })), { startTick: 0, lengthTick: 0 });
});

test('playback end does not truncate later keys or limit manual seek', () => {
    const clock = new Clock(() => 0, TPS);
    clock.seek(3 * TPS);
    assert.equal(evaluate(compile(fixture), clock.tick, -1), 4);
    assert.equal(clock.endTick, TPS);
    assert.ok(!('durationTick' in compile({ ...fixture, durationTick: TPS })));
});

test('compiled keys are independent from subsequent edits', () => {
    const input = structuredClone(fixture);
    const doc = compile(input);
    input.keys[1].transform.position.x = 8;
    assert.equal(evaluate(doc, 2 * TPS, 0), 2);
    assert.equal(evaluate(compile(input), 2 * TPS, 0), 4);
});

test('frame round trip at one hour for all rates', () => {
    for (const fps of [24, 29.97, 30, 60]) {
        for (const n of [0, 1, Math.floor(3600 * fps) - 1, Math.floor(3600 * fps)]) {
            const t = frameTick(n, fps);
            assert.ok(Math.abs(t - (n * TPS) / fps) <= 0.5);
            assert.equal(frameAt(t, fps), n);
        }
    }
});
test('rotation interpolates signed degrees without wrapping', () => {
    const curve = compile({
        ...fixture,

        keys: [
            { tick: 0, transform: { rotation: { y: 350 } } },
            { tick: 100, transform: { rotation: { y: 10 } } }
        ]
    });
    assert.equal(evaluate(curve, 50, 0, 'rotation.y'), 180);
    for (const end of [180, 360, 720, -450, -1080]) {
        const spin = compile({
            keys: [
                { tick: 0, transform: { rotation: { y: 0 } } },
                { tick: 100, transform: { rotation: { y: end } } }
            ]
        });
        for (const tick of [25, 50, 75, 100]) assert.equal(evaluate(spin, tick, 0, 'rotation.y'), (end * tick) / 100);
    }
});

test('multichannel key movement and independent sparse interpolation', () => {
    const doc = compile({
        ...fixture,
        keys: [
            { tick: 0, transform: { position: { x: 0, y: 0 } } },
            { tick: TPS / 2, transform: { scale: { x: 5 } } },
            { tick: TPS, transform: { position: { y: -2, x: 2 } } }
        ]
    });
    const moved = moveKeys(doc, TPS);
    assert.deepEqual(moved.keys[2].transform, doc.keys[2].transform);
    assert.equal(evaluate(moved, TPS * 1.5, 4, 'position.x'), 1);
    assert.equal(evaluate(moved, TPS * 1.5, 4, 'position.y'), -1);
    assert.equal(evaluate(moved, TPS * 1.5, 4, 'scale.x'), 5);
    assert.equal(evaluate(moved, TPS * 1.5, 4, 'scale.y'), 4);
    for (const transform of [
        [],
        {},
        null,
        { position: [] },
        { bad: { x: 2 } },
        { scale: { w: 1 } },
        { position: { x: NaN } }
    ])
        assert.throws(() => compile({ ...doc, keys: [{ tick: 0, transform }] }));
    assert.throws(() => compile({ ...doc, ticksPerSecond: TPS }));
    const valid = {
        schemaType: 'timeline',
        schemaVersion: 1,
        ticksPerSecond: TPS,
        fps: 30,
        loop: false,
        ownerGuid: 't',
        startTick: 0,
        endTick: TPS,
        instances: [{ targetGuid: 'box', keys: doc.keys }]
    };
    assert.throws(() => parseDocument({ ...valid, playback: {} }));
    assert.throws(() => parseDocument({ ...valid, ticksPerSecond: undefined }));
    assert.deepEqual(parseDocument(valid), valid);
});

test('removed menu data cannot be silently dropped on save', () => {
    for (const patch of [{ clips: [] }, { groups: [] }, { lock: true }, { mute: true }, { post: 'Active' }]) {
        assert.throws(() => compile({ ...fixture, ...patch }), /Unsupported Timeline track data/);
    }
});

test('reject legacy values even when a transform is present', () => {
    const values = [{ property: 'position.x', value: 1 }];
    for (const key of [
        { tick: 0, values },
        { ...fixture.keys[0], values }
    ]) {
        assert.throws(() => compile({ ...fixture, keys: [key] }));
    }
});

test('a transform is optional, but a key needs a channel and enabled belongs inside transform', () => {
    const sound = { slot: 'effectB', durationTick: TPS };
    const key = { tick: 0, sound };
    assert.deepEqual(compile({ keys: [key] }).keys, [key]);
    for (const invalid of [{ tick: 0 }, { ...key, transform: {} }, { ...key, enabled: true }]) {
        assert.throws(() => compile({ keys: [invalid] }));
    }
});

test('enabled holds until changed and accepts only boolean values', () => {
    const key = (tick: number, value: unknown) => ({ tick, transform: { enabled: value } });
    const doc = compile({ keys: [key(10, false), key(30, true)] });
    assert.deepEqual(
        [0, 10, 29, 30, 40, 11].map((t) => evaluate(doc, t, 1, 'enabled')),
        [0, 0, 0, 1, 1, 0]
    );
    for (const value of [0, 1, 'false', null]) assert.throws(() => compile({ keys: [key(0, value)] }));
});

// Detached entities have no active hierarchy. Read the local Enabled checkbox.
const localEnabled = (entity: Entity) => capture(entity, 0, { x: 0, y: 0, z: 0 }).transform.enabled;

test('visibility follows the first key, explicit flags, reverse seeks and restoration', () => {
    const entity = new Entity();
    for (const baseline of [true, false]) {
        entity.enabled = baseline;
        const doc = compile({
            keys: [
                { tick: 10, transform: { position: { x: 1 } } },
                { tick: 20, transform: { enabled: true } },
                { tick: 30, transform: { enabled: false } }
            ]
        });
        const bindings = bindChannels(entity, doc);
        const sample = (tick: number) => {
            apply(bindings, tick);
            return localEnabled(entity);
        };
        assert.deepEqual([0, 9, 10, 19, 20, 30, 25, 0].map(sample), [
            false,
            false,
            baseline,
            baseline,
            true,
            false,
            true,
            false
        ]);
        apply(bindings, 0, 'restore');
        assert.equal(localEnabled(entity), baseline);
        assert.equal(evaluate(compile({ keys: [] }), 0, Number(baseline), 'enabled'), Number(baseline));
        assert.equal(
            evaluate(compile({ keys: [{ tick: 0, transform: { enabled: true } }] }), 0, Number(baseline), 'enabled'),
            1
        );
    }
});

test('looping to Start before a transform-only first key hides the entity again', () => {
    let ms = 0;
    const clock = new Clock(() => ms, 2 * TPS, 0, { fps: 30, loop: true });
    const entity = new Entity();
    const bindings = bindChannels(entity, compile(fixture));
    clock.play();
    const states = [0, 999, 1000, 1999, 2000, 3000].map((time) => {
        ms = time;
        clock.update();
        apply(bindings, clock.tick);
        return localEnabled(entity);
    });
    assert.deepEqual(states, [false, false, true, true, false, true]);
});

test('loop wraps at Start, keeps overshoot and samples at the requested frame rate', () => {
    let ms = 0;
    const clock = new Clock(() => ms, 2 * TPS, TPS, { fps: 8, loop: true });
    clock.play();
    for (const [time, seconds] of [
        [124, 1],
        [125, 1.125],
        [999, 1.875],
        [1000, 1],
        [4375, 1.375]
    ]) {
        ms = time;
        clock.update();
        assert.equal(clock.tick, seconds * TPS);
        assert.ok(clock.playing);
    }
    clock.pause();
    clock.seek(TPS + 1);
    clock.play();
    clock.update();
    assert.equal(clock.tick, TPS + 1);
    clock.stop();
    assert.equal(clock.tick, TPS);
    assert.equal(clock.playing, false);
});

test('a partial frame never extends a loop or delays non-looping End', () => {
    for (const loop of [false, true]) {
        let ms = 0;
        const clock = new Clock(() => ms, 24001, 1, { fps: 24, loop });
        clock.play();
        ms = 100;
        clock.update();
        assert.equal(clock.playing, loop);
        assert.equal(clock.tick, loop ? 1 : 24001);
    }
});

test('Sound-only keys do not own visibility or advance the first visual key', () => {
    const audio = { tick: TPS, sound: { slot: 'effectA', durationTick: TPS } };
    const soundOnly = compile({ keys: [audio] });
    assert.equal(evaluate(soundOnly, 0, 1, 'enabled'), 1);
    assert.equal(evaluate(soundOnly, TPS, 0, 'enabled'), 0);
    const mixed = compile({ keys: [audio, { tick: 2 * TPS, transform: { position: { x: 2 } } }] });
    assert.equal(evaluate(mixed, TPS, 1, 'enabled'), 0);
    assert.equal(evaluate(mixed, 2 * TPS, 1, 'enabled'), 1);
});

test('Sound clip validation rejects invalid ranges and arrays and copies the input', () => {
    const clip = { slot: 'effectA', durationTick: TPS };
    const doc = (sound: unknown) => compile({ keys: [{ tick: 1, sound }] });
    for (const value of [
        null,
        [],
        [clip],
        [clip, clip],
        { ...clip, durationTick: 0 },
        { ...clip, pitch: 0 },
        { ...clip, speed: 1 },
        { ...clip, clipInTick: -1 },
        { ...clip, durationTick: Number.MAX_SAFE_INTEGER }
    ]) {
        assert.throws(() => doc(value));
    }
    const parsed = doc(clip);
    clip.slot = 'changed';
    assert.equal(parsed.keys[0].sound!.slot, 'effectA');
});

const slot = { startTime: 0, duration: 0, loop: false, pitch: 1 };
const bgm = (name: string, start: number, end: number, options: Partial<SoundClip> = {}) =>
    resolveSound({ slot: name, durationTick: (end - start) * TPS, ...options }, start * TPS, slot, 90, 1);

test('Sound round trip retains mixed keys, optional fields and tails beyond End', () => {
    const clip = {
        slot: 'effectA',
        durationTick: 3 * TPS,
        clipInTick: 1,
        volume: 0,
        pitch: 0.5,
        loop: false,
        pan: -1,
        fadeInTick: TPS,
        fadeOutTick: 2 * TPS
    };
    const key = {
        tick: TPS,
        transform: { enabled: true, position: { x: 1 } },
        anim: { layer: 'Base', state: 'Run', clipInTick: 0, speed: 1, loop: false },
        sound: clip
    };
    const doc = {
        schemaType: 'timeline',
        schemaVersion: 1,
        ownerGuid: 'owner',
        ticksPerSecond: TPS,
        startTick: TPS + 1,
        endTick: 2 * TPS,
        loop: false,
        fps: 30,
        instances: [{ targetGuid: 'actor', keys: [key] }]
    };
    assert.deepEqual(parseDocument(JSON.parse(JSON.stringify(parseDocument(doc)))), doc);
    assert.throws(() => parseDocument({ ...doc, startTick: 0, endTick: TPS }), /Sound starts/);
    for (const patch of [
        { slot: ' ' },
        { pan: -1.1 },
        { pan: NaN },
        { pan: 2 },
        { pitch: Infinity },
        { volume: 1.01 },
        { volume: -1 },
        { fadeInTick: 0.5 },
        { fadeOutTick: -1 },
        { fadeInTick: TPS + 1 },
        { clipInTick: 0.1 },
        { loop: 1 },
        { endTick: 7 }
    ]) {
        assert.throws(() => compile({ keys: [{ ...key, sound: { ...clip, ...patch } }] }));
    }
});

test('Sound overlap respects per-slot policy and touching endpoints', () => {
    const key = (tick: number, name: string) => ({ tick, sound: { slot: name, durationTick: 10 } });
    const keys = [key(0, 'effectA'), key(1, 'effectB'), key(10, 'effectA')];
    validateOverlap(keys, () => false);
    keys.push(key(11, 'effectA'));
    assert.throws(() => validateOverlap(keys, () => false), /effectA/);
    validateOverlap(keys, (name) => name === 'effectA');
});

test('Sound evaluates trimmed slot, pitch, natural end, loop inheritance and timeline clipping', () => {
    const clip = { slot: 'effectA', durationTick: 10 * TPS, clipInTick: TPS / 2, pitch: 2, pan: 1 };
    const range = { startTime: 0.1, duration: 2, loop: true, pitch: 0.5 };
    const voice = resolveSound(clip, 0, range, 1.1, 2);
    assert.equal(voice.rate, 2);
    const at = (tick: number) => soundAt(voice, tick, TPS / 4, 2 * TPS);
    assert.equal(at(TPS / 4 - 1), undefined);
    assert.deepEqual(at(TPS / 4), { slot: 'effectA', offset: 0.1, remainingSeconds: 1.75, gain: 1, pan: 1 });
    assert.equal(at((3 * TPS) / 4)!.offset, 0.1);
    assert.equal(at(2 * TPS), undefined);
    const once = resolveSound({ ...clip, loop: false }, 0, range, 1.1, 2);
    assert.equal(soundAt(once, 0, 0, TPS)!.remainingSeconds, 0.25);
    assert.ok(soundAt(once, TPS / 4 - 1, 0, TPS));
    assert.equal(soundAt(once, TPS / 4, 0, TPS), undefined);
    for (const patch of [{ startTime: -1 }, { startTime: 1.1 }, { duration: 0.5 }, { pitch: 0 }, { pitch: NaN }])
        assert.throws(() => resolveSound(clip, 0, { ...range, ...patch }, 1.1, 2));
});

test('BGM switches at exact ticks and repeated seeks retain the clip origin', () => {
    const voices = [bgm('a', 0, 10), bgm('b', 10, 20), bgm('a', 20, 30)];
    const active = (tick: number) => voices.map((v) => soundAt(v, tick, 0, 30 * TPS)).filter((v) => !!v);
    for (const boundary of [10, 20]) {
        for (const delta of [-1, 0, 1]) {
            const found = active(boundary * TPS + delta);
            assert.equal(found.length, 1);
            assert.equal(found[0].slot, (boundary === 10) === delta < 0 ? 'a' : 'b');
            assert.equal(found[0].offset, delta < 0 ? (10 * TPS - 1) / TPS : delta / TPS);
        }
    }
    for (let i = 0; i < 100; i++) {
        assert.equal(active(9.9 * TPS)[0].slot, 'a');
        assert.equal(active(10.1 * TPS)[0].slot, 'b');
    }
    assert.equal(active(15 * TPS)[0].offset, 5);
    voices[2] = bgm('a', 20, 30, { clipInTick: 10 * TPS });
    assert.equal(active(22 * TPS)[0].offset, 12);
    assert.deepEqual(active(30 * TPS), []);
});

test('BGM crossfade and deliberate silence survive mid-clip seek', () => {
    const a = bgm('a', 0, 11, { fadeOutTick: 2 * TPS });
    const b = bgm('b', 9, 30, { fadeInTick: 2 * TPS });
    const at = (v: typeof a, t: number) => soundAt(v, t * TPS, 0, 30 * TPS);
    assert.equal(at(b, 9)!.gain, 0);
    assert.equal(at(a, 9)!.gain, 1);
    assert.deepEqual(
        [a, b].map((v) => [at(v, 10)!.offset, at(v, 10)!.gain]),
        [
            [10, 0.5],
            [1, 0.5]
        ]
    );
    assert.equal(at(a, 11), undefined);
    assert.equal(at(b, 11)!.gain, 1);
    for (const t of [9, 10, 11 - 1 / TPS]) {
        assert.equal(at(bgm('a', 0, 9), t), undefined);
        assert.equal(at(bgm('b', 11, 30), t), undefined);
    }
});

test('Clock exposes unsampled position and skipped cycles even at identical display ticks', () => {
    let ms = 0;
    const clock = new Clock(() => ms, 2 * TPS, TPS, { fps: 1, loop: true });
    clock.play();
    ms = 2250;
    clock.update();
    assert.deepEqual([clock.tick, clock.continuousTick, clock.cycle], [TPS, 1.25 * TPS, 2]);
    clock.seek(1.5 * TPS);
    assert.deepEqual([clock.continuousTick, clock.cycle], [1.5 * TPS, 0]);
    clock.play();
    ms += 500;
    clock.update();
    assert.deepEqual([clock.tick, clock.continuousTick, clock.cycle], [TPS, TPS, 1]);
    clock.stop();
    assert.deepEqual([clock.continuousTick, clock.cycle], [TPS, 0]);
});

test('Sound uses decoded sample length at half, normal and double pitch', () => {
    for (const hz of [44100, 48000]) {
        for (const pitch of [0.5, 1, 2]) {
            const duration = 1001 / hz;
            const voice = resolveSound({ slot: 'effectB', durationTick: TPS, pitch }, 0, slot, duration, 1);
            const firstSilent = Math.ceil((duration * TPS) / pitch);
            const last = soundAt(voice, firstSilent - 1, 0, TPS)!;
            assert.ok(last.offset < duration);
            assert.ok(last.remainingSeconds > 0 && last.remainingSeconds <= 1 / TPS);
            assert.equal(soundAt(voice, firstSilent, 0, TPS), undefined);
        }
    }
});

test('BGM wraps to the first slot for 100 cycles independently of display fps', () => {
    let ms = 0;
    const clock = new Clock(() => ms, 30 * TPS, 0, { fps: 23.976, loop: true });
    const voices = [bgm('a', 0, 10), bgm('b', 10, 30)];
    const active = () => voices.map((v) => soundAt(v, clock.continuousTick, 0, clock.endTick)?.slot).filter(Boolean);
    clock.play();
    for (let cycle = 1; cycle <= 100; cycle++) {
        ms = cycle * 30000 - 1000 / TPS;
        clock.update();
        assert.deepEqual(active(), ['b']);
        ms = cycle * 30000;
        clock.update();
        assert.equal(clock.cycle, cycle);
        assert.deepEqual(active(), ['a']);
    }
});

test('Editor validates named sound assignments before saving and audible preview', () => {
    const slot = { asset: 12, name: 'footstep', autoPlay: false };
    const sound = { slot: () => slot, positional: false };
    const entity = { sound, path: 'Root/Box' } as unknown as Entity;
    const doc = compile({ keys: [{ tick: 0, sound: { slot: 'footstep', durationTick: TPS, pan: 0 } }] });
    const validate = (slots: unknown, type = 'audio') => checkSound({ get: () => slots }, entity, doc, () => type);
    validate({ 42: slot });
    assert.throws(() => validate({ 0: slot, 1: slot }), /assignment/);
    assert.throws(() => validate({ 0: { ...slot, asset: 14 } }), /assignment/);
    assert.throws(() => validate({ 0: slot }, 'texture'), /assignment/);
    slot.autoPlay = true;
    assert.throws(() => validate({ 0: slot }), /Auto Play/);
    slot.autoPlay = false;
    sound.positional = true;
    assert.throws(() => validate({ 0: slot }), /pan/);
});

test('Editor refuses enabled changes before touching a playing descendant or its parent', () => {
    const parent = new Entity('Parent');
    const child = new Entity('Child');
    parent.addChild(child);
    Object.defineProperty(child, 'sound', { value: { slots: { other: { instances: [{}] } } } });
    const on = () => ({ unbind: () => undefined });
    const target = { viewportEntity: parent, get: () => undefined, observer: { on } };
    const input = {
        keys: [{ tick: 0, transform: { enabled: false } }]
    };
    assert.throws(() => previewAll({ on, call: () => undefined }, [{ target, input }]), /separate entity/);
    assert.equal(capture(parent, 0, parent.getLocalEulerAngles()).transform.enabled, true);
    assert.equal(child.sound!.slots.other.instances.length, 1);
});

test('Move and remove a sound without changing sibling sounds, animation or transform', () => {
    const clip = { slot: 'effectA', durationTick: 10 };
    const secondClip = { slot: 'effectB', durationTick: 5 };
    const anim = { layer: 'Base', state: 'Run', speed: 1, clipInTick: 0, loop: true };
    const original = compile({
        keys: [
            { tick: 0, sound: clip },
            { tick: 5, sound: secondClip },
            { tick: 20, anim, transform: { position: { x: 2 } } }
        ]
    });
    const move = { from: { tick: 0, slot: 'effectA' }, to: { tick: 20, clip } };
    const moved = patchSounds(original, [move], 30, () => false);
    assert.deepEqual(moved.keys[0].sound, secondClip);
    assert.deepEqual(moved.keys[1], { ...original.keys[2], sound: clip });
    assert.deepEqual(original.keys[0].sound, clip);
    const removed = patchSounds(
        moved,
        [{ from: { tick: 5, slot: 'effectB' } }, { from: { tick: 20, slot: 'effectA' } }],
        30,
        () => false
    );
    assert.deepEqual(removed.keys, [original.keys[2]]);
    assert.throws(() => patchSounds(original, [move], 20, () => false));
    assert.throws(() => patchSounds(original, [{ to: { tick: 0, clip } }], 30, () => true));
});

test('Grouped sound movements are atomic and trim uses effective playback rate', () => {
    const clip = { slot: 'effectA', durationTick: 10 };
    const doc = compile({ keys: [0, 10, 30].map((tick) => ({ tick, sound: clip })) });
    const changes = [0, 10].map((tick) => ({ from: { tick, slot: 'effectA' }, to: { tick: tick + 10, clip } }));
    assert.deepEqual(
        patchSounds(doc, changes, 50, () => false).keys.map((k) => k.tick),
        [10, 20, 30]
    );
    changes[1].to.tick++;
    assert.throws(() => patchSounds(doc, changes, 50, () => false));
    assert.deepEqual(
        doc.keys.map((k) => k.tick),
        [0, 10, 30]
    );
    assert.deepEqual(shifted(clip, 10, 'left', 3, 2), { tick: 13, clip: { ...clip, durationTick: 7, clipInTick: 6 } });
    assert.deepEqual(shifted(clip, 10, 'right', 3, 2), { tick: 10, clip: { ...clip, durationTick: 13 } });
});

test('Waveform retains opposite channel peaks across zoom levels and buffer replacements', () => {
    const buffer = (value: number) =>
        ({
            length: 256,
            numberOfChannels: 2,
            getChannelData: (c: number) => Float32Array.of(...new Float32Array(255), c ? -value : value)
        }) as AudioBuffer;
    const first = buffer(1);
    assert.deepEqual([...peaks(first, 256).data], [-1, 1]);
    assert.equal(peaks(first, 80).data, peaks(first, 80).data);
    assert.deepEqual([...peaks(buffer(0.5), 256).data], [-0.5, 0.5]);
});

test('Transform curves skip sound keys and switch Constant exactly at the right tick', () => {
    const track = compile({
        keys: [
            {
                tick: 10 * TPS,
                transform: {
                    position: { x: 0, y: 2 },
                    rotation: { y: 0 },
                    curves: { position: { x: { out: { weight: 1 / 8, slope: 0 } } } }
                }
            },
            { tick: 12 * TPS, sound: { slot: 'pulse', durationTick: TPS / 2 } },
            {
                tick: 15 * TPS,
                transform: {
                    position: { x: 10, y: 9 },
                    rotation: { y: 720 },
                    curves: {
                        position: { x: { mode: 'bezier', in: { weight: 3 / 8, slope: 0 } }, y: { mode: 'constant' } }
                    }
                }
            }
        ]
    });
    assert.equal(evaluate(track, 15 * TPS, -1, 'position.y'), 9);
    assert.equal(evaluate(track, 15 * TPS - 1, -1, 'position.y'), 2);
    // At u=1/2 the time coordinate is (3/8 + 15/8 + 1)/8 = 13/32.
    assert.ok(Math.abs(evaluate(track, 12.03125 * TPS, -1) - 5) < 1e-9);
    assert.equal(evaluate(track, 13.75 * TPS, -1, 'rotation.y'), 540);
    assert.equal(evaluate(track, 10 * TPS, -1), 0);
    assert.equal(evaluate(track, 15 * TPS, -1), 10);
});

test('Bezier scales slopes by seconds and preserves an equal-value overshoot', () => {
    const out = { weight: 0.5, slope: 4 };
    const track = compile({
        keys: [
            { tick: 0, transform: { scale: { z: 1 }, curves: { scale: { z: { out } } } } },
            {
                tick: 2 * TPS,
                transform: {
                    scale: { z: 1 },
                    curves: { scale: { z: { mode: 'bezier', handles: 'free', in: { weight: 0.5, slope: -4 } } } }
                }
            }
        ]
    });
    out.slope = 0;
    // Control values [1,5,5,1] at the midpoint.
    assert.ok(Math.abs(evaluate(track, TPS, 0, 'scale.z') - 4) < 1e-9);
});

test('Curve JSON round-trips sparse groups, handle modes and transitions without adding defaults', () => {
    const curves = {
        position: { x: { mode: 'constant' }, z: { mode: 'linear' } },
        rotation: {
            y: { mode: 'bezier', handles: 'free', in: { weight: 0.2, slope: 90 }, out: { weight: 0.4, slope: -45 } }
        },
        scale: { x: { handles: 'aligned', out: { weight: 0.5, slope: 2 } } }
    };
    const transform = { position: { x: 0, z: 2 }, rotation: { y: 720 }, scale: { x: 1 }, curves };
    const doc = {
        schemaType: 'timeline',
        schemaVersion: 1,
        ownerGuid: 'owner',
        ticksPerSecond: TPS,
        fps: 30,
        loop: false,
        startTick: 0,
        endTick: 5 * TPS,
        instances: [
            {
                targetGuid: 'target',
                keys: [
                    { tick: 0, transform: { position: { x: 3 } } },
                    { tick: TPS, transform }
                ]
            }
        ]
    };
    const parsed = parseDocument(doc);
    assert.deepEqual(parsed, doc);
    assert.deepEqual(parseDocument(JSON.parse(JSON.stringify(parsed))), doc);
    assert.notEqual(parsed.instances[0].keys[1].transform?.curves?.rotation?.y?.in, curves.rotation.y.in);
    const moved = moveKeys(parsed.instances[0], TPS);
    assert.deepEqual(moved.keys[1].transform, transform);
    assert.equal(evaluate(moved, TPS * 1.5, 0), 3);
});

test('Invalid curve shapes, axes, modes and handles cannot enter the evaluation cache', () => {
    const transform = { position: { x: 1 } };
    const read = (curves: unknown) => compile({ keys: [{ tick: 0, transform: { ...transform, curves } }] });
    for (const curves of [
        null,
        [],
        {},
        { 'position.x': { mode: 'linear' } },
        { position: {} },
        { position: [] },
        { enabled: { x: { mode: 'constant' } } },
        { rotation: { x: { mode: 'linear' } } },
        { position: { y: { mode: 'bezier' } } }
    ]) {
        assert.throws(() => read(curves));
    }
    for (const x of [
        null,
        [],
        {},
        'linear',
        { unknown: 1 },
        { handles: 'auto' },
        { mode: 'ease' },
        { in: null },
        { out: { weight: 0.2 } },
        { in: { weight: 0.4, slope: 0, extra: 1 } },
        { in: { weight: 0.1, slope: Infinity } },
        ...[0, -1, 0.5001, NaN, '0.2'].map((weight) => ({ out: { weight, slope: 0 } }))
    ]) {
        assert.throws(() => read({ position: { x } }));
    }
    assert.throws(() => compile({ keys: [{ tick: 0, transform, curves: {} }] }));
});

test('Missing handles inherit only aligned slopes and sparse axes skip unrelated transforms', () => {
    const sample = (handles?: string) =>
        compile({
            keys: [
                {
                    tick: 0,
                    transform: {
                        position: { x: 0 },
                        curves: { position: { x: { in: { weight: 0.1, slope: 0 }, ...(handles ? { handles } : {}) } } }
                    }
                },
                { tick: TPS, transform: { position: { y: 8 } } },
                { tick: 2 * TPS, transform: { position: { x: 8 }, curves: { position: { x: { mode: 'bezier' } } } } }
            ]
        });
    // Aligned inherits zero slope with default weight 1/3. Free uses the secant.
    for (const track of [sample(), sample('aligned')]) {
        assert.ok(Math.abs(evaluate(track, TPS, -1) - 3) < 1e-9);
        assert.equal(evaluate(track, TPS, -1, 'position.y'), 8);
        assert.equal(evaluate(track, 2 * TPS + 1, -1), -1);
    }
    assert.ok(Math.abs(evaluate(sample('free'), TPS, -1) - 4) < 1e-9);
    const linear = compile({
        keys: [
            { tick: 0, transform: { position: { x: 0 } } },
            { tick: TPS, transform: { position: { x: 8 }, curves: { position: { x: { mode: 'bezier' } } } } }
        ]
    });
    assert.ok(Math.abs(evaluate(linear, TPS / 4, -1) - 2) < 1e-9);
});

test('Graph authoring initializes handles, preserves neighbors and discards dormant handles', () => {
    const channel = { group: 'rotation', axis: 'y' } as const;
    const { keys } = compile({
        keys: [
            { tick: 0, transform: { rotation: { y: 0 } } },
            { tick: 2 * TPS, transform: { rotation: { y: 720 } } },
            { tick: 3 * TPS, transform: { rotation: { y: 540 } } }
        ]
    });
    const segment = (list: typeof keys, i = 0) => ({ keys: list, a: list[i], b: list[i + 1], channel });
    const bezier = changeMode(segment(keys), 'bezier')!;
    assert.equal(keys[0].transform?.curves, undefined);
    assert.equal(bezier.keys[0].transform?.curves, undefined);
    assert.deepEqual(bezier.keys[1].transform?.curves?.rotation?.y?.in, { weight: 1 / 3, slope: 0 });
    const changed = tangent(segment(bezier.keys), 'in', { weight: 0.4, slope: -20 })!;
    const other = changeMode(segment(changed.keys, 1), 'bezier')!;
    assert.equal(other.keys[1].transform?.curves?.rotation?.y?.in?.slope, -20);
    const linear = changeMode(segment(other.keys), 'linear')!;
    assert.equal(evaluate(linear, TPS, 0, 'rotation.y'), 360);
    assert.deepEqual(linear.keys[1].transform?.curves?.rotation?.y, { mode: 'linear' });
    const constant = changeMode(segment(other.keys), 'constant')!;
    assert.deepEqual(constant.keys[1].transform?.curves?.rotation?.y, { mode: 'constant' });
    assert.ok(Math.abs(evaluate(linear, 2.5 * TPS, 0, 'rotation.y') - 607.5) < 1e-7);
    assert.ok(Math.abs(evaluate(constant, 2.5 * TPS, 0, 'rotation.y') - 630) < 1e-7);
    assert.equal(changeMode(segment(linear.keys), 'bezier')?.keys[1].transform?.curves?.rotation?.y?.in?.slope, 0);
    const reverse = tangent(segment(other.keys, 1), 'out', { weight: 0.1, slope: 80 })!;
    assert.deepEqual(reverse.keys[1].transform?.curves?.rotation?.y?.in, { weight: 0.4, slope: 80 });
    const free = tangent(segment(reverse.keys), 'in', 'free')!;
    const outer = tangent(segment(free.keys), 'in', { weight: 0.3, slope: -10 }, true)!;
    assert.deepEqual(outer.keys[1].transform?.curves?.rotation?.y?.out, { weight: 0.3, slope: -10 });
    assert.deepEqual(outer.keys[1].transform?.curves?.rotation?.y?.in, { weight: 0.4, slope: 80 });
});

test('Graph point edit works on a single sparse key without changing Anim or Sound', () => {
    const { keys } = compile({
        keys: [
            {
                tick: TPS,
                transform: { scale: { z: 2 } },
                anim: { layer: 'Base', state: 'Walk', speed: 1, clipInTick: 0, loop: true },
                sound: { slot: 'pulse', durationTick: TPS / 2 }
            }
        ]
    });
    const interval = { keys, b: keys[0], channel: { group: 'scale', axis: 'z' } } as const;
    const bezier = changeMode(interval, 'bezier')!;
    const curve = bezier.keys[0].transform!.curves!.scale!.z!;
    assert.deepEqual(Object.keys(curve), ['mode', 'handles', 'in', 'out']);
    assert.equal(curve.mode, 'bezier');
    assert.equal(curve.handles, 'aligned');
    const edited = tangent(
        { ...interval, keys: bezier.keys, b: bezier.keys[0] },
        'in',
        { weight: 0.25, slope: 3 },
        true
    )!;
    const aligned = edited.keys[0].transform!.curves!.scale!.z!;
    assert.equal(aligned.in?.slope, 3);
    assert.equal(aligned.out?.weight, 0.25);
    const reordered = compile({
        keys: [
            {
                tick: 0,
                transform: {
                    scale: { z: 1 },
                    curves: { scale: { z: { out: aligned.out, in: aligned.in, handles: 'aligned', mode: 'bezier' } } }
                }
            }
        ]
    });
    assert.deepEqual(Object.keys(reordered.keys[0].transform!.curves!.scale!.z!), ['mode', 'handles', 'in', 'out']);
    const shift = () => ({ keys: moveKeys({ keys }, TPS * 2).keys, delta: TPS });
    const next = movePoints(interval, new Set([TPS]), TPS, -4, shift)!;
    assert.equal(next.tick, TPS * 2);
    assert.deepEqual(next.keys, [{ ...keys[0], tick: TPS * 2, transform: { scale: { z: -2 } } }]);
    assert.equal(keys[0].transform?.scale?.z, 2);
});

test('Graph grid uses independent readable steps, ten subdivisions per axis and stable zoom thresholds', () => {
    assert.deepEqual(graphGrid(50, 20), { time: 2, value: 5, divisions: 10 });
    for (const ratio of [0.00013, 0.3, 1, 1.5, 3.23, 25, 123456]) {
        let previous: ReturnType<typeof graphGrid> | undefined;
        for (let i = -240; i <= 200; i++) {
            const zoom = 2 ** (i / 20);
            const x = 72 * zoom,
                y = 72 * ratio * zoom;
            const grid = graphGrid(x, y, previous);
            const w = grid.time * x,
                h = grid.value * y;
            assert.ok(w >= 60 && w <= 155);
            assert.ok(h >= 60 && h <= 155);
            for (const step of [grid.time, grid.value]) {
                const unit = 10 ** Math.floor(Math.log10(step));
                assert.ok([1, 2, 2.5, 5, 10].some((n) => Math.abs(step / unit - n) < 1e-9));
            }
            assert.equal(grid.divisions, 10);
            const reverse = graphGrid(x * 0.99, y * 0.99, grid);
            if (previous?.time !== grid.time) assert.equal(reverse.time, grid.time);
            if (previous?.value !== grid.value) assert.equal(reverse.value, grid.value);
            assert.equal(reverse.divisions, 10);
            previous = grid;
        }
    }
    assert.equal(gridLabel(1.25000000000001, 1.25), '1.25');
});

test('Time-only zoom uses the same time steps as uniform zoom while preserving value ticks', () => {
    let uniform = graphGrid(50, 20);
    let horizontal = uniform;
    let factor = 1;
    for (const delta of [-200, -200, 100, 300, 200, 300, -500]) {
        factor *= Math.exp(-delta * 0.0015);
        const sx = 50 * factor;
        uniform = graphGrid(sx, 20 * factor, uniform);
        horizontal = graphGrid(sx, 20, horizontal);
        assert.equal(horizontal.time, uniform.time);
        assert.equal(horizontal.value, 5);
        assert.equal(horizontal.divisions, 10);
        const resumed = graphGrid(sx * 1.1, 22, horizontal);
        assert.equal(resumed.value, 5);
        assert.equal(graphGrid(sx * 2, 40, horizontal).value, 2.5);
    }
});

test('Oscillator adds to the linear baseline with local phase and exact key endpoints', () => {
    const left = { tick: 3 * TPS, value: -1 };
    for (const waveform of waveforms) {
        const curve = oscillatorDefaults(waveform);
        assert.equal(curve.scale, waveform === 'noise' ? 0.1 : 1);
        assert.equal(curve.freq, waveform === 'noise' ? 100 : 1);
        const right = { tick: 4 * TPS, value: 3, curve: { ...curve, scale: 2, freq: 1 } };
        assert.equal(interpolate(left, right, left.tick), -1);
        assert.equal(interpolate(left, right, right.tick), 3);
        const sample = (t: number) => interpolate(left, right, left.tick + t * TPS);
        if (waveform === 'bounce') {
            assert.equal(sample(0.25), 1.5);
            assert.equal(sample(0.75), 3.5);
        } else if (waveform === 'noise') {
            const held = sample(0.25);
            assert.ok(Math.abs(held) <= 2);
            assert.equal(sample(0.75), held + 2);
            assert.equal(sample(0.25), held);
            assert.notEqual(
                interpolate(left, { ...right, curve: { ...right.curve, freq: 10 } }, left.tick + TPS / 4),
                held
            );
        } else {
            assert.equal(sample(0.25), waveform === 'sawtooth' ? -1 : 2);
            assert.equal(sample(0.75), waveform === 'sawtooth' ? 3 : 0);
        }
    }
});
test('Oscillator uses a linear outgoing tangent into Bezier and removes mode-specific fields', () => {
    const left = { tick: TPS, value: 2, curve: oscillatorDefaults('noise') };
    const right = { tick: 3 * TPS, value: -10, curve: { mode: 'bezier' as const, in: { weight: 1 / 3, slope: 0 } } };
    const geometry = controls(left, right);
    assert.deepEqual(geometry, controls({ ...left, curve: { mode: 'linear' } }, right));
    assert.equal(geometry.y1, -2);
    assert.equal(
        interpolate(left, right, 2 * TPS),
        interpolate({ ...left, curve: { mode: 'linear' } }, right, 2 * TPS)
    );
    const channel = { group: 'position', axis: 'x' } as const;
    const { keys } = compile({
        keys: [
            { tick: 0, transform: { position: { x: 0 } } },
            { tick: TPS, transform: { position: { x: 1 }, curves: { position: { x: left.curve } } } }
        ]
    });
    for (const mode of ['linear', 'constant', 'bezier'] as const) {
        const changed = changeMode({ keys, channel, b: keys[1], a: keys[0] }, mode)!;
        const curve = changed.keys[1].transform!.curves!.position!.x!;
        assert.equal(curve.mode, mode);
        for (const prop of ['freq', 'scale', 'waveform', 'offset', 'seed']) assert.ok(!(prop in curve));
    }
});
// Malformed JSON bypasses the discriminated union at the document boundary.
function rejectOscillator(input: unknown) {
    assert.throws(() => copyCurve(input as Parameters<typeof copyCurve>[0]), /Invalid oscillator/);
}

test('Oscillator rejects malformed parameters and handles', () => {
    const curve = oscillatorDefaults();
    for (const patch of [
        { waveform: 'invalid' },
        { freq: 0 },
        { freq: -1 },
        { freq: Infinity },
        { offset: NaN },
        { offset: Infinity },
        { scale: NaN },
        { scale: undefined },
        { handles: 'free' },
        { out: { weight: 0.1, slope: 1 } }
    ]) {
        rejectOscillator({ ...curve, ...patch });
    }
});

test('Oscillator time offsets shift only the wave, preserving the key times and linear baseline', () => {
    const left = { tick: 2 * TPS, value: 3 };
    for (const waveform of waveforms) {
        if (waveform === 'noise' || waveform === 'bounce') continue;
        const curve = { ...oscillatorDefaults(waveform), freq: 2 };
        const right = { tick: 4 * TPS, value: 11, curve };
        for (const offset of [0.375, -0.375]) {
            const shifted = { ...right, curve: { ...curve, offset } };
            const at = left.tick + TPS / 2;
            assert.ok(
                Math.abs(interpolate(left, shifted, at) - interpolate(left, right, at - offset * TPS) - offset * 4) <
                    1e-9
            );
            assert.equal(interpolate(left, shifted, left.tick), 3);
            assert.equal(interpolate(left, shifted, right.tick), 11);
        }
    }
    assert.deepEqual(copyCurve({ mode: 'oscillator', waveform: 'sine', scale: 1, freq: 1 }), oscillatorDefaults());
});

test('Noise uses a repeatable integer seed instead of a time offset', () => {
    const noise = oscillatorDefaults('noise');
    assert.deepEqual(noise, { mode: 'oscillator', waveform: 'noise', scale: 0.1, freq: 100, seed: 0 });
    const unseeded = { mode: 'oscillator', waveform: 'noise', scale: 0.1, freq: 100 } as const;
    rejectOscillator(unseeded);
    rejectOscillator({ ...unseeded, offset: 0.5 });
    const samples = (seed: number) =>
        [1, 5, 3, 1].map((i) =>
            interpolate(
                { tick: 0, value: 0 },
                { tick: TPS, value: 0, curve: copyCurve({ ...noise, seed }) },
                (i * TPS) / 100
            )
        );
    for (const seed of [0, 1, -1, 2 ** 32]) {
        const result = samples(seed);
        assert.deepEqual(result, samples(seed));
        assert.equal(result[0], result[3]);
        if (seed !== 0) assert.notDeepEqual(result, samples(0));
    }
    for (const seed of [0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
        assert.throws(() => copyCurve({ ...noise, seed }));
    rejectOscillator({ ...noise, offset: 1 });
    rejectOscillator({ ...oscillatorDefaults(), seed: 1 });
});

test('Oscillator switches at whole and half cycles, including offsets and neighboring ticks', () => {
    const from = { tick: TPS, value: 0 };
    for (const waveform of ['noise', 'square', 'sawtooth'] as const) {
        for (const offset of waveform === 'noise' ? [0] : [0, 0.125, -0.125, 0.29]) {
            const curve = oscillatorDefaults(waveform);
            curve.freq = 100;
            if (curve.waveform !== 'noise') curve.offset = offset;
            const sample = (tick: number) => interpolate(from, { tick: 2 * TPS, value: 0, curve }, from.tick + tick);
            const at = 69600 + Math.round(offset * TPS);
            assert.notEqual(sample(at - 1), sample(at));
            if (waveform === 'sawtooth') {
                assert.ok(sample(at - 1) > 0.99);
                assert.equal(sample(at), -1);
                assert.ok(sample(at + 1) > -1);
            } else {
                assert.equal(sample(at), sample(at + 1));
                if (waveform === 'square') {
                    assert.equal(sample(at), 1);
                    assert.equal(sample(at + 1199), 1);
                    assert.equal(sample(at + 1200), -1);
                }
            }
        }
    }
});

test('Graph preserves high-frequency amplitude and bounds work by visible width', () => {
    const from = { tick: 0, value: 0 };
    for (const freq of [50, 100, TPS / 2]) {
        for (const waveform of waveforms) {
            const to = { tick: TPS, value: 0, curve: { ...oscillatorDefaults(waveform), freq } };
            const values: number[] = [];
            plotWave(from, to, 0, 50, TPS / 50, (_, value) => values.push(value));
            assert.equal(values.length, 100);
            const span = Math.max(...values) - Math.min(...values);
            if (waveform === 'noise') assert.ok(span > 0 && span <= 0.2);
            else if (waveform === 'bounce') assert.equal(span, 1);
            else assert.equal(span, 2);
        }
    }
    const to = { tick: TPS, value: 0, curve: { ...oscillatorDefaults(), freq: 50 } };
    const zoomed: number[] = [];
    plotWave(from, to, 0, 100, TPS / 100, (_, value) => zoomed.push(value));
    assert.equal(Math.max(...zoomed), 1);
    assert.equal(Math.min(...zoomed), -1);
});

test('Reject extreme curve parameters before playback', () => {
    for (const patch of [{ freq: 1e308 }, { freq: TPS / 2 + 1 }, { scale: 1e308 }, { offset: -1e308 }]) {
        const x = { ...oscillatorDefaults(), ...patch };
        assert.throws(
            () => compile({ keys: [{ tick: TPS, transform: { position: { x: 1 }, curves: { position: { x } } } }] }),
            /Invalid oscillator/
        );
    }
    assert.throws(() => copyCurve({ mode: 'bezier', in: { weight: 0.3, slope: 1e308 } }), /Invalid curve handle/);
    assert.equal(copyCurve({ ...oscillatorDefaults(), freq: TPS / 2 }).mode, 'oscillator');
});

test('Bounce loses height per landing, preserves the baseline and supports reverse seeks', () => {
    rejectOscillator({ mode: 'oscillator', waveform: 'bounce', scale: 1, freq: 1 });
    const defaults = oscillatorDefaults('bounce');
    assert.deepEqual(defaults, { mode: 'oscillator', waveform: 'bounce', scale: 1, freq: 1, decay: 0.5 });
    const from = { tick: TPS, value: 1 };
    const at = (seconds: number, decay = 0.5, scale = 2) =>
        interpolate(
            from,
            {
                tick: 3 * TPS,
                value: 3,
                curve: copyCurve({ ...defaults, scale, freq: 2, decay })
            },
            (1 + seconds) * TPS
        );
    assert.equal(at(0), 1);
    assert.equal(at(0.25), 3.25);
    assert.equal(at(0.5), 1.5);
    assert.equal(at(1.25), 2.75);
    assert.equal(at(0.75), 2.75);
    assert.equal(at(0.75, 0), 3.75);
    assert.equal(at(0.25, 1), 3.25);
    assert.equal(at(0.75, 1), 1.75);
    assert.equal(at(0.75, 0.5, -2), 0.75);
    assert.equal(at(2), 3);
    for (const decay of [-1, 1.1, NaN, Infinity, undefined]) rejectOscillator({ ...defaults, decay });
    rejectOscillator({ ...defaults, seed: 0 });
    rejectOscillator({ ...defaults, offset: 0 });
    rejectOscillator({ ...oscillatorDefaults(), decay: 0.5 });
    const values: number[] = [];
    plotWave(from, { tick: 5 * TPS, value: 1, curve: defaults }, TPS, 4, TPS, (_, v) => values.push(v));
    assert.deepEqual(values, [1, 2, 1, 1.5, 1, 1.25, 1, 1.125]);
});

test('Oscillator envelope loops independently of frequency and offset, including Noise', () => {
    const envelope = { attack: 1, decay: 1, sustain: 1, sustainLevel: 0.5, release: 1 };
    const from = { tick: TPS, value: 2 };
    for (const shape of waveforms) {
        const plain = oscillatorDefaults(shape);
        plain.freq = 1.3;
        if (plain.waveform === 'bounce') {
            rejectOscillator({ ...plain, envelope });
            continue;
        }
        if (plain.waveform !== 'noise') plain.offset = 0.125;
        const curve = copyCurve({ ...plain, envelope });
        assert.deepEqual(curve, { ...plain, envelope });
        for (const [time, gain] of [
            [8.25, 0.25],
            [7.75, 0.125],
            [5.25, 0.875],
            [3.75, 0.125],
            [2.25, 0.5],
            [1.25, 0.875],
            [0.25, 0.25],
            [4, 0]
        ]) {
            const to = { tick: 10 * TPS, value: 11 };
            const tick = (1 + time) * TPS;
            const base = 2 + time;
            const displacement = interpolate(from, { ...to, curve: plain }, tick) - base;
            assert.ok(Math.abs(interpolate(from, { ...to, curve }, tick) - base - displacement * gain) < 1e-10);
        }
    }
    const square = oscillatorDefaults('square');
    const curve = copyCurve({ ...square, envelope });
    assert.equal(interpolate(from, { tick: 2.5 * TPS, value: 2, curve }, 1.25 * TPS), 2.25);
    assert.equal(interpolate(from, { tick: 2.5 * TPS, value: 2, curve }, 2 * TPS), 3);
    for (const bad of [
        { attack: -1 },
        { decay: Infinity },
        { sustain: -1 },
        { sustainLevel: 1.01 },
        { release: NaN },
        { extra: 0 }
    ]) {
        assert.throws(() => copyCurve({ ...square, envelope: { ...envelope, ...bad } }));
    }
    const values: number[] = [];
    plotWave(from, { tick: 5 * TPS, value: 2, curve }, TPS, 4, TPS, (_, v) => values.push(v));
    // Each pixel spans a full carrier cycle. Bound the gain over the entire pixel.
    assert.deepEqual(values, [1, 3, 1, 3, 1.5, 2.5, 1.5, 2.5]);
});

test('Zero-length stages skip immediately and a zero period mutes only the oscillator', () => {
    const from = { tick: 0, value: 1 };
    const envelope = { attack: 0, decay: 0, sustain: 0, sustainLevel: 0.75, release: 0 };
    const at = (seconds: number) =>
        interpolate(
            from,
            { tick: 4 * TPS, value: 5, curve: copyCurve({ ...oscillatorDefaults('square'), envelope }) },
            seconds * TPS
        );
    assert.equal(at(1.25), 2.25);
    envelope.sustain = 1;
    assert.equal(at(1.25), 3);
    assert.equal(at(1.75), 2);
    envelope.sustain = 0;
    envelope.release = 0.1;
    assert.equal(at(0.3), 2.05);
    assert.ok(Math.abs(at(0.35) - 1.725) < 1e-10);
});

test('Fast independent envelopes stay visible at both low and high carrier frequencies', () => {
    const from = { tick: 0, value: 0 };
    for (const freq of [1, 100]) {
        for (const attack of [0.005, 0.0005]) {
            const envelope = { attack, decay: 0, sustain: 0, sustainLevel: 1, release: attack };
            const curve = { ...oscillatorDefaults('square'), freq, envelope };
            const values: number[] = [];
            plotWave(from, { tick: TPS, value: 0, curve }, 0, 50, TPS / 50, (_, v) => values.push(v));
            assert.equal(values.length, 100);
            assert.ok(Math.max(...values) > 0.99 && Math.min(...values) < -0.99);
        }
    }
});

test('Bounce keeps the first peak finite when viewport rounding precedes the first key', () => {
    const curve = { ...oscillatorDefaults('bounce'), freq: 100, decay: 1 };
    const values: number[] = [];
    plotWave({ tick: 0, value: 0 }, { tick: TPS, value: 0, curve }, -9.1e-11, 50, TPS / 50, (_, v) => values.push(v));
    assert.ok(values.every(Number.isFinite));
    assert.deepEqual(values.slice(0, 4), [0, 1, 0, 0]);
});

test('Timeline upper bound includes exact edge keys and searches large tracks logarithmically', () => {
    assert.equal(upperBound([], 0), 0);
    let reads = 0;
    const keys = Array.from({ length: 10000 }, (_, i) => ({
        get tick() {
            reads++;
            return i * 10;
        }
    }));
    for (const [tick, expected] of [
        [-1, 0],
        [0, 1],
        [49999.5, 5000],
        [50000, 5001],
        [99990, 10000],
        [100000, 10000]
    ]) {
        reads = 0;
        assert.equal(upperBound(keys, tick), expected);
        assert.ok(reads <= 14);
    }
});
