import { controls, resolveHandle } from '../../../timeline-runtime/core/interpolation';
import type { Sample } from '../../../timeline-runtime/core/interpolation';
import { TPS, upperBound } from '../../../timeline-runtime/core/timeline';

import { graphGrid, gridLabel } from './grid';
import { plotWave } from './wave';

type Point = { x: number; y: number };
type Marker = Point & ({ tick: number; label: string } | { arm: ReturnType<typeof arm> });
export type Plot = {
    samples: Sample[];
    selection: Set<number>;
    a?: Sample;
    b?: Sample;
    before?: Sample;
    after?: Sample;
    end: number;
    color: string;
    degrees: boolean;
};

function editableOut(point: Sample) {
    return point.curve?.mode === 'bezier' || (!point.curve?.mode && !!point.curve?.out);
}

// Outside the keyed range, use the visible interval as the handle's time reference.
function arm(plot: Plot, key: Sample, direction: 'in' | 'out') {
    const { a, b } = plot;
    const atA = key === a;
    const side = atA ? 'out' : 'in';
    const outer = direction !== side;
    const neighbor = atA ? plot.before : plot.after;
    const reference = outer && neighbor ? neighbor : atA ? b : (a ?? plot.after);
    const span = reference ? Math.abs(key.tick - reference.tick) : TPS;
    const secant = reference ? ((key.value - reference.value) * TPS) / (key.tick - reference.tick) : 0;
    const handle = resolveHandle(key.curve, direction, secant);
    return {
        direction,
        automatic: atA && !editableOut(key),
        side,
        outer,
        span,
        handle,
        sign: direction === 'out' ? 1 : -1,
        key
    } as const;
}

type Gesture = {
    start: PointerEvent;
    marker: Marker;
    ticks: Set<number>;
    lock?: 'x' | 'y';
};
type Actions = {
    playing: () => boolean;
    editable: () => boolean;
    select: (tick: number, ticks: Set<number>) => void;
    move: (points: Set<number>, anchor: number, dt: number, dv: number) => void;
    handle: (side: 'in' | 'out', weight: number, slope: number, outer: boolean) => void;
    oscillator: (event: MouseEvent) => void;
    menu: (side: 'in' | 'out', event: MouseEvent) => void;
    finish: (commit: boolean) => void;
};
export function graphCanvas(canvas: HTMLCanvasElement, actions: Actions) {
    const ctx = canvas.getContext('2d')!;
    let width = 0,
        height = 0,
        zoomX = 1,
        zoomY = 1,
        ox = 0,
        oy = 0,
        tick = 0;
    let plot: Plot;
    let markers: Marker[] = [];
    let pan: { id: number; x: number; y: number } | undefined;
    let drag: Gesture | undefined;

    const left = 40,
        top = 60;
    // Fixed CSS pixel scales. Only manual zoom changes the magnification.
    const sx = 50 / TPS,
        sy = 20;
    let grid = graphGrid(sx * TPS, sy);
    let middle = 0,
        center = 0;
    const x = (time: number) => ox + (time - middle) * sx * zoomX;
    const y = (value: number) => oy - (value - center) * sy * zoomY;
    const point = (sample: Sample, label: string) => ({
        x: x(sample.tick),
        y: y(sample.value),
        tick: sample.tick,
        label
    });
    const style = getComputedStyle(canvas);
    const font = style.fontSize + ' ' + style.fontFamily;
    function centerPlayhead() {
        middle = tick;
        ox = (left + width) / 2;
    }
    function draw() {
        markers = [];
        if (!plot || width <= left || height <= top) return;
        if (actions.playing()) centerPlayhead();
        const { a, b, color, degrees, samples } = plot;
        const arms: ReturnType<typeof arm>[] = [];
        if (b?.curve?.mode === 'bezier') {
            arms.push(arm(plot, b, 'in'), arm(plot, b, 'out'));
            if (a) {
                arms.push(arm(plot, a, 'out'));
                if (editableOut(a)) arms.push(arm(plot, a, 'in'));
            }
        }
        ctx.clearRect(0, 0, width, height);
        const line = (x0: number, y0: number, x1: number, y1: number, stroke: string) => {
            ctx.strokeStyle = stroke;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
        };
        ctx.font = font;
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#afc1c4';
        const { divisions } = grid;
        const axes = [grid.time, grid.value].map((step, index) => {
            const horizontal = index === 0;
            const factor = horizontal ? sx * TPS * zoomX : sy * zoomY;
            const start = horizontal ? (middle - ox / (sx * zoomX)) / TPS : center + (oy - height) / (sy * zoomY);
            const initial = Math.ceil(start / step);
            const count = Math.ceil((horizontal ? width : height) / (step * factor)) + 1;
            return { horizontal, step, initial, count };
        });
        for (const { horizontal, step, initial, count } of axes) {
            // Use the same world coordinates for major lines, ticks and labels.
            for (let i = -1; i < count; i++) {
                const value = (initial + i) * step;
                for (let part = 0; part < divisions; part++) {
                    const coordinate = value + (part * step) / divisions;
                    const major = part === 0;
                    ctx.lineWidth = major ? 2 : 1;
                    const color = major ? '#06101b' : '#0e1923';
                    if (horizontal) line(x(coordinate * TPS), 0, x(coordinate * TPS), height, color);
                    else line(0, y(coordinate), width, y(coordinate), color);
                }
            }
        }
        ctx.lineWidth = 1;
        for (const { horizontal, step, initial, count } of axes) {
            for (let i = 0; i < count; i++) {
                const value = (initial + i) * step;
                const text = gridLabel(value, step);
                const stroke = value === 0 ? '#62767b' : '#38464b';
                if (horizontal) {
                    const px = x(value * TPS);
                    if (px < left) continue;
                    line(px, top - 4, px, top, stroke);
                    ctx.textAlign = 'center';
                    if (px < width - 18)
                        ctx.fillText(text + 's', px, top - 13, Math.min(86, step * sx * TPS * zoomX - 6));
                } else {
                    const py = y(value);
                    if (py < top) continue;
                    line(left - 4, py, left, py, stroke);
                    ctx.textAlign = 'right';
                    ctx.fillText(text + (degrees ? '°' : ''), left - 6, py, left - 9);
                }
            }
        }
        line(left, top, width, top, '#526166');
        line(left, top, left, height, '#526166');
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, width - left, height - top);
        ctx.clip();
        const cursor = x(tick);
        line(cursor, top, cursor, height, '#ff7c36');
        // Include markers touching either edge and the segments crossing the viewport.
        const at = (px: number) => middle + (px - ox) / (sx * zoomX);
        const first = upperBound(samples, at(left - 6));
        const endIndex = upperBound(samples, at(width + 6));
        for (let i = Math.max(1, first); i <= endIndex && i < samples.length; i++) {
            const from = samples[i - 1],
                to = samples[i];
            if (x(to.tick) < left || x(from.tick) > width) continue;
            const duration = to.tick - from.tick;
            ctx.beginPath();
            ctx.moveTo(x(from.tick), y(from.value));
            if (to.curve?.mode === 'oscillator') {
                // Limit sampling to the visible pixels, including at extreme zoom.
                const start = Math.max(left, x(from.tick));
                const end = Math.min(width, x(to.tick));
                const ticksPerPixel = 1 / (sx * zoomX);
                plotWave(from, to, middle + (start - ox) * ticksPerPixel, end - start, ticksPerPixel, (px, value) =>
                    ctx.lineTo(start + px, y(value))
                );
                ctx.lineTo(x(to.tick), y(to.value));
            } else if (to.curve?.mode === 'bezier') {
                const c = controls(from, to);
                ctx.bezierCurveTo(
                    x(from.tick + duration * c.x1),
                    y(c.y1),
                    x(from.tick + duration * c.x2),
                    y(c.y2),
                    x(to.tick),
                    y(to.value)
                );
            } else {
                if (to.curve?.mode === 'constant') ctx.lineTo(x(to.tick), y(from.value));
                ctx.lineTo(x(to.tick), y(to.value));
            }
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.lineWidth = 1;
        }
        for (const m of arms) {
            const delta = m.span * m.sign * m.handle.weight;
            const hx = x(m.key.tick + delta);
            const hy = y(m.key.value + (delta * m.handle.slope) / TPS);
            line(x(m.key.tick), y(m.key.value), hx, hy, '#9fb5bd');
            markers.push({ x: hx, y: hy, arm: m });
        }
        for (let i = first; i < endIndex; i++) {
            const sample = samples[i];
            if (x(sample.tick) < left - 5 || x(sample.tick) > width + 5) continue;
            const label = sample.tick === b?.tick ? 'B' : sample.tick === a?.tick ? 'A' : sample.tick / TPS + 's';
            markers.push(point(sample, label));
        }
        for (const m of markers) {
            const key = 'tick' in m;
            const active = key && plot.selection.has(m.tick);
            ctx.beginPath();
            ctx.arc(m.x, m.y, key ? 5 : 3.5, 0, Math.PI * 2);
            ctx.fillStyle = key ? color : '#20292d';
            ctx.fill();
            ctx.strokeStyle = active ? '#ff9b49' : '#ecf2f3';
            ctx.lineWidth = active ? 3 : 1;
            ctx.stroke();
            if (key && (m.tick === a?.tick || m.tick === b?.tick)) {
                ctx.fillStyle = '#fff';
                ctx.textAlign = 'center';
                ctx.fillText(m.label, m.x, m.y - 15);
            }
        }
        ctx.restore();
    }
    function resize() {
        const ratio = window.devicePixelRatio;
        const w = canvas.clientWidth,
            h = canvas.clientHeight;
        if (width && height) {
            ox += (w - width) / 2;
            oy += (h - height) / 2;
        } else {
            ox = (left + w) / 2;
            oy = (top + h) / 2;
        }
        width = w;
        height = h;
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        draw();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    window.addEventListener('resize', resize);
    canvas.onwheel = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (pan || drag) return;
        const timeOnly = e.shiftKey && e.deltaY !== 0;
        if (!timeOnly && (e.ctrlKey || e.deltaX !== 0)) {
            const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width - left : 1;
            ox -= (e.ctrlKey && e.deltaY ? e.deltaY : e.deltaX) * unit;
        } else {
            const multiplier = Math.exp(-e.deltaY * (e.deltaMode ? 0.04 : 0.0015));
            const min = 1 / 4096;
            const max = 1024;
            const lower = min / (timeOnly ? zoomX : Math.min(zoomX, zoomY));
            const upper = max / (timeOnly ? zoomX : Math.max(zoomX, zoomY));
            const ratio = Math.min(upper, Math.max(lower, multiplier));
            ox = e.offsetX + (ox - e.offsetX) * ratio;
            zoomX *= ratio;
            if (!timeOnly) {
                oy = e.offsetY + (oy - e.offsetY) * ratio;
                zoomY *= ratio;
            }
            // Panning and redraws must preserve the last zoom's tick intervals.
            grid = graphGrid(sx * TPS * zoomX, sy * zoomY, grid);
        }
        draw();
    };

    function hit(e: MouseEvent) {
        if (e.offsetX < left || e.offsetY < top) return;
        // Short intervals can put a handle inside the point's hit radius.
        let nearest: Marker | undefined;
        let distance = 8;
        for (const marker of markers) {
            const d = Math.hypot(marker.x - e.offsetX, marker.y - e.offsetY);
            if (d <= distance) {
                distance = d;
                nearest = marker;
            }
        }
        return nearest;
    }
    canvas.oncontextmenu = (e) => {
        e.preventDefault();
        const marker = hit(e);
        if (drag || pan || !actions.editable() || !marker || !('tick' in marker)) return;
        if (plot.samples.find((s) => s.tick === marker.tick)?.curve?.mode === 'oscillator') {
            if (plot.end !== marker.tick) actions.select(marker.tick, new Set([marker.tick]));
            actions.oscillator(e);
            return;
        }
        if (plot.b?.curve?.mode !== 'bezier') return;
        if (marker.tick === plot.b.tick) actions.menu('in', e);
        else if (plot.a && marker.tick === plot.a.tick && editableOut(plot.a)) actions.menu('out', e);
    };
    canvas.onpointerdown = (e) => {
        if (pan || drag || !e.isPrimary) return;
        if (e.button === 0) {
            const marker = hit(e);
            if (!marker) {
                if (plot.selection.size > 1) actions.select(plot.end, new Set([plot.end]));
                return;
            }
            if (!actions.editable()) return;
            if ('arm' in marker && marker.arm.automatic) return;
            canvas.focus({ preventScroll: true });
            if ('tick' in marker) {
                const at = marker.tick;
                const additive = e.ctrlKey || e.metaKey;
                const ticks = new Set(plot.selection);
                if (additive && ticks.size > 1 && ticks.delete(at)) {
                    const active = ticks.has(plot.end) ? plot.end : [...ticks].at(-1)!;
                    actions.select(active, ticks);
                    return;
                }
                if (!additive && !ticks.has(at)) ticks.clear();
                ticks.add(at);
                if (at !== plot.end || tick !== at || ticks.size !== plot.selection.size) actions.select(at, ticks);
            }
            drag = { start: e, marker, ticks: plot.selection };
            canvas.setPointerCapture(e.pointerId);
            draw();
            return;
        }
        if (e.button !== 1) return;
        canvas.focus({ preventScroll: true });
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        pan = { id: e.pointerId, x: e.clientX - ox, y: e.clientY - oy };
        canvas.style.cursor = 'grabbing';
    };
    let frame = 0;
    let pending: PointerEvent | undefined;
    function flush() {
        frame = 0;
        const event = pending;
        pending = undefined;
        if (event && drag) move(event);
    }
    canvas.onpointermove = (e) => {
        if (!drag) return move(e);
        if (e.pointerId !== drag.start.pointerId) return;
        pending = e;
        if (!frame) frame = requestAnimationFrame(flush);
    };
    function move(e: PointerEvent) {
        if (drag) {
            const { start, marker } = drag;
            if (start.pointerId !== e.pointerId) return;
            let dx = e.clientX - start.clientX,
                dy = e.clientY - start.clientY;
            if ('tick' in marker) {
                if (start.shiftKey || e.shiftKey || drag.lock) {
                    if (!drag.lock && Math.max(Math.abs(dx), Math.abs(dy)) >= 2)
                        drag.lock = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
                    if (drag.lock === 'x') dy = 0;
                    else dx = 0;
                }
                actions.move(drag.ticks, marker.tick, dx / (sx * zoomX), -dy / (sy * zoomY));
            } else {
                const { side, outer, span, sign, handle: h } = marker.arm;
                const weight = Math.min(0.5, Math.max(1e-6, h.weight + (sign * dx) / (sx * zoomX * span)));
                actions.handle(
                    side,
                    weight,
                    (h.slope * h.weight - (sign * dy * TPS) / (sy * zoomY * span)) / weight,
                    outer
                );
            }
            return;
        }
        if (pan) {
            ox = e.clientX - pan.x;
            oy = e.clientY - pan.y;
            draw();
        } else {
            const marker = hit(e);
            canvas.title = marker ? ('arm' in marker ? marker.arm.direction : marker.label) : '';
            const movable = marker && ('tick' in marker || !marker.arm.automatic);
            canvas.style.cursor = movable && actions.editable() ? 'move' : 'crosshair';
        }
    }
    function end(commit = false) {
        if (!drag) return;
        if (frame) cancelAnimationFrame(frame);
        if (!commit) pending = undefined;
        flush();
        if (!drag) return;
        const id = drag.start.pointerId;
        drag = undefined;
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
        actions.finish(commit);
    }
    function release() {
        if (pan && canvas.hasPointerCapture(pan.id)) canvas.releasePointerCapture(pan.id);
        pan = undefined;
        canvas.style.cursor = '';
    }
    canvas.onpointerup = (e) => {
        end(e.button === 0);
        release();
    };
    const cancel = () => {
        end();
        release();
    };
    canvas.onpointercancel = canvas.onlostpointercapture = cancel;
    window.addEventListener('blur', cancel);
    return {
        cancel,
        get dragging() {
            return !!drag;
        },
        center(at: number) {
            tick = at;
            centerPlayhead();
            draw();
        },
        setTime(time: number) {
            tick = time;
            draw();
        },
        update(data: Plot, time: number) {
            if (!plot) {
                middle = time;
                // Center the values vertically without changing the grid scale.
                let low = Infinity,
                    high = -Infinity;
                for (const { value } of data.samples) {
                    low = Math.min(low, value);
                    high = Math.max(high, value);
                }
                if (data.samples.length) center = low / 2 + high / 2;
            }
            plot = data;
            tick = time;
            draw();
        },
        destroy() {
            cancel();
            window.removeEventListener('blur', cancel);
            observer.disconnect();
            window.removeEventListener('resize', resize);
        }
    };
}
