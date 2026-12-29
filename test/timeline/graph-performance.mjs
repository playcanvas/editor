import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { movePoints, tangent } from '../../src/editor/timeline/graph/edit.ts';
import { compile, evaluate, properties, TPS } from '../../src/timeline-runtime/core/timeline.ts';

// A deterministic full-range seek workload. Measure cold preparation separately.
const count = 10000;
const stride = TPS / 30;
for (const mode of ['linear', 'bezier']) {
    const keys = Array.from({ length: count }, (_, i) => {
        const vector = { x: i % 11, y: i % 23, z: i % 37 };
        const curve = { mode, in: { weight: 0.375, slope: 0 }, out: { weight: 0.125, slope: 0 } };
        const axes = { x: curve, y: curve, z: curve };
        const curves = mode === 'bezier' ? { curves: { position: axes, rotation: axes, scale: axes } } : {};
        return { tick: i * stride, transform: { position: vector, rotation: vector, scale: vector, ...curves } };
    });
    const start = performance.now();
    const doc = compile({ keys });
    const channels = properties(doc);
    const prepare = performance.now() - start;
    assert.equal(channels.length, 9);
    const timings = [];
    let checksum = 0;
    for (let batch = 0; batch < 21; batch++) {
        const before = performance.now();
        for (let i = 0; i < 1000; i++) {
            const tick = (((batch * 1000 + i) * 7919) % (count - 1)) * stride + (stride * 13) / 32;
            for (const channel of channels) checksum += evaluate(doc, tick, 0, channel);
        }
        if (batch) timings.push(performance.now() - before);
    }
    assert.ok(Number.isFinite(checksum) && checksum > 0);
    timings.sort((a, b) => a - b);
    console.log({
        mode,
        count,
        prepareMs: prepare,
        medianUsPerNineAxes: (timings[9] + timings[10]) / 2,
        p95UsPerNineAxes: timings[18]
    });

    // Measure draft construction separately from canvas painting and history.
    const b = doc.keys[count / 2];
    /** @type {import('../../src/editor/timeline/graph/edit.ts').Interval} */
    const interval = { keys: doc.keys, a: doc.keys[count / 2 - 1], b, channel: { group: 'position', axis: 'x' } };
    const selected = new Set([b.tick]);
    // Keep a full validating shift as a fixed input cost for before/after comparisons.
    const shift = (ticks, delta) => ({
        keys: compile({ keys: doc.keys.map((k) => (ticks.has(k.tick) ? { ...k, tick: k.tick + delta } : k)) }).keys,
        delta
    });
    for (const kind of ['vertical', 'diagonal', ...(mode === 'bezier' ? ['handle'] : [])]) {
        const times = [];
        for (let i = 1; i <= 12; i++) {
            const start = performance.now();
            const draft =
                kind === 'handle'
                    ? tangent(interval, 'in', { weight: 0.3, slope: i })
                    : movePoints(interval, selected, kind === 'vertical' ? 0 : i, i, shift);
            times.push(performance.now() - start);
            const key = draft.keys[count / 2];
            assert.equal(key.tick, b.tick + (kind === 'diagonal' ? i : 0));
            if (kind === 'handle') assert.equal(key.transform.curves.position.x.in.slope, i);
            else assert.equal(key.transform.position.x, b.transform.position.x + i);
        }
        times.sort((a, b) => a - b);
        console.log(mode, kind, 'median draft ms', (times[5] + times[6]) / 2);
    }
}
