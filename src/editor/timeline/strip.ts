import { frameAt, frameTick, range, TPS, upperBound } from '../../timeline-runtime/core/timeline';
import type { PositionTimeline } from '../../timeline-runtime/core/timeline';

const inset = 12;
export type TimeView = { left: number; span: number };

export function wheelView(view: TimeView, canvas: HTMLCanvasElement, event: WheelEvent): TimeView {
    const bounds = canvas.getBoundingClientRect();
    const width = Math.max(1, bounds.width - 2 * inset);
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
    const zoom = event.shiftKey && event.deltaY !== 0;
    const delta = (zoom || (event.ctrlKey && event.deltaY !== 0) ? event.deltaY : event.deltaX) * unit;
    const anchor = Math.max(0, Math.min(1, (event.clientX - bounds.left - inset) / width));
    // At tick precision even a small wheel step must be able to zoom back out.
    const scaled = Math.round(view.span * Math.exp(delta * 0.002));
    const span = zoom
        ? Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, scaled === view.span ? scaled + Math.sign(delta) : scaled))
        : view.span;
    const offset = zoom ? (view.span - span) * anchor : (view.span * delta) / width;
    const shift = Math.round(offset) || (zoom ? 0 : Math.sign(offset));
    const left = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER - span, view.left + shift));
    return { left, span };
}

// The ruler and every row use the same scale, including the gutter at both ends.
export function surface(canvas: HTMLCanvasElement, { left, span }: TimeView) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 32 || !height) return;
    const ratio = window.devicePixelRatio;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const scale = (width - 2 * inset) / span;
    const px = (t: number) => inset + scale * (t - left);
    const minStep = (span < TPS ? 80 : 55) / scale / TPS;
    const base = 10 ** Math.floor(Math.log10(minStep));
    const step = Math.max(1, Math.round(TPS * base * ([1, 2, 5, 10].find((n) => base * n >= minStep) ?? 10)));
    const first = Math.ceil(left / step) * step;
    return { ctx, width, height, scale, px, step, first };
}

function stamp(t: number) {
    return Number((t / TPS).toFixed(6)) + 's';
}
export function drawRuler(canvas: HTMLCanvasElement, axis: TimeView, tick: number): void {
    const view = surface(canvas, axis);
    if (!view) return;
    const { ctx, width, height, px, step, first } = view;
    ctx.fillStyle = '#1c262c';
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px system-ui';
    ctx.textAlign = 'center';
    for (let t = first; t <= axis.left + axis.span; t += step) {
        ctx.fillStyle = '#bdcbd0';
        const label = stamp(t);
        const half = ctx.measureText(label).width / 2;
        ctx.fillText(label, Math.max(half, Math.min(width - half, px(t))), 13);
        ctx.fillRect(px(t), height - 5, 1, 5);
    }
    ctx.fillStyle = '#ff9766';
    ctx.fillRect(px(tick) - 1, 0, 2, height);
    ctx.fillRect(px(tick) - 4, height - 6, 8, 6);
}

export function draw(
    canvas: HTMLCanvasElement,
    doc: PositionTimeline,
    tick: number,
    axis: TimeView,
    selected: boolean,
    selectedKeys?: ReadonlySet<number>
): void {
    const view = surface(canvas, axis);
    if (!view) return;
    const { ctx, width, height, step, px, scale, first } = view;
    ctx.fillStyle = selected ? '#2c404a' : '#222e34';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#47545a';
    for (let t = first; t <= axis.left + axis.span; t += step) ctx.fillRect(px(t), 0, 1, height);
    const { startTick, lengthTick } = range(doc);
    ctx.fillStyle = selected ? '#216986' : '#36556a';
    ctx.fillRect(px(startTick), 4, scale * lengthTick, height - 8);
    ctx.fillStyle = selected ? '#95dfed' : '#7199b2';
    ctx.fillRect(px(startTick), 4, scale * lengthTick, 2);
    ctx.fillStyle = '#ff9766';
    ctx.fillRect(px(tick) - 1, 0, 2, height);
    const end = upperBound(doc.keys, axis.left + axis.span);
    for (let i = upperBound(doc.keys, Math.ceil(axis.left) - 1); i < end; i++) {
        const key = doc.keys[i];
        ctx.save();
        ctx.translate(px(key.tick), height / 2);
        ctx.rotate(Math.PI / 4);
        const active = selectedKeys?.has(key.tick);
        const size = active ? 5 : 4;
        ctx.fillStyle = active ? '#ffbc6b' : '#f4f8fb';
        ctx.fillRect(-size, -size, 2 * size, 2 * size);
        ctx.strokeStyle = '#193340';
        ctx.strokeRect(-size, -size, 2 * size, 2 * size);
        ctx.restore();
    }
}

export function drawBands(
    canvas: HTMLCanvasElement,
    doc: PositionTimeline,
    axis: TimeView,
    tick: number,
    end: number,
    initial: string | undefined,
    selected?: ReadonlySet<number>
) {
    const view = surface(canvas, axis);
    if (!view) return;
    const { ctx, width, height, px } = view;
    ctx.fillStyle = '#1c262c';
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px system-ui';
    ctx.textBaseline = 'middle';
    function band(start: number, until: number, name: string, implicit = false) {
        const left = Math.max(0, px(start));
        const right = Math.min(width, px(until));
        if (right <= left) return;
        const active = !implicit && selected?.has(start);
        ctx.fillStyle = active ? '#ffbc6b' : implicit ? '#34444c' : '#236e70';
        ctx.fillRect(left, 2, Math.max(1, right - left - 1), height - 4);
        ctx.fillStyle = active ? '#19272e' : implicit ? '#abbec7' : '#ecffff';
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, 2, right - left, height - 4);
        ctx.clip();
        ctx.fillText(name, left + 6, height / 2);
        ctx.restore();
    }
    let until = end;
    for (let i = doc.keys.length - 1; i >= 0; i--) {
        const key = doc.keys[i];
        if (!key.anim || key.tick >= end) continue;
        band(key.tick, until, key.anim.state);
        until = key.tick;
    }
    if (initial && doc.keys.some((key) => key.anim)) band(0, until, initial, true);
    ctx.fillStyle = '#ff9766';
    ctx.fillRect(px(tick) - 1, 0, 2, height);
}

export function bandsInRect(
    canvas: HTMLCanvasElement,
    doc: PositionTimeline,
    box: DOMRect,
    axis: TimeView,
    end: number
) {
    const bounds = canvas.getBoundingClientRect();
    if (box.top >= bounds.bottom || box.bottom <= bounds.top) return [];
    const scale = (bounds.width - 2 * inset) / axis.span;
    const start = axis.left + (Math.max(box.left, bounds.left) - bounds.left - inset) / scale;
    const finish = axis.left + (Math.min(box.right, bounds.right) - bounds.left - inset) / scale;
    if (finish <= start) return [];
    const ticks: number[] = [];
    let until = end;
    for (let i = doc.keys.length - 1; i >= 0; i--) {
        const key = doc.keys[i];
        if (!key.anim || key.tick >= until) continue;
        if (until <= start) break;
        if (key.tick < finish) ticks.push(key.tick);
        until = key.tick;
    }
    return ticks;
}

export function keysInRect(canvas: HTMLCanvasElement, doc: PositionTimeline, box: DOMRect, axis: TimeView) {
    const bounds = canvas.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2;
    if (y < box.top || y > box.bottom) return [];
    const scale = (bounds.width - 2 * inset) / axis.span;
    return doc.keys
        .filter(({ tick }) => {
            if (tick < axis.left || tick > axis.left + axis.span) return false;
            const x = bounds.left + inset + scale * (tick - axis.left);
            return x >= box.left && x <= box.right;
        })
        .map((k) => k.tick);
}

export function hit(
    canvas: HTMLCanvasElement,
    event: MouseEvent,
    doc: PositionTimeline,
    axis: TimeView,
    fps: number,
    origin: number
) {
    const bounds = canvas.getBoundingClientRect();
    const raw = axis.left + ((event.clientX - bounds.left - inset) * axis.span) / Math.max(1, bounds.width - 2 * inset);
    const snapped = axis.span >= TPS ? origin + frameTick(frameAt(raw - origin, fps), fps) : Math.round(raw);
    const tick =
        raw <= axis.left
            ? axis.left
            : raw >= axis.left + axis.span
              ? axis.left + axis.span
              : Math.max(axis.left, Math.min(axis.left + axis.span, snapped));
    const { startTick, lengthTick } = range(doc);
    const clip = doc.keys.length > 0 && tick >= startTick && tick <= startTick + lengthTick;
    let key: number | undefined;
    if (Math.abs(event.clientY - bounds.top - bounds.height / 2) <= 8) {
        let nearest = (8 * axis.span) / (bounds.width - 2 * inset);
        for (const candidate of doc.keys) {
            if (candidate.tick < axis.left || candidate.tick > axis.left + axis.span) continue;
            const distance = Math.abs(candidate.tick - raw);
            if (distance <= nearest) {
                nearest = distance;
                key = candidate.tick;
            }
        }
    }
    return { tick, clip, key, raw };
}
