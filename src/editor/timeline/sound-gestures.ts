import type { Instance } from './adapter';
import { isClick } from './key-selection';
import { patchSounds, shifted, validateEdit } from './sound-edit';
import type { Change, SoundRef } from './sound-edit';
import { arrange, laneHeight } from './sound-strip';
import { hit } from './strip';
import type { TimeView } from './strip';

export type SoundPick = SoundRef & { row: number };

interface SoundActions {
    readonly rows: Instance[];
    readonly axis: TimeView;
    readonly fps: number;
    readonly startTick: number;
    readonly endTick: number;
    readonly busy: boolean;
    readonly dirty: boolean;
    readonly picked: SoundPick[];
    activate(index: number, keep?: boolean): void;
    abortPending(): void;
    seek(tick: number): void;
    chooseSounds(list: SoundPick[]): void;
    commitSounds(rows: Instance[], list: SoundPick[]): void;
    addSound(index: number, tick: number, x: number, y: number): void;
    jumpToInspector(): void;
    refresh(): void;
}

export function soundGestures(status: HTMLOutputElement, actions: SoundActions) {
    const api = editor.api.globals;
    const { activate, seek, chooseSounds, commitSounds, addSound, jumpToInspector, refresh } = actions;
    let soundDraft: Instance[] | undefined;
    let soundCancel: (() => void) | undefined;

    function soundChanges(items: { row: number; change: Change }[]) {
        const groups = new Map<number, Change[]>();
        for (const { row, change } of items) {
            if (!groups.has(row)) groups.set(row, []);
            groups.get(row)!.push(change);
        }
        return actions.rows.map((row, i) => {
            const changes = groups.get(i);
            if (!changes) return row;
            const entity = api.entities.get(row.target)?.viewportEntity;
            const next = patchSounds(row.doc, changes, actions.endTick, (name) => !!entity?.sound?.slot(name)?.overlap);
            for (const { to, from } of changes) {
                if (!to) continue;
                const old = row.doc.keys.find((k) => k.tick === from?.tick)?.sound;
                if (!old || old !== to.clip) validateEdit(entity, to.clip, old);
            }
            return { ...row, doc: next };
        });
    }

    function attachSound(canvas: HTMLCanvasElement, i: number) {
        type Gesture = {
            pointer: number;
            click: boolean;
            x: number;
            y: number;
            origin: number;
            mode: 'move' | 'left' | 'right';
            source: Instance[];
            list: SoundPick[];
            result?: SoundPick[];
        };
        let gesture: Gesture | undefined;
        function locate(event: MouseEvent) {
            const row = actions.rows[i].doc;
            const point = hit(canvas, event, row, actions.axis, actions.fps, actions.startTick);
            const lane = Math.floor((event.clientY - canvas.getBoundingClientRect().top) / laneHeight);
            const scale = (canvas.clientWidth - 24) / actions.axis.span;
            const band = arrange(row).bands.find(
                (b) =>
                    b.lane === lane &&
                    point.raw >= b.tick &&
                    (point.raw - b.tick) * scale < Math.max(2, b.clip.durationTick * scale)
            );
            const width = band ? band.clip.durationTick * scale : 0;
            const distance = band ? (point.raw - band.tick) * scale : 0;
            const edge = Math.min(6, width / 4);
            const mode = distance < edge ? 'left' : distance > width - edge ? 'right' : 'move';
            return { point, band, mode } as const;
        }
        function reset() {
            if (!gesture) return;
            if (soundDraft) status.textContent = actions.dirty ? 'Unsaved' : 'Saved';
            gesture = undefined;
            soundCancel = undefined;
            soundDraft = undefined;
            refresh();
        }
        canvas.ondblclick = (event) => {
            event.preventDefault();
            activate(i);
            const { point } = locate(event);
            addSound(i, point.tick, event.clientX, event.clientY);
        };
        canvas.onpointerdown = (event) => {
            if (event.button || !event.isPrimary || actions.busy) return;
            event.preventDefault();
            const { point, band, mode } = locate(event);
            const prior = actions.picked;
            actions.abortPending();
            activate(i, true);
            canvas.focus({ preventScroll: true });
            if (!band) {
                seek(point.tick);
                return;
            }
            const item = { row: i, tick: band.tick, slot: band.clip.slot };
            const rest = prior.filter((p) => p.row !== i || p.tick !== item.tick || p.slot !== item.slot);
            const exists = rest.length < prior.length;
            const additive = event.ctrlKey || event.metaKey;
            if (additive && exists) {
                chooseSounds(rest);
                return;
            }
            const list = [...(additive || (exists && mode === 'move') ? rest : []), item];
            chooseSounds(list);
            canvas.setPointerCapture(event.pointerId);
            const origin =
                mode === 'left' ? band.tick : mode === 'right' ? band.tick + band.clip.durationTick : point.tick;
            gesture = {
                pointer: event.pointerId,
                click: true,
                x: event.clientX,
                y: event.clientY,
                origin,
                mode,
                source: actions.rows,
                list
            };
            soundCancel = reset;
        };
        canvas.onpointermove = (event) => {
            const { point, band, mode } = locate(event);
            if (!gesture) {
                canvas.style.cursor = !band ? 'crosshair' : mode === 'move' ? 'grab' : 'ew-resize';
                return;
            }
            if (gesture.pointer !== event.pointerId) return;
            gesture.click &&= isClick(gesture, event);
            const delta = point.tick - gesture.origin;
            soundDraft = undefined;
            gesture.result = undefined;
            if (delta && Math.abs(event.clientX - gesture.x) >= 2) {
                try {
                    const changes = gesture.list.map((from) => {
                        const row = actions.rows[from.row];
                        const clip = row.doc.keys.find((k) => k.tick === from.tick)!.sound!;
                        const rate =
                            gesture!.mode === 'left'
                                ? validateEdit(api.entities.get(row.target)?.viewportEntity, clip, clip).rate
                                : 1;
                        const to = shifted(clip, from.tick, gesture!.mode, delta, rate);
                        if (gesture!.mode === 'move') to.clip = clip;
                        return { row: from.row, change: { from, to } };
                    });
                    soundDraft = soundChanges(changes);
                    gesture.result = changes.map(({ row, change }) => ({
                        row,
                        tick: change.to.tick,
                        slot: change.to.clip.slot
                    }));
                    status.textContent = actions.dirty ? 'Unsaved' : 'Saved';
                } catch (error) {
                    status.textContent = String(error);
                }
            }
            refresh();
        };
        canvas.onpointerup = (event) => {
            if (!gesture || event.pointerId !== gesture.pointer) return;
            const state = soundDraft;
            const click = gesture.click && isClick(gesture, event);
            const { source, result } = gesture;
            reset();
            if (source === actions.rows && state && result) commitSounds(state, result);
            else if (click) jumpToInspector();
        };
        canvas.onpointercancel = canvas.onlostpointercapture = reset;
        canvas.onkeydown = (event) => {
            if (event.key !== 'Delete' && event.key !== 'Escape') return;
            event.stopPropagation();
            event.preventDefault();
            if (event.key === 'Escape') {
                if (gesture) reset();
                else chooseSounds([]);
            } else if (!gesture && actions.picked.length && !actions.busy) {
                commitSounds(soundChanges(actions.picked.map((from) => ({ row: from.row, change: { from } }))), []);
            }
        };
    }

    return {
        attachSound,
        soundChanges,
        get draft() {
            return soundDraft;
        },
        get active() {
            return !!soundCancel;
        },
        cancel() {
            soundCancel?.();
        }
    };
}
