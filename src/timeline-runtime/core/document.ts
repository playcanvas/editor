export * from './timeline.ts';
import { TPS, compile, playbackSettings } from './timeline.ts';
import type { PlaybackSettings, PositionTimeline } from './timeline.ts';

export const timelineSchema = { schemaType: 'timeline', schemaVersion: 1 } as const;

export type TimelineDocument = PlaybackSettings &
    typeof timelineSchema & {
        ownerGuid: string;
        ticksPerSecond: typeof TPS;
        startTick: number;
        endTick: number;
        instances: (PositionTimeline & {
            targetGuid: string;
            name?: string;
            rotationBase?: { x: number; y: number; z: number };
        })[];
    };

export function parseDocument(input: unknown): TimelineDocument {
    const data = input as TimelineDocument;
    if (
        data?.schemaType !== timelineSchema.schemaType ||
        data.schemaVersion !== timelineSchema.schemaVersion ||
        data.ticksPerSecond !== TPS ||
        Object.keys(data).some(
            (k) =>
                ![
                    'schemaType',
                    'schemaVersion',
                    'ownerGuid',
                    'ticksPerSecond',
                    'startTick',
                    'endTick',
                    'fps',
                    'loop',
                    'instances'
                ].includes(k)
        ) ||
        typeof data.ownerGuid !== 'string' ||
        !data.ownerGuid ||
        !Array.isArray(data.instances)
    )
        throw Error('Invalid Timeline document');
    const seen = new Set<string>();
    const instances = data.instances.map((item) => {
        if (!item || typeof item.targetGuid !== 'string' || !item.targetGuid || seen.has(item.targetGuid)) {
            throw Error('Invalid or duplicate instance target');
        }
        if (Object.keys(item).some((k) => !['targetGuid', 'name', 'rotationBase', 'keys'].includes(k)))
            throw Error('Invalid Timeline instance');
        seen.add(item.targetGuid);
        if (item.name !== undefined && (typeof item.name !== 'string' || item.name.length > 100))
            throw Error('Invalid track name');
        const base = item.rotationBase;
        if (
            base !== undefined &&
            (!base || Object.keys(base).length !== 3 || ![base.x, base.y, base.z].every(Number.isFinite))
        )
            throw Error('Invalid rotation base');
        const track = compile(item);
        if (track.keys.some((key) => key.sound && key.tick >= data.endTick))
            throw Error('Sound starts at or after Timeline End');
        return {
            targetGuid: item.targetGuid,
            ...(item.name ? { name: item.name } : {}),
            ...(base ? { rotationBase: { x: base.x, y: base.y, z: base.z } } : {}),
            ...track
        };
    });
    const { startTick, endTick } = data;
    if (!Number.isSafeInteger(startTick) || startTick < 0 || !Number.isSafeInteger(endTick) || endTick <= startTick)
        throw Error('Invalid playback range');
    return {
        ...timelineSchema,
        ownerGuid: data.ownerGuid,
        startTick,
        endTick,
        ...playbackSettings(data),
        ticksPerSecond: TPS,
        instances
    };
}
