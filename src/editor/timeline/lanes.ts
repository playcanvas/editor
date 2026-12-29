import { resolveMotions } from '../../timeline-runtime/playcanvas/motion';

import type { Instance } from './adapter';
import { graphOptions } from './anim-inspector';
import { graphReference } from './graph-reference';
import type { createControls } from './panel-controls';
import { checkSound } from './sound';
import { arrange } from './sound-strip';
import type { waveLoader } from './waveform';

interface LaneActions {
    readonly rows: Instance[];
    readonly endTick: number;
    readonly busy: boolean;
    readonly selecting: boolean;
    activate(index: number): void;
    bind(id: string): void;
    commitRows(rows: Instance[], index: number): void;
    attachClip(canvas: HTMLCanvasElement, index: number, bands?: boolean): void;
    attachSound(canvas: HTMLCanvasElement, index: number): void;
    invalidateSound(): void;
    refreshInspectors(): void;
    refresh(): void;
}

export function createLanes(
    controls: ReturnType<typeof createControls>,
    waves: ReturnType<typeof waveLoader>,
    actions: LaneActions
) {
    const api = editor.api.globals;
    const { panel, lanes, header, button, setTooltip, releaseTooltip } = controls;
    const { activate, bind, commitRows, attachClip, attachSound, refresh } = actions;
    const expanded = new Set<string>();
    const views: ReturnType<typeof createLane>[] = [];

    let cancelReorder: (() => void) | undefined;

    function attachReorder(label: HTMLButtonElement, from: number) {
        let suppressClick = false;
        label.addEventListener(
            'click',
            (event) => {
                if (suppressClick && event.detail) event.stopImmediatePropagation();
            },
            true
        );
        label.onpointerdown = (event) => {
            suppressClick = false;
            if (actions.busy || actions.selecting || actions.rows.length < 2 || event.button !== 0 || !event.isPrimary)
                return;
            const initial = actions.rows;
            const { pointerId, clientY } = event;
            let to = from;
            label.setPointerCapture(pointerId);
            const escape = (key: KeyboardEvent) => {
                if (key.key !== 'Escape') return;
                key.preventDefault();
                key.stopPropagation();
                finish();
            };
            const finish = () => {
                window.removeEventListener('keydown', escape, true);
                views[to]?.track.classList.remove('tl-before', 'tl-after');
                label.classList.remove('tl-moving');
                label.onpointermove = label.onpointerup = label.onlostpointercapture = null;
                if (label.hasPointerCapture(pointerId)) label.releasePointerCapture(pointerId);
                cancelReorder = undefined;
            };
            window.addEventListener('keydown', escape, true);
            cancelReorder = finish;
            label.onlostpointercapture = finish;
            label.onpointermove = (move) => {
                if (move.pointerId !== pointerId || (!suppressClick && Math.abs(move.clientY - clientY) < 4)) return;
                if (initial !== actions.rows || actions.busy) return finish();
                suppressClick = true;
                label.classList.add('tl-moving');
                const bounds = lanes.getBoundingClientRect();
                const top = bounds.top + header.offsetHeight;
                if (move.clientY < top) lanes.scrollTop -= top - move.clientY;
                if (move.clientY > bounds.bottom) lanes.scrollTop += move.clientY - bounds.bottom;
                const over = views.findIndex((view) => move.clientY < view.track.getBoundingClientRect().bottom);
                views[to].track.classList.remove('tl-before', 'tl-after');
                to = over < 0 ? actions.rows.length - 1 : over;
                if (to !== from) views[to].track.classList.add(to < from ? 'tl-before' : 'tl-after');
            };
            label.onpointerup = (up) => {
                if (up.pointerId !== pointerId) return;
                finish();
                if (to === from || initial !== actions.rows || actions.busy) return;
                const next = actions.rows.slice();
                next.splice(to, 0, ...next.splice(from, 1));
                commitRows(next, to);
            };
        };
    }

    function createLane(i: number) {
        const track = document.createElement('div');
        track.className = 'tl-track';
        const expand = button(track, '', () => {
            const id = actions.rows[i].target;
            if (expanded.has(id)) expanded.delete(id);
            else expanded.add(id);
            layout();
            refresh();
        });
        expand.className = 'tl-expand';
        expand.onpointerdown = (event) => event.preventDefault();
        expand.onmousedown = (event) => event.preventDefault();
        const binding = button(track, '', () => {
            activate(i);
            const entity = api.entities.get(actions.rows[i].target);
            if (entity) api.selection.set([entity], { history: false });
            else bind(editor.call('selector:items')[0]?.get('resource_id'));
        });
        binding.className = 'tl-binding';
        attachReorder(binding, i);
        const canvas = document.createElement('canvas');
        canvas.tabIndex = 0;
        track.append(canvas);
        lanes.append(track);
        attachClip(canvas, i);
        const label = document.createElement('span');
        label.className = 'tl-anim-label';
        label.textContent = 'Anim';
        const bands = document.createElement('canvas');
        bands.tabIndex = 0;
        bands.className = 'tl-bands';
        attachClip(bands, i, true);
        const soundLabel = document.createElement('span');
        soundLabel.className = 'tl-anim-label';
        soundLabel.textContent = 'Sound';
        const sounds = document.createElement('canvas');
        sounds.tabIndex = 0;
        sounds.className = 'tl-sounds';
        attachSound(sounds, i);
        let watched: ReturnType<typeof api.entities.get> = null;
        let events: { unbind(): void }[] = [];
        let initial: string | undefined;
        function layout() {
            const row = actions.rows[i];
            const entity = api.entities.get(row.target);
            if (entity !== watched) {
                events.forEach((e) => e.unbind());
                watched = entity;
                const changed = (path: string) => {
                    if (!/^components\.(anim|sound)(\.|$)/.test(path)) return;
                    if (path.startsWith('components.sound')) {
                        actions.invalidateSound();
                    }
                    queueMicrotask(() => {
                        if (!track.isConnected || watched !== entity) return;
                        layout();
                        actions.refreshInspectors();
                        refresh();
                    });
                };
                events = entity ? [entity.observer.on('*:set', changed), entity.observer.on('*:unset', changed)] : [];
            }
            const name = String(entity?.get('name') ?? row.target);
            const hasAnim = !!entity?.get('components.anim');
            const hasSound = !!entity?.get('components.sound') || row.doc.keys.some((k) => k.sound);
            expand.hidden = !hasAnim && !hasSound;
            const open = !expand.hidden && expanded.has(row.target);
            expand.textContent = open ? '▼' : '▶';
            expand.setAttribute('aria-expanded', String(open));
            expand.setAttribute('aria-label', (hasAnim ? 'Animation tracks for ' : 'Sound tracks for ') + name);
            sounds.setAttribute('aria-label', name + ' sound clips');
            bands.setAttribute('aria-label', name + ' animation clips');
            track.classList.toggle('tl-expanded', open);
            track.classList.toggle('tl-has-anim', open && hasAnim);
            track.classList.toggle('tl-has-sound', open && hasSound);
            if (open && hasAnim && !bands.parentElement) {
                track.insertBefore(label, soundLabel.parentElement ? soundLabel : null);
                track.insertBefore(bands, soundLabel.parentElement ? soundLabel : null);
            }
            if (open && hasSound) {
                if (!sounds.parentElement) track.append(soundLabel, sounds);
                track.style.setProperty('--sound-height', arrange(row.doc).height + 'px');
                for (const key of row.doc.keys)
                    if (key.sound && !panel.collapsed) waves.watch(entity?.viewportEntity, key.sound.slot);
            } else {
                if (document.activeElement === sounds) canvas.focus({ preventScroll: true });
                soundLabel.remove();
                sounds.remove();
            }
            if (!open || !hasAnim) {
                if (document.activeElement === bands) canvas.focus({ preventScroll: true });
                label.remove();
                bands.remove();
            }
            initial = graphOptions(entity?.viewportEntity, graphReference(entity))?.initial?.name;
            let warning = '';
            if (row.doc.keys.some((key) => key.anim)) {
                try {
                    if (!entity?.viewportEntity) throw Error('Missing Anim target');
                    resolveMotions(entity.viewportEntity, row.doc, actions.endTick, graphReference(entity));
                    if (row.doc.keys.some((key) => key.anim && key.tick >= actions.endTick))
                        warning = 'Key starts at or after Timeline End';
                } catch (error) {
                    warning = String(error);
                }
            }
            if (hasSound && entity) {
                try {
                    checkSound(entity, entity.viewportEntity, row.doc);
                } catch (error) {
                    warning ||= String(error);
                }
            }
            track.classList.toggle('tl-warning', !!warning);
            setTooltip(
                binding,
                warning ||
                    (entity
                        ? name + ' — select entity, drag to reorder or drop to rebind'
                        : 'Drop or click to bind the Hierarchy selection')
            );
        }
        const drop = editor.call('drop:target', {
            ref: track,
            type: 'entity',
            filter: (type: string) => {
                if (panel.collapsed || type !== 'entity') return false;
                const area = lanes.getBoundingClientRect();
                const bounds = track.getBoundingClientRect();
                return bounds.top >= area.top + header.offsetHeight - 1 && bounds.bottom <= area.bottom + 1;
            },
            drop: (_type: string, data: { resource_id: string }) => {
                activate(i);
                bind(data.resource_id);
            }
        });
        return {
            track,
            binding,
            canvas,
            bands,
            sounds,
            layout,
            get initial() {
                return initial;
            },
            dispose() {
                events.forEach((e) => e.unbind());
                releaseTooltip(binding);
                cancelReorder?.();
                drop.destroy();
                track.remove();
            }
        };
    }

    return { views, expanded, createLane, cancelReorder: () => cancelReorder?.() };
}
