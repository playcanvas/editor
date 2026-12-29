import { validateOverlap } from '../../timeline-runtime/core/sound';
import { compile } from '../../timeline-runtime/core/timeline';

import type { Instance } from './adapter';
import { bandsInRect, keysInRect } from './strip';
import type { TimeView } from './strip';

export type Selection = Map<number, Set<number>>;

export function isClick(start: { x: number; y: number }, event: PointerEvent) {
    return Math.hypot(event.clientX - start.x, event.clientY - start.y) < 2;
}

export function selectInRect(
    rows: Instance[],
    views: { canvas: HTMLCanvasElement; bands: HTMLCanvasElement }[],
    area: DOMRect,
    axis: TimeView,
    endTick: number,
    prior?: Selection
) {
    const selection: Selection = new Map(prior);
    rows.forEach((row, i) => {
        const keys = keysInRect(views[i].canvas, row.doc, area, axis);
        if (views[i].bands.parentElement) keys.push(...bandsInRect(views[i].bands, row.doc, area, axis, endTick));
        if (keys.length) selection.set(i, new Set([...(selection.get(i) ?? []), ...keys]));
    });
    return selection;
}

export function moveSelection(
    rows: Instance[],
    endTick: number,
    original: Selection,
    delta: number,
    previewOnly = false
) {
    // Limit the common offset, preserving distances even at the timeline edges.
    for (const ticks of original.values()) {
        for (const t of ticks) delta = Math.max(-t, Math.min(Number.MAX_SAFE_INTEGER - t, delta));
    }
    const moved: Selection = new Map();
    const draft = rows.slice();
    for (const [i, ticks] of original) {
        const row = rows[i];
        const shifted = new Set([...ticks].map((t) => t + delta));
        if (row.doc.keys.some((k) => !ticks.has(k.tick) && shifted.has(k.tick))) return;
        const keys = row.doc.keys.map((k) => (ticks.has(k.tick) ? { ...k, tick: k.tick + delta } : k));
        if (keys.some((k) => k.sound && (k.tick >= endTick || !Number.isSafeInteger(k.tick + k.sound.durationTick))))
            return;
        try {
            keys.sort((a, b) => a.tick - b.tick);
            const next = previewOnly ? { keys } : compile({ ...row.doc, keys });
            validateOverlap(
                next.keys,
                (name) => !!editor.api.globals.entities.get(row.target)?.viewportEntity?.sound?.slot(name)?.overlap
            );
            draft[i] = { ...row, doc: next };
        } catch {
            return;
        }
        moved.set(i, shifted);
    }
    return { draft, moved, delta };
}
