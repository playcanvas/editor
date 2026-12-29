import type { Entity } from 'playcanvas';

import type { SoundClip } from '../../timeline-runtime/core/sound.ts';
import { clipGain } from '../../timeline-runtime/core/sound.ts';
import { TPS } from '../../timeline-runtime/core/timeline.ts';
import type { PositionTimeline } from '../../timeline-runtime/core/timeline.ts';

import { describe } from './sound-edit';
import { surface } from './strip';
import type { TimeView } from './strip';
import { peaks } from './waveform';

export const laneHeight = 32;
type Band = { clip: SoundClip; tick: number; lane: number };
export function arrange(doc: PositionTimeline) {
    const ends: number[] = [];
    const bands: Band[] = [];
    for (const key of doc.keys)
        if (key.sound) {
            const clip = key.sound;
            const free = ends.findIndex((t) => t <= key.tick);
            const lane = free < 0 ? ends.length : free;
            ends[lane] = key.tick + clip.durationTick;
            bands.push({ clip, tick: key.tick, lane });
        }
    return { bands, height: Math.max(1, ends.length) * laneHeight };
}

export function drawSounds(
    canvas: HTMLCanvasElement,
    entity: Entity | undefined,
    doc: PositionTimeline,
    axis: TimeView,
    now: number,
    end: number,
    selected: (tick: number, slot: string) => boolean
) {
    const { bands, height } = arrange(doc);
    const track = canvas.parentElement!;
    if (track.style.getPropertyValue('--sound-height') !== height + 'px')
        track.style.setProperty('--sound-height', height + 'px');
    const s = surface(canvas, axis);
    if (!s) return;
    const { ctx, px, width, scale } = s;
    ctx.fillStyle = '#18272e';
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px sans-serif';
    if (!bands.length) {
        ctx.fillStyle = '#98adb5';
        ctx.fillText('Double-click to add sound', 12, 20);
    }
    for (const { clip, tick, lane } of bands) {
        const left = px(tick);
        const right = px(tick + clip.durationTick);
        if (left >= width || right < 0) continue;
        const x = Math.max(0, left),
            w = Math.max(2, Math.min(width, right) - x);
        const y = lane * laneHeight + 2;
        const on = selected(tick, clip.slot);
        let info;
        try {
            info = describe(entity, clip, tick);
        } catch {
            /* Keep invalid clips selectable for repair. */
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, 28);
        ctx.clip();
        ctx.fillStyle = info ? (on ? '#137b76' : '#205653') : '#634535';
        ctx.fillRect(x, y, w, 28);
        if (info) {
            const { buffer, rate, loop, length, a } = info;
            const samples = (buffer.sampleRate * rate) / (scale * TPS);
            const { data, step, peak } = peaks(buffer, samples);
            const offset = clip.clipInTick ?? 0;
            let previous = 0;
            for (let p = Math.ceil(x); p < x + w; p++) {
                const t = (p - left) / scale;
                const pos = offset + t * rate;
                if (!loop && pos >= length) {
                    ctx.fillStyle = '#23363b';
                    ctx.fillRect(p, y, x + w - p, 28);
                    break;
                }
                const lap = Math.floor(pos / length);
                if (lap !== previous && (length * scale) / rate > 4) {
                    ctx.fillStyle = '#9be6c8';
                    ctx.fillRect(p, y, 1, 28);
                }
                previous = lap;
                const from = (a + (pos % length) / TPS) * buffer.sampleRate;
                const until = Math.min(buffer.length, from + samples, info.b * buffer.sampleRate);
                let lo = 0,
                    hi = 0;
                if (samples < 64) {
                    for (let c = 0; c < buffer.numberOfChannels; c++) {
                        const pcm = buffer.getChannelData(c);
                        for (let i = Math.floor(from); i < until; i++) {
                            lo = Math.min(lo, pcm[i]);
                            hi = Math.max(hi, pcm[i]);
                        }
                    }
                } else {
                    for (let i = Math.floor(from / step) * 2; i < data.length && (i * step) / 2 < until; i += 2) {
                        lo = Math.min(lo, data[i]);
                        hi = Math.max(hi, data[i + 1]);
                    }
                }
                const gain = clipGain(clip, t);
                ctx.fillStyle = '#77cbbc';
                const height = (8 * gain) / peak;
                ctx.fillRect(p, Math.floor(y + 19 - hi * height), 1, Math.max(1, Math.ceil((hi - lo) * height)));
                if (clip.fadeInTick || clip.fadeOutTick) {
                    ctx.fillStyle = '#ffcf85';
                    ctx.fillRect(p, y + 26 - 13 * gain, 1, 1.5);
                }
            }
        }
        ctx.fillStyle = '#0005';
        ctx.fillRect(Math.max(x, px(end)), y, w, 28);
        ctx.fillStyle = '#fff';
        ctx.fillText(clip.slot + (info ? '' : ' · unavailable'), x + 6, y + 11);
        ctx.fillStyle = on ? '#fff' : '#91ded3';
        ctx.fillRect(left, y, 3, 28);
        ctx.fillRect(right - 3, y, 3, 28);
        ctx.strokeStyle = on ? '#ffc278' : '#52998e';
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 27);
        ctx.restore();
    }
    ctx.fillStyle = '#ffba67';
    ctx.fillRect(px(now), 0, 1, height);
}
