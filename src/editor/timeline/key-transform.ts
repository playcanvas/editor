import type { Entity } from 'playcanvas';

import type { Key } from '../../timeline-runtime/core/timeline';
import { continuousEuler } from '../viewport/gizmo/continuous-euler';

// Read only the component being manipulated. Round-tripping all three transforms
// would rewrite untouched Euler angles and introduce floating point noise.
export function keyTransform(entity: Entity, kind: 'position' | 'rotation' | 'scale', key: Key) {
    const read = () =>
        kind === 'position'
            ? entity.getLocalPosition()
            : kind === 'scale'
              ? entity.getLocalScale()
              : entity.getLocalEulerAngles();
    const initial = read().clone();
    const rotation = entity.getLocalRotation().clone();
    const axes = ['x', 'y', 'z'] as const;
    const origin = axes.map((axis) => key.transform?.[kind]?.[axis] ?? initial[axis]);
    let last = origin;
    function sample(): Key {
        const vector = read().toArray();
        last = kind === 'rotation' ? continuousEuler(vector, last) : vector;
        const next = { ...key.transform?.[kind] };
        let changed = false;
        for (const [i, axis] of axes.entries()) {
            const value = last[i];
            if (!Number.isFinite(value) || Math.abs(value - origin[i]) < 1e-6) continue;
            next[axis] = value;
            changed = true;
        }
        return changed ? { ...key, transform: { ...key.transform, [kind]: next } } : key;
    }
    function restore() {
        if (kind === 'position') entity.setLocalPosition(initial);
        else if (kind === 'scale') entity.setLocalScale(initial);
        else entity.setLocalRotation(rotation);
    }
    return { sample, restore };
}
