import type { Entity } from 'playcanvas';

import { validateOverlap } from '../../timeline-runtime/core/sound.ts';
import type { PositionTimeline } from '../../timeline-runtime/core/timeline.ts';

// Observer slots are indexed by number. The engine silently collapses duplicate names.
export function checkSound(
    target: { get(path: string): unknown },
    entity: Entity | null | undefined,
    doc: PositionTimeline,
    assetType?: (id: number) => unknown
) {
    if (!doc.keys.some((key) => key.sound)) return;
    const slots = Object.values(
        (target.get('components.sound.slots') ?? {}) as Record<string, { name: string; asset: number }>
    );
    validateOverlap(doc.keys, (name) => !!entity?.sound?.slot(name)?.overlap);
    for (const key of doc.keys) {
        if (key.sound) {
            const clip = key.sound;
            const label = entity?.path + ' / ' + clip.slot + ' at tick ' + key.tick;
            const matches = slots.filter((slot) => slot.name === clip.slot);
            const slot = entity?.sound?.slot(clip.slot);
            if (
                matches.length !== 1 ||
                !slot ||
                !slot.asset ||
                matches[0]!.asset !== slot.asset ||
                (assetType && assetType(slot.asset) !== 'audio')
            )
                throw Error('Check Sound slot and audio assignment: ' + label);
            if (slot.autoPlay) throw Error('Turn off Auto Play: ' + label);
            if (entity?.sound?.positional && clip.pan !== undefined) throw Error('Remove pan for 3D Sound: ' + label);
        }
    }
}
