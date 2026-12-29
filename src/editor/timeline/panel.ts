import { Container, Divider, Panel } from '@playcanvas/pcui';

import { config } from '@/editor/config';
import type { EntityObserver } from '@/editor-api';

import {
    compile,
    evaluate,
    frameAt,
    frameTick,
    moveKeys,
    playbackSettings,
    range,
    TPS,
    upperBound
} from '../../timeline-runtime/core/timeline';
import type { PlaybackSettings, PositionTimeline } from '../../timeline-runtime/core/timeline';
import { capture } from '../../timeline-runtime/playcanvas/binding';
import { load as loadAudio } from '../../timeline-runtime/playcanvas/load';
import type { EntityInspector } from '../inspector/entity';
import type { TransformEdit } from '../viewport/gizmo/transform-edit';

import {
    binding as getBinding,
    invalidTarget,
    loadTimeline,
    ownerHierarchy,
    previewAll,
    saveInstances
} from './adapter';
import type { Instance } from './adapter';
import { animInspector } from './anim-inspector';
import { createDraftStore, serializeRows } from './drafts';
import type { Edit as GraphEdit } from './graph/edit';
import { graphEditor } from './graph/view';
import { graphReference } from './graph-reference.ts';
import { transformInspector } from './key-inspector';
import { isClick, moveSelection, selectInRect } from './key-selection';
import type { Selection } from './key-selection';
import { keyTransform } from './key-transform';
import { createLanes } from './lanes';
import { trackOwnerAssets, watchOwner } from './owner';
import { createControls } from './panel-controls';
import { playbackInspector } from './playback-inspector';
import { describe, emptyKey, soundSource, validateEdit } from './sound-edit';
import { soundGestures } from './sound-gestures';
import type { SoundPick } from './sound-gestures';
import { slotPicker, soundInspector } from './sound-inspector';
import { drawSounds } from './sound-strip';
import { draw, drawBands, drawRuler, hit, wheelView } from './strip';
import type { TimeView } from './strip';
import { waveLoader } from './waveform';

function initial(): PositionTimeline {
    return { keys: [] };
}

function mount(): void {
    const api = editor.api.globals;
    const ownerAssets = trackOwnerAssets();
    const controls = createControls(refresh);
    const {
        panel,
        body,
        toolbar,
        lanes,
        header,
        title,
        name,
        ruler,
        fields,
        status,
        remember,
        hideTooltip,
        updateTooltip,
        setTooltip,
        button,
        number,
        setIcon,
        iconButton
    } = controls;

    let owner = '';
    const excludedTargets = () => ownerHierarchy(api.entities, owner || api.entities.root.get('resource_id'));
    let previewEnabled = true;
    const watcher = watchOwner((enabled) => {
        previewEnabled = enabled;
        if (enabled && session && !session.closed) {
            const excluded = excludedTargets();
            if (!rows.some((row) => excluded.has(row.target))) return;
            stop();
        }
        if (!previewEnabled) {
            if (session?.playing) tick = session.tick;
            stop();
            refresh();
        } else if (panel.collapsed) {
            resumePreview = true;
        } else {
            seek(tick, selection);
        }
    });
    panel.on('destroy', watcher.dispose);

    function bindOwner(id: string) {
        owner = id;
        previewEnabled = watcher.bind(id);
    }

    let rows: Instance[] = [];
    let index = 0;
    let doc = initial();
    let target = '';
    let tick = 0;
    let startTick = 0;
    let endTick = 6 * TPS;
    let settings = playbackSettings();
    let axis: TimeView = { left: startTick, span: endTick - startTick };
    function fitRange() {
        axis = { ...axis, left: startTick, span: endTick - startTick };
    }
    let session: ReturnType<typeof previewAll> | undefined;
    let generation = 0;
    let busy = false;
    const playback = playbackInspector((guid, next) => {
        if (busy || guid !== owner || !bindingUnchanged()) return;
        commitRows(rows, index, endTick, startTick, undefined, next);
    });
    panel.on('destroy', playback.destroy);
    function setBusy(value: boolean) {
        busy = value;
        body.inert = toolbar.inert = value;
        playback.sync(owner, settings, busy);
        keyPanel.enabled = !value;
        if (value) hideTooltip();
        if (graph.active) syncKey();
    }
    let dirty = false;
    let expected = '';
    let baseline = '';
    let connected = true;
    let resumePreview = false;
    const drafts = createDraftStore();
    let slot = crypto.randomUUID();
    function backup(clear = false) {
        if (!dirty && !clear) return;
        const draft = clear ? undefined : { owner, rows, index, startTick, endTick, settings, expected, baseline };
        if (!drafts.store(slot, draft) && dirty) status.textContent = 'Unsaved (memory only)';
    }
    window.addEventListener('beforeunload', (event) => {
        if (!dirty && !busy) return;
        backup();
        event.preventDefault();
        event.returnValue = true;
    });
    function writable() {
        if (!connected || !api.realtime.scenes.current) throw Error('Disconnected. Retry after reconnecting.');
        if (!editor.call('permissions:write')) throw Error('Write permission required.');
    }
    editor.on('realtime:disconnected', () => {
        connected = false;
        graph.close();
        if (busy) {
            generation++;
            setBusy(false);
            status.textContent = 'Disconnected. Draft retained.';
        }
        stop();
    });
    editor.on('realtime:authenticated', () => {
        connected = true;
    });

    let selection: Selection = new Map();
    let activeTick: number | undefined;
    let drag:
        | { click: boolean; x: number; y: number; origin: number; key?: number; original: Selection; draft: Instance[] }
        | undefined;
    const marquee = document.createElement('div');
    marquee.className = 'tl-marquee';
    let box: { x: number; y: number; prior: Selection; additive: boolean; pointer: number } | undefined;
    let animation = 0;
    const picker = slotPicker();
    let picked: SoundPick[] = [];
    let pendingSound: AbortController | undefined;
    let audition = false;
    const waves = waveLoader(() => {
        if (!panel.dom.isConnected || panel.collapsed) return;
        audioInspector.refresh();
        refresh();
    });
    panel.on('destroy', () => {
        waves.clear();
        picker.close();
        pendingSound?.abort();
    });

    const gestures = soundGestures(status, {
        get rows() {
            return rows;
        },
        get axis() {
            return axis;
        },
        get fps() {
            return settings.fps;
        },
        get startTick() {
            return startTick;
        },
        get endTick() {
            return endTick;
        },
        get busy() {
            return busy;
        },
        get dirty() {
            return dirty;
        },
        get picked() {
            return picked;
        },
        abortPending: () => pendingSound?.abort(),
        activate,
        seek,
        chooseSounds,
        commitSounds,
        addSound,
        jumpToInspector,
        refresh
    });
    const { attachSound, soundChanges } = gestures;

    let rename: { unbind(): void } | undefined;
    function updateTitle(): void {
        rename?.unbind();
        const entity = owner ? api.entities.get(owner) : null;
        const render = () => {
            name.textContent = entity?.get('name') ?? 'Timeline';
            setTooltip(title, name.textContent);
        };
        render();
        rename = entity?.observer.on('name:set', render);
    }
    function switchTimeline(id: string): void {
        if (id === owner) return;
        if (dirty && !window.confirm('Discard unsaved Timeline edits?')) return;
        void open(id);
    }
    editor.on('selector:change', (type, items) => {
        if (selection.size && (type !== 'entity' || items.length !== 1 || items[0].get('resource_id') !== target)) {
            selection.clear();
            refresh();
        }
        if (type !== 'entity' || items.length !== 1 || !getBinding(items[0])) return;
        if (!busy) switchTimeline(items[0].get('resource_id'));
    });

    const { views, expanded, createLane, cancelReorder } = createLanes(controls, waves, {
        get rows() {
            return rows;
        },
        get endTick() {
            return endTick;
        },
        get busy() {
            return busy;
        },
        get selecting() {
            return !!(drag || box);
        },
        activate,
        bind,
        commitRows,
        attachClip,
        attachSound,
        refresh,
        invalidateSound() {
            waves.clear();
            picker.close();
            pendingSound?.abort();
        },
        refreshInspectors() {
            audioInspector.refresh();
            animationInspector.refresh();
        }
    });

    function activate(i: number, keep = false): void {
        if (i === index) return;
        cancel();
        if (!keep) {
            selection = new Map();
        }
        index = i;
        selectRow();
        refresh();
    }

    function selectRow(): void {
        waves.clear();
        if (rows.length) ({ doc, target } = rows[index]);
        else {
            target = '';
            doc = initial();
        }
        while (views.length > rows.length) views.pop()!.dispose();
        while (views.length < rows.length) views.push(createLane(views.length));
        views.forEach(({ binding, canvas }, i) => {
            const entity = api.entities.get(rows[i].target);
            const name = entity
                ? rows[i].name || String(entity.get('name'))
                : rows[i].target
                  ? 'Missing target'
                  : 'Drop entity';
            binding.textContent = name;
            views[i].layout();
            binding.setAttribute('aria-pressed', String(i === index));
            canvas.setAttribute('aria-label', name + ' clip');
        });
        reveal();
    }

    function reveal(): void {
        if (panel.collapsed || !views[index]) return;
        const rect = views[index].track.getBoundingClientRect();
        const top = header.getBoundingClientRect().bottom;
        const bottom = lanes.getBoundingClientRect().bottom;
        if (rect.top < top) lanes.scrollTop += rect.top - top;
        else if (rect.bottom > bottom) lanes.scrollTop += rect.bottom - bottom;
    }

    const keyPanel = new Panel({
        headerText: 'TIMELINE',
        class: 'tl-key-inspector',
        collapsible: true,
        flex: true,
        hidden: true
    });
    panel.on('destroy', () => keyPanel.destroy());
    function selectTarget() {
        const entity = api.entities.get(target);
        if (entity && (api.selection.items.length !== 1 || !api.selection.items.includes(entity)))
            api.selection.set([entity], { history: false });
    }
    function jumpToInspector() {
        if (selection.size !== 1 || selection.get(index)?.size !== 1) return;
        graph.center(tick);
        scrollToKeyInspector();
    }
    function scrollToKeyInspector() {
        selectTarget();
        const guid = target;
        const selected = selection;
        // Component inspectors can add their rows during the first frame after selection.
        const align = () => {
            if (selection !== selected || keyEditor?.guid !== guid || keyPanel.hidden || panel.collapsed) return;
            const inspector = editor.call('layout.attributes');
            if (inspector.collapsed) return;
            keyPanel.collapsed = false;
            const viewport = inspector.content.dom;
            const element = keyPanel.dom;
            // Leave enough space below short keys to align the header with the viewport.
            element.style.marginBottom = Math.max(0, viewport.clientHeight - element.offsetHeight) + 'px';
            viewport.scrollTop += element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        };
        requestAnimationFrame(() => requestAnimationFrame(align));
    }

    function channel(name: string) {
        const section = new Container({ class: 'tl-' + name + '-inspector', flex: true, hidden: true });
        section.class.add('pcui-inspector');
        if (name !== 'transform') section.append(new Divider());
        keyPanel.append(section);
        return section;
    }
    let canWrite = true;
    const graph = graphEditor({
        playing: () => !!session?.playing,
        select(at, ticks) {
            picked = [];
            activeTick = at;
            seek(at, new Map([[index, ticks]]));
        },
        focusKeys(only) {
            if (only === undefined && !picked.length) return;
            picked = [];
            if (only !== undefined) selection = new Map([[index, new Set([only])]]);
            refresh();
        },
        closed: refresh,
        deleteSelected() {
            if (!busy && !drag && !box && selection.size) deleteKey.click();
        },
        editable: () =>
            !busy && !drag && !box && !session?.playing && connected && canWrite && editor.call('permissions:write'),
        snap(anchor, dt) {
            if (!dt) return 0;
            return startTick + frameTick(frameAt(anchor + dt - startTick, settings.fps), settings.fps) - anchor;
        },
        shift(ticks, delta) {
            const result = moveSelection(rows, endTick, new Map([[index, ticks]]), delta, true);
            if (result) return { keys: result.draft[index].doc.keys, delta: result.delta };
        },
        preview(draft) {
            if (!keyEditor || !views[index]) return;
            const next =
                draft?.keys.find((k) => k.tick === draft.tick) ?? doc.keys.find((k) => k.tick === keyEditor?.tick);
            if (next) keyEditor.update(next);
            drawRows(draft);
        },
        commit(source, from, edit) {
            if (
                doc.keys !== source ||
                !selection.get(index)?.has(from) ||
                JSON.stringify(edit.keys) === JSON.stringify(source)
            )
                return;
            const updated = compile({ keys: edit.keys });
            const state = rows.map((r, i) => (i === index ? { ...r, doc: updated } : r));
            commitRows(state, index, endTick, startTick, from, settings, edit.tick);
        }
    });
    editor.on('permissions:writeState', (value: boolean) => {
        canWrite = value;
        syncKey();
    });
    panel.on('destroy', graph.close);
    const transforms = transformInspector(channel('transform'), (button) => {
        graph.open(button, target);
        syncKey();
    });
    const animSection = channel('anim');
    const soundSection = channel('sound');
    let keyEditor: ReturnType<typeof transforms.link>;
    let cancelTransform: (() => void) | undefined;
    editor.on(
        'gizmo:transform:begin',
        (
            observer: EntityObserver,
            kind: 'position' | 'rotation' | 'scale',
            cancelDrag: () => void,
            take: (edit: TransformEdit) => void
        ) => {
            const active = keyEditor;
            if (!previewEnabled || !active || active.guid !== observer.get('resource_id') || panel.collapsed) return;
            const key = doc.keys.find((k) => k.tick === active.tick);
            if (!key?.transform || !selection.get(index)?.has(key.tick)) return;
            const original = doc;
            const preview = session;
            const transform = keyTransform(observer.entity, kind, key);
            cancelTransform = cancelDrag;
            take({
                move() {
                    if (keyEditor !== active || doc !== original || busy || preview?.closed) {
                        cancelDrag();
                        return;
                    }
                    active.update(transform.sample());
                    editor.call('viewport:render');
                },
                finish(cancelled) {
                    cancelTransform = undefined;
                    if (preview?.closed) return;
                    const result = transform.sample();
                    // Restore even unkeyed axes before the next preview captures its baseline.
                    transform.restore();
                    active.update(key);
                    if (cancelled || busy || doc !== original || keyEditor !== active || result === key) return;
                    active.edit(result);
                }
            });
        }
    );
    function soundError(error: unknown) {
        status.textContent = String(error);
        audioInspector.refresh(String(error));
    }

    function chooseSounds(list: SoundPick[]) {
        const selected: Selection = new Map();
        for (const p of list) {
            if (!selected.has(p.row)) selected.set(p.row, new Set());
            selected.get(p.row)!.add(p.tick);
        }
        picked = list;
        if (list.length) selectTarget();
        seek(list.at(-1)?.tick ?? tick, selected);
    }

    function commitSounds(state: Instance[], list: SoundPick[]) {
        commitRows(state, index, endTick, startTick, list.length === 1 ? list[0].tick : undefined);
        chooseSounds(list);
    }

    function addSound(i: number, at: number, x: number, y: number, initial?: string) {
        if (busy || at >= endTick) {
            status.textContent = 'Choose a time before End.';
            return;
        }
        const row = rows[i];
        const observer = api.entities.get(row.target);
        const entity = observer?.viewportEntity;
        if (!observer || !entity) return;
        const insert = async (name: string) => {
            pendingSound?.abort();
            const attempt = (pendingSound = new AbortController());
            try {
                const src = soundSource(entity, name);
                if (!src) throw Error('Assign audio in the Sound component.');
                if (!src.buffer) {
                    status.textContent = 'Loading audio…';
                    await loadAudio(src.asset, entity, attempt.signal, src.registry);
                }
                if (attempt.signal.aborted || rows[i] !== row || busy || index !== i || panel.collapsed) return;
                const clip = { slot: name, durationTick: 1 };
                clip.durationTick = validateEdit(entity, clip).natural;
                const state = soundChanges([{ row: i, change: { to: { tick: at, clip } } }]);
                commitSounds(state, [{ row: i, tick: at, slot: name }]);
                views[i].sounds.focus({ preventScroll: true });
            } catch (error) {
                if (!attempt.signal.aborted) soundError(error);
            }
        };
        if (initial) void insert(initial);
        else
            picker.open(
                x,
                y,
                observer,
                entity,
                row.doc.keys.find((k) => k.tick === at),
                insert
            );
    }
    const audioInspector = soundInspector(
        soundSection,
        (key, name) => addSound(index, key.tick, 0, 0, name),
        (key, clip, value) => {
            if (busy || drag || box || gestures.active || !doc.keys.includes(key)) return;
            const from = { tick: key.tick, slot: clip.slot };
            const original = rows[index];
            const apply = () => {
                if (
                    busy ||
                    rows[index] !== original ||
                    !doc.keys.includes(key) ||
                    panel.collapsed ||
                    !selection.get(index)?.has(key.tick)
                )
                    return;
                if (value && value.slot !== clip.slot) {
                    const entity = api.entities.get(target)?.viewportEntity;
                    const next = describe(entity, value);
                    if (next && !next.loop && value.durationTick > next.natural) {
                        value = { ...value, durationTick: next.natural };
                    }
                }
                const change = { from, to: value && { tick: key.tick, clip: value } };
                const state = soundChanges([{ row: index, change }]);
                if (!value && state[index].doc.keys.some((k) => k.tick === key.tick)) {
                    picked = [];
                    commitRows(state, index, endTick, startTick, key.tick);
                } else {
                    commitSounds(state, value ? [{ row: index, tick: key.tick, slot: value.slot }] : []);
                }
            };
            try {
                const entity = api.entities.get(target)?.viewportEntity;
                const src = value && soundSource(entity, value.slot);
                if (entity && src && !src.buffer) {
                    pendingSound?.abort();
                    const attempt = (pendingSound = new AbortController());
                    loadAudio(src.asset, entity, attempt.signal, src.registry)
                        .then(() => {
                            if (!attempt.signal.aborted) apply();
                        })
                        .catch((error) => {
                            if (!attempt.signal.aborted) soundError(error);
                        });
                } else apply();
            } catch (error) {
                soundError(error);
            }
        }
    );

    const animationInspector = animInspector(animSection, (key, value) => {
        if (busy || drag || box || !selection.get(index)?.has(key.tick) || !doc.keys.includes(key)) return;
        const edited = { ...key };
        if (value) edited.anim = value;
        else delete edited.anim;
        const remove = emptyKey(edited);
        if (remove) commit(compile({ keys: doc.keys.filter((k) => k !== key) }));
        else keyEditor?.edit(edited);
    });
    function releaseKey(resetScroll = false) {
        if (resetScroll && keyEditor) editor.call('layout.attributes').content.dom.scrollTop = 0;
        keyPanel.hidden = true;
        keyPanel.dom.style.marginBottom = '';
        audioInspector.hide();
        animationInspector.hide();
        cancelTransform?.();
        const active = keyEditor;
        keyEditor = undefined;
        active?.release();
    }
    let inspectedGuid: string | undefined;
    function syncKey() {
        const ticks = selection.get(index);
        const keys = graph.active && drag?.key !== undefined ? drag.draft[index].doc.keys : doc.keys;
        const at = activeTick !== undefined && ticks?.has(activeTick) ? activeTick : ticks?.values().next().value;
        const candidate = at === undefined ? undefined : keys[upperBound(keys, at) - 1];
        const next =
            !panel.collapsed && selection.size === 1 && (ticks?.size === 1 || graph.active) && candidate?.tick === at
                ? candidate
                : undefined;
        activeTick = next?.tick;
        graph.sync(target, keys, target && api.entities.get(target) ? next : undefined, tick, ticks);
        if (
            keyEditor &&
            (!next || keyEditor.guid !== target || keyEditor.tick !== next.tick || !api.entities.get(target))
        )
            releaseKey(!next);
        if (!next || !target || inspectedGuid !== target || !api.entities.get(target)) return;
        const inspector = editor.call('attributes:entity.panelComponents') as EntityInspector;
        if (!inspector) return;
        if (!keyPanel.parent) inspector.append(keyPanel);
        keyPanel.hidden = false;
        const guid = target;
        if (keyEditor && !cancelTransform) keyEditor.update(next);
        keyEditor ??= transforms.link(
            guid,
            next,
            () => {
                const entity = api.entities.get(guid)!;
                const vector = (group: 'position' | 'rotation' | 'scale') => {
                    const base = entity.get(group);
                    return {
                        x: evaluate(doc, next.tick, base[0], `${group}.x`),
                        y: evaluate(doc, next.tick, base[1], `${group}.y`),
                        z: evaluate(doc, next.tick, base[2], `${group}.z`)
                    };
                };
                return {
                    enabled: !!evaluate(doc, next.tick, Number(entity.get('enabled')), 'enabled'),
                    position: vector('position'),
                    rotation: vector('rotation'),
                    scale: vector('scale')
                };
            },
            (edited) => {
                if (busy || drag || box || guid !== target || !selection.get(index)?.has(next.tick)) return;
                const keys = emptyKey(edited)
                    ? doc.keys.filter((k) => k.tick !== next.tick)
                    : doc.keys.map((k) => (k.tick === next.tick ? edited : k));
                const updated = compile({ ...doc, keys });
                const state = rows.map((r, i) => (i === index ? { ...r, doc: updated } : r));
                commitRows(state, index, endTick, startTick, next.tick);
            }
        );
        const entity = api.entities.get(target)?.viewportEntity;
        if (keyEditor && entity?.anim) {
            const following = doc.keys.find((k) => k.tick > next.tick && k.anim);
            animationInspector.sync(
                entity,
                graphReference(api.entities.get(target)),
                next,
                Math.min(endTick, following?.tick ?? endTick)
            );
        } else animationInspector.hide();
        if (keyEditor && entity?.sound) {
            if (next.sound) waves.watch(entity, next.sound.slot);
            audioInspector.sync(entity, api.entities.get(target)!, next);
        } else audioInspector.hide();
    }
    editor.on('attributes:beforeClear', () => {
        inspectedGuid = undefined;
        requestAnimationFrame(() => {
            if (!keyEditor) graph.close();
        });
        playback.unlink();
        releaseKey(true);
    });
    editor.on('attributes:inspect[entity]', (entities) => {
        inspectedGuid = entities.length === 1 ? entities[0].get('resource_id') : undefined;
        playback.unlink();
        if (inspectedGuid && getBinding(entities[0])) {
            const inspector = editor.call('attributes:entity.panelComponents') as EntityInspector;
            if (inspector) {
                playback.link(inspector, inspectedGuid);
                playback.sync(owner, settings, busy);
            }
        }
        if (selection.size) syncKey();
    });
    function refresh(): void {
        playback.sync(owner, settings, busy);
        if (!selection.size) picked = [];
        syncKey();
        if (panel.collapsed) return;
        if (session?.closed) session = undefined;
        remove.disabled = addKey.disabled = !rows.length;
        deleteKey.disabled = !selection.size && !doc.keys.some((key) => key.tick === tick);
        if (document.activeElement !== end) end.value = String(endTick / TPS);
        toggle.disabled = !previewEnabled;
        const playing = !!session?.playing;
        if (toggle.getAttribute('aria-label') !== (playing ? 'Pause' : 'Play'))
            setIcon(toggle, playing ? 'Pause' : 'Play', playing ? 'M4 3h4v14H4z M12 3h4v14h-4z' : 'M5 2l13 8-13 8z');
        previous.disabled = !doc.keys.length || tick <= doc.keys[0].tick;
        nextKey.disabled = !doc.keys.length || tick >= doc.keys[doc.keys.length - 1].tick;
        updateTooltip();
        if (document.activeElement !== time)
            time.value = tick === endTick ? String(endTick / TPS) : String(Number((tick / TPS).toFixed(6)));
        if (document.activeElement !== start) start.value = String(startTick / TPS);
        drawRows();
    }
    function drawRows(draft?: GraphEdit) {
        drawRuler(ruler, axis, tick);
        const bottom = lanes.scrollTop + lanes.clientHeight;
        // Expanded rows are taller. Locate the first visible track without scanning the whole list.
        let first = 0;
        let last = views.length;
        while (first < last) {
            const mid = (first + last) >>> 1;
            const track = views[mid].track;
            if (track.offsetTop + track.offsetHeight < lanes.scrollTop) first = mid + 1;
            else last = mid;
        }
        for (let i = first; i < rows.length; i++) {
            const view = views[i];
            if (view.track.offsetTop > bottom) break;
            const row = (gestures.draft ?? drag?.draft ?? rows)[i];
            const shown = draft && i === index ? draft : row.doc;
            const highlight =
                draft && i === index && activeTick !== undefined
                    ? new Set(Array.from(selection.get(i) ?? [], (t) => t + draft.tick - activeTick!))
                    : selection.get(i);
            draw(view.canvas, shown, tick, axis, i === index, highlight);
            if (view.sounds.parentElement)
                drawSounds(
                    view.sounds,
                    api.entities.get(row.target)?.viewportEntity,
                    shown,
                    axis,
                    tick,
                    endTick,
                    (t, slot) => picked.some((p) => p.row === i && p.tick === t && p.slot === slot)
                );
            if (view.bands.parentElement) drawBands(view.bands, shown, axis, tick, endTick, view.initial, highlight);
        }
    }

    function stop(): void {
        cancelTransform?.();
        cancelAnimationFrame(animation);
        session?.stop();
        session = undefined;
    }

    function seek(next: number, selected: Selection = new Map()): void {
        tick = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(next)));
        selection = selected;
        picked = picked.filter((p) => selected.get(p.row)?.has(p.tick));
        if (!previewEnabled) {
            stop();
            refresh();
            return;
        }
        if (!session || session.closed) {
            try {
                const excluded = excludedTargets();
                const bindings = (drag?.draft ?? rows).flatMap((row) => {
                    if (excluded.has(row.target)) throw Error(invalidTarget);
                    const entity = api.entities.get(row.target);
                    if (entity?.viewportEntity) return [{ target: entity, input: row.doc }];
                    if (row.doc.keys.some((k) => k.sound)) throw Error('Missing Sound target: ' + row.target);
                    if (row.doc.keys.some((k) => k.anim)) throw Error('Missing Anim target: ' + row.target);
                    return [];
                });
                const prior = status.textContent?.startsWith('Error:') ? (dirty ? 'Unsaved' : '') : status.textContent;
                session = previewAll(editor, bindings, endTick, startTick, undefined, settings, (message) => {
                    status.textContent = message ?? prior;
                    if (!message && session && !session.closed) {
                        views.forEach((view) => view.layout());
                        animationInspector.refresh();
                    }
                });
            } catch (error) {
                session = undefined;
                status.textContent =
                    error instanceof Error && error.message === invalidTarget
                        ? invalidTarget
                        : String(error) + '. Check playback assets and retry Play.';
                refresh();
                return;
            }
        }
        session?.seek(tick);
        refresh();
    }

    function follow(): void {
        if (session?.closed) {
            tick = 0;
            session = undefined;
        }
        if (session) tick = session.tick;
        refresh();
        if (session?.playing && !panel.collapsed) animation = requestAnimationFrame(follow);
    }

    function scrub(next: number) {
        seek(next, graph.active ? selection : new Map());
    }
    function jumpKey(forward: boolean) {
        const key = forward ? doc.keys.find((k) => k.tick > tick) : doc.keys.findLast((k) => k.tick < tick);
        if (key) {
            seek(key.tick, new Map([[index, new Set([key.tick])]]));
            jumpToInspector();
            views[index]?.canvas.focus({ preventScroll: true });
        }
    }
    iconButton(fields, 'Jump to start', 'M3 3h2v14H3z M17 3L6 10l11 7z', () => scrub(startTick));
    const previous = iconButton(fields, 'Previous key', 'M7 4L1 10l6 6v-3l-3-3 3-3z M13 4l6 6-6 6-6-6z', () =>
        jumpKey(false)
    );
    const toggle = iconButton(fields, 'Play', 'M5 2l13 8-13 8z', (event) => {
        if (!graph.active) selection = new Map();
        picked = [];
        cancelAnimationFrame(animation);
        if (!session || session.closed) scrub(tick);
        if (session?.playing) session.pause();
        else session?.play(audition || event.altKey);
        follow();
    });
    const nextKey = iconButton(fields, 'Next key', 'M13 4l6 6-6 6v-3l3-3-3-3z M7 4l6 6-6 6-6-6z', () => jumpKey(true));
    iconButton(fields, 'Jump to end', 'M15 3h2v14h-2z M3 3l11 7-11 7z', () => scrub(endTick));

    async function open(id: string, discard = true): Promise<void> {
        stop();
        const token = generation;
        let next: Instance[] = [];
        let attrs: ReturnType<typeof getBinding>;
        let loadedSettings = playbackSettings();
        let loadedStart = 0;
        let loadedEnd: number | undefined;
        if (id) {
            setBusy(true);
            try {
                attrs = getBinding(api.entities.get(id));
                if (!attrs) throw Error('Missing Timeline');
                const loaded = await loadTimeline(api, attrs);
                next = loaded.rows;
                loadedSettings = loaded.settings;
                loadedStart = loaded.startTick;
                loadedEnd = loaded.endTick;
                if (generation !== token) return;
            } catch (error) {
                if (generation === token) {
                    updateTitle();
                    status.textContent = 'Draft retained. ' + String(error);
                }
                return;
            } finally {
                if (generation === token) {
                    setBusy(false);
                }
            }
        }
        if (dirty && discard) backup(true);
        slot = crypto.randomUUID();
        generation++;
        drag = undefined;
        selection = new Map();
        picker.close();
        pendingSound?.abort();
        waves.clear();
        picked = [];
        expanded.clear();
        settings = loadedSettings;
        tick = startTick = loadedStart;
        dirty = false;
        bindOwner(id);
        rows = next;
        endTick = loadedEnd ?? 6 * TPS;
        fitRange();
        index = 0;
        baseline = serializeRows({ rows, startTick, endTick, settings });
        selectRow();
        expected = JSON.stringify(attrs) ?? '';
        status.textContent = attrs ? 'Loaded #' + attrs.timeline : '';
        if (id && !panel.collapsed) seek(startTick);
        resumePreview = !!id && panel.collapsed;
        updateRecovery();
        updateTitle();
        refresh();
    }

    async function persist(
        id: string,
        items: Instance[],
        endValue: number,
        startValue: number,
        savedSettings = settings
    ) {
        const token = generation;
        const scene = api.realtime.scenes.current;
        const revision = rows;
        const revisionSettings = settings;
        const rangeStart = startTick;
        const rangeEnd = endTick;
        const guard = () => {
            writable();
            if (revision !== rows || revisionSettings !== settings || rangeStart !== startTick || rangeEnd !== endTick)
                throw Error('Draft changed during save. Retry.');
            if (token !== generation || scene !== api.realtime.scenes.current) throw Error('Scene changed during save');
        };
        guard();
        const cleanup = (asset: number) => {
            if (scene === api.realtime.scenes.current) ownerAssets.syncAsset(id, asset);
            else editor.call('realtime:send', 'fs', { op: 'timeline', ids: [asset], owner: id });
        };
        return saveInstances(api, id, items, endValue, startValue, {
            settings: savedSettings,
            guard,
            cleanup
        });
    }

    async function saveNew(parent?: string, empty = false) {
        writable();
        const created = api.entities.create(
            {
                name: 'Timeline',
                parent: parent || api.entities.root.get('resource_id'),
                components: {},
                children: [],
                tags: [],
                enabled: true,
                position: [0, 0, 0],
                rotation: [0, 0, 0],
                scale: [1, 1, 1]
            },
            { history: false }
        );
        const id = created.get('resource_id');
        try {
            const asset = await persist(
                id,
                empty ? [] : rows,
                empty ? 6 * TPS : endTick,
                empty ? 0 : startTick,
                empty ? playbackSettings() : settings
            );
            if (api.entities.get(id) !== created) throw Error('Owner removed during save');
            let snapshot = created.jsonHierarchy();
            api.history.add({
                name: 'Create Timeline',
                combine: false,
                undo: () => {
                    const entity = api.entities.get(id);
                    if (!entity) return;
                    snapshot = entity.jsonHierarchy();
                    return api.entities.delete([entity], { history: false });
                },
                redo: () => {
                    if (!api.entities.get(id)) api.entities.create(snapshot, { history: false, select: true });
                }
            });
            return { id, asset };
        } catch (error) {
            if (api.entities.get(id) === created && !created.children.length && !getBinding(created))
                await api.entities.delete([created], { history: false });
            throw error;
        }
    }
    editor.on('timeline:create', async (parent) => {
        if (busy) return;
        const token = generation;
        setBusy(true);
        try {
            const { id, asset } = await saveNew(parent?.get('resource_id'), true);
            if (token !== generation) return;
            if (!dirty) {
                api.selection.set([api.entities.get(id)], { history: false });
                await open(id);
            } else status.textContent = 'Created Timeline #' + asset + '. Current draft retained.';
        } catch (error) {
            status.textContent = String(error);
            editor.call('status:error', String(error));
        } finally {
            if (token === generation) setBusy(false);
        }
    });

    function bindingUnchanged() {
        const entity = api.entities.get(owner);
        if (!entity) return false;
        const attrs = getBinding(entity);
        return (JSON.stringify(attrs) ?? '') === expected;
    }
    const trashIcon = { glyph: '\uE124' };
    iconButton(toolbar, 'Add instance', { glyph: '\uE120' }, () => {
        if (rows.some((row) => !row.target)) {
            status.textContent = 'Bind the empty instance first.';
            return;
        }
        // Selecting the Timeline itself requests an empty row for later binding.
        const selected = editor.call('selector:items')[0]?.get('resource_id');
        const id = selected === owner ? undefined : selected;
        if (id && excludedTargets().has(id)) {
            status.textContent = invalidTarget;
            return;
        }
        const entity = id && !rows.some((r) => r.target === id) ? api.entities.get(id) : null;
        if (entity) expanded.delete(id);
        const next = { target: entity ? id : '', doc: initial() };
        commitRows([...rows, next], rows.length);
        if (!entity) status.textContent = 'Drop an entity on the new track.';
    });
    const remove = iconButton(toolbar, 'Delete instance', trashIcon, () => {
        if (rows.length)
            commitRows(
                rows.filter((_, i) => i !== index),
                Math.max(0, index - 1)
            );
    });
    iconButton(toolbar, 'Save', 'M3 2h12l3 3v13H2V2z M5 3v6h9V3z M5 12v5h10v-5z M11 4h2v4h-2z', async () => {
        if (busy) return;
        if (rows.some((row) => !api.entities.get(row.target))) {
            status.textContent = 'Bind a target before saving.';
            return;
        }
        stop();
        if (owner && !bindingUnchanged()) {
            status.textContent = 'Timeline changed. Reload before saving.';
            return;
        }
        const token = generation;
        setBusy(true);
        status.textContent = 'Saving…';
        try {
            const result = owner
                ? { asset: await persist(owner, rows, endTick, startTick), id: owner }
                : await saveNew();
            if (token !== generation) return;
            bindOwner(result.id);
            const id = result.asset;
            expected = JSON.stringify(getBinding(api.entities.get(owner))) ?? '';
            dirty = false;
            baseline = serializeRows({ rows, startTick, endTick, settings });
            backup(true);
            updateRecovery();
            updateTitle();
            status.textContent = 'Saved #' + id;
            seek(tick, graph.active ? selection : new Map());
        } catch (error) {
            if (token === generation) {
                status.textContent = String(error);
                backup();
            }
        } finally {
            if (token === generation) {
                setBusy(false);
                refresh();
            }
        }
    });
    iconButton(toolbar, 'Reload', 'M17 3v6h-6l2.5-2.5A5 5 0 1 0 15 11h2a7 7 0 1 1-2-6z', () => {
        if (
            owner &&
            getBinding(api.entities.get(owner)) &&
            (!dirty || window.confirm('Discard unsaved Timeline edits?'))
        )
            void open(owner);
    });
    const recover = button(fields, 'Recover draft', async () => {
        if (busy || dirty) return;
        try {
            const scene = api.realtime.scenes.current;
            const token = generation;
            const draft = await drafts.recover();
            if (!draft) return;
            const { attach, owner: id, rows: restored, settings: restoredSettings } = draft;
            if (token !== generation || scene !== api.realtime.scenes.current || dirty || busy) return;
            stop();
            generation++;
            slot = draft.slot;
            bindOwner(attach ? id : '');
            expected = attach ? draft.expected : '';
            baseline = attach ? draft.baseline : '';
            rows = restored;
            index = draft.index;
            settings = restoredSettings;
            startTick = draft.startTick;
            endTick = draft.endTick;
            dirty = true;
            fitRange();
            updateTitle();
            selectRow();
            status.textContent = attach || !id ? 'Unsaved' : 'Unsaved · Save as new Timeline';
            seek(startTick);
            updateRecovery();
        } catch (error) {
            status.textContent = String(error);
        }
    });
    function updateRecovery() {
        recover.hidden = dirty || !drafts.pending();
    }
    function commitRows(
        next: Instance[],
        selected: number,
        nextEnd = endTick,
        nextStart = startTick,
        key?: number | { added: number },
        nextSettings = settings,
        movedTick?: number
    ): void {
        if (busy) return;
        const token = generation;
        const before = rows;
        const oldIndex = index;
        const oldEnd = endTick;
        const oldStart = startTick;
        const oldSettings = settings;
        // Adding selects the captured key without moving the old selection or the playhead.
        const adding = typeof key === 'object';
        const keyTick = adding ? activeTick : key;
        const graphTick = adding ? key.added : movedTick;
        const graphSelection =
            graph.active && keyTick !== undefined && selection.get(selected)?.has(keyTick)
                ? new Set(selection.get(selected))
                : undefined;
        const apply = (
            state: Instance[],
            i: number,
            endValue: number,
            startValue: number,
            options: PlaybackSettings
        ) => {
            if (generation !== token) return;
            const resume = settings !== options && session?.playing;
            if (resume && session) tick = session.tick;
            stop();
            settings = options;
            rows = state;
            if (startTick !== startValue || endTick !== endValue) {
                startTick = startValue;
                endTick = endValue;
                fitRange();
            }
            index = i;
            selectRow();
            dirty = serializeRows({ rows, startTick, endTick, settings }) !== baseline || (!!owner && !expected);
            status.textContent = dirty ? 'Unsaved' : owner ? 'Saved' : '';
            backup(!dirty);
            updateRecovery();
            if (panel.collapsed) {
                selection.clear();
                resumePreview = true;
                refresh();
                return;
            }
            const beforeTick = state === before ? graphTick : keyTick;
            const afterTick = state === before ? keyTick : graphTick;
            const keep = keyTick !== undefined && selection.get(i)?.has(beforeTick ?? keyTick);
            const cursor = !adding && keep && tick === beforeTick ? (afterTick ?? tick) : tick;
            const nextTicks = new Set<number>();
            if (adding && state !== before) {
                activeTick = key.added;
                nextTicks.add(activeTick);
            } else if (keep) {
                activeTick = afterTick ?? keyTick;
                if (graphSelection && keyTick !== undefined && activeTick !== undefined) {
                    for (const t of graphSelection) nextTicks.add(t + (activeTick - keyTick));
                } else nextTicks.add(activeTick!);
            }
            seek(cursor, nextTicks.size ? new Map([[i, nextTicks]]) : new Map());
            if (resume && session && !panel.collapsed) {
                session.play(audition);
                follow();
            }
        };
        api.history.addAndExecute({
            name: 'Timeline edit',
            combine: false,
            undo: () => apply(before, oldIndex, oldEnd, oldStart, oldSettings),
            redo: () => apply(next, selected, nextEnd, nextStart, nextSettings)
        });
    }
    function commit(next: PositionTimeline, nextTarget = target, added?: number): void {
        commitRows(
            rows.map((row, i) => (i === index ? { ...row, doc: next, target: nextTarget } : row)),
            index,
            endTick,
            startTick,
            added === undefined ? undefined : { added }
        );
    }
    function bind(id: string): void {
        const entity = api.entities.get(id);
        if (!entity) {
            status.textContent = 'Select a Hierarchy entity.';
            return;
        }
        if (id === target) return;
        if (excludedTargets().has(id)) {
            status.textContent = invalidTarget;
            return;
        }
        if (rows.some((row) => row.target === id)) {
            status.textContent = 'Already bound in this Timeline.';
            return;
        }
        expanded.delete(id);
        commit(doc, id);
    }
    const keyIcon =
        'M8.5 10.77a5 5 0 1 1 3 0V12H15v2.5h-3.5v2H15V19H8.5z M10 3.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 1 0 0-4.5z';
    const addKey = iconButton(fields, 'Add key', keyIcon, () => {
        const entity = api.entities.get(target);
        if (!entity?.viewportEntity) {
            status.textContent = 'Bind a target first.';
            return;
        }
        if (session?.playing) {
            session.pause();
            tick = session.tick;
        }
        // Read the actual Inspector/Gizmo result before rebuilding the preview.
        const angles = entity.get('rotation');
        const [x, y, z] = session?.rotationFor(entity, angles) ?? angles;
        const key = capture(entity.viewportEntity, tick, { x, y, z });
        const existing = doc.keys.find((k) => k.tick === tick);
        if (existing?.transform?.curves) key.transform.curves = existing.transform.curves;
        if (existing?.anim) key.anim = existing.anim;
        if (existing?.sound) key.sound = existing.sound;
        // Moving the first key earlier by inserting one must not record preview-only hiding.
        if (doc.keys.length && tick < doc.keys[0].tick) key.transform.enabled = entity.get('enabled');
        const keys = doc.keys.filter((k) => k.tick !== tick);
        keys.push(key);
        keys.sort((a, b) => a.tick - b.tick);
        commit(compile({ ...doc, keys }), target, tick);
        scrollToKeyInspector();
    });
    const deleteKey = iconButton(fields, 'Delete key', trashIcon, () => {
        if (picked.length) {
            commitSounds(soundChanges(picked.map((from) => ({ row: from.row, change: { from } }))), []);
            return;
        }
        if (selection.size) {
            const next = rows.map((row, i) => {
                const ticks = selection.get(i);
                if (!ticks) return row;
                const keys = row.doc.keys.filter((key) => !ticks.has(key.tick));
                return { ...row, doc: compile({ ...row.doc, keys }) };
            });
            commitRows(next, index);
            return;
        }
        const keys = doc.keys.filter((key) => key.tick !== tick);
        if (keys.length !== doc.keys.length) commit(compile({ ...doc, keys }));
    });
    const mutedSpeaker =
        'M2 7h2.5l6.5 6.5V17l-5-4H2z M8 5.5L11 3v5.5z ' +
        'M13 6Q17 9 14 12L13 11Q14.5 9 12 7z M16 3Q22 8 16.5 14L15.5 13Q20 8 15 4z ' +
        'M2.4 3.6a.85.85 0 0 1 1.2-1.2l14 14a.85.85 0 0 1-1.2 1.2z';
    const speaker = iconButton(fields, 'Audio preview', mutedSpeaker, () => {
        audition = !audition;
        speaker.setAttribute('aria-pressed', String(audition));
        setIcon(
            speaker,
            'Audio preview',
            audition
                ? 'M2 7h4l5-4v14l-5-4H2z M13 6Q18 10 13 14L12 13Q15 10 12 7z M16 3Q23 10 16 17L15 16Q21 10 15 4z'
                : mutedSpeaker
        );
        if (session?.playing) {
            session.pause();
            session.play(audition);
            cancelAnimationFrame(animation);
            follow();
        }
    });
    speaker.setAttribute('aria-pressed', 'false');
    const time = number('Time (s)', (n) => scrub(n * TPS));
    const start = number('Start (s)', (n) => {
        const next = Math.round(n * TPS);
        if (!Number.isSafeInteger(next) || next < 0 || next >= endTick) {
            start.value = String(startTick / TPS);
            status.textContent = 'Start must precede End.';
        } else if (next !== startTick) commitRows(rows, index, endTick, next);
    });
    const end = number('End (s)', (n) => {
        const next = Math.round(n * TPS);
        if (!Number.isSafeInteger(next) || next <= startTick) {
            end.value = String(endTick / TPS);
            status.textContent = 'End must follow Start.';
            return;
        }
        if (rows.some((row) => row.doc.keys.some((k) => k.sound && k.tick >= next))) {
            end.value = String(endTick / TPS);
            status.textContent = 'End must follow all Sound starts.';
            return;
        }
        if (next === endTick) return;
        const resume = session?.playing;
        commitRows(rows, index, next);
        if (resume && session) {
            if (tick >= next && !settings.loop) seek(next);
            else {
                session.play(audition);
                follow();
            }
        }
    });
    end.min = String(1 / TPS);
    fields.append(status, recover);

    function cancel(): void {
        gestures.cancel();
        picker.close();
        pendingSound?.abort();
        cancelReorder();
        if (box) {
            selection = box.prior;
            box = undefined;
            marquee.remove();
            refresh();
        }
        if (!drag) return;
        const { key: original, original: prior } = drag;
        drag = undefined;
        const active = session && !session.closed;
        stop();
        if (original !== undefined) activeTick = original;
        if (active || original !== undefined) seek(original ?? tick, prior);
        else refresh();
    }
    lanes.addEventListener(
        'wheel',
        (event) => {
            if (!event.deltaX && !((event.ctrlKey || event.shiftKey) && event.deltaY)) return;
            event.preventDefault();
            event.stopPropagation();
            if (drag || box || gestures.active) return;
            axis = wheelView(axis, ruler, event);
            refresh();
        },
        { passive: false }
    );
    setTooltip(
        ruler,
        'Scroll horizontally or Ctrl + wheel to pan | Shift + wheel to zoom | Double-click to fit Start-End'
    );
    ruler.ondblclick = () => {
        fitRange();
        refresh();
    };
    ruler.onpointerdown = (event) => {
        if (event.button !== 0) return;
        ruler.setPointerCapture(event.pointerId);
        scrub(hit(ruler, event, doc, axis, settings.fps, startTick).tick);
    };
    ruler.onpointermove = (event) => {
        if (ruler.hasPointerCapture(event.pointerId)) scrub(hit(ruler, event, doc, axis, settings.fps, startTick).tick);
    };

    function beginBox(event: PointerEvent) {
        if (!rows.length || event.button !== 0) return;
        event.preventDefault();
        box = {
            x: event.clientX,
            y: event.clientY,
            prior: selection,
            additive: event.ctrlKey || event.metaKey,
            pointer: event.pointerId
        };
        lanes.setPointerCapture(event.pointerId);
        views[index].canvas.focus({ preventScroll: true });
        seek(tick, box.additive ? box.prior : new Map());
    }

    lanes.onpointerdown = (event) => {
        if (event.target === lanes && event.offsetX < lanes.clientWidth) beginBox(event);
    };
    lanes.onpointermove = (event) => {
        if (!box || box.pointer !== event.pointerId) return;
        if (!marquee.parentElement && Math.hypot(event.clientX - box.x, event.clientY - box.y) < 3) return;
        const bounds = lanes.getBoundingClientRect();
        const x = Math.max(bounds.left, Math.min(event.clientX, bounds.left + lanes.clientWidth));
        const y = Math.max(
            header.getBoundingClientRect().bottom,
            Math.min(event.clientY, bounds.top + lanes.clientHeight)
        );
        const area = new DOMRect(Math.min(x, box.x), Math.min(y, box.y), Math.abs(x - box.x), Math.abs(y - box.y));
        Object.assign(marquee.style, {
            left: area.left - bounds.left + 'px',
            top: area.top - bounds.top + lanes.scrollTop + 'px',
            width: area.width + 'px',
            height: area.height + 'px'
        });
        if (!marquee.parentElement) lanes.append(marquee);
        selection = selectInRect(rows, views, area, axis, endTick, box.additive ? box.prior : undefined);
        refresh();
    };
    // A marquee or Ctrl-click can leave just one key on a different row.
    // Align the gizmo with that key before it snapshots the viewport transform.
    function focusSingleKey() {
        if (selection.size !== 1) return;
        const [[row, ticks]] = Array.from(selection);
        if (ticks.size !== 1) return;
        activate(row, true);
        selectTarget();
        seek(Array.from(ticks)[0], selection);
    }
    lanes.onpointerup = (event) => {
        if (!box || box.pointer !== event.pointerId) return;
        if (!marquee.parentElement && !box.additive)
            seek(hit(views[index].canvas, event, doc, axis, settings.fps, startTick).tick);
        box = undefined;
        marquee.remove();
        focusSingleKey();
    };
    lanes.onpointercancel = cancel;

    function attachClip(canvas: HTMLCanvasElement, i: number, bands = false): void {
        function pointAt(event: PointerEvent, row: PositionTimeline) {
            const point = hit(canvas, event, row, axis, settings.fps, startTick);
            if (bands) {
                point.key =
                    point.raw < endTick ? row.keys.findLast((k) => k.anim && k.tick <= point.raw)?.tick : undefined;
                point.clip = false;
            }
            return point;
        }
        canvas.onpointerdown = (event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            picked = [];
            activate(i, true);
            const point = pointAt(event, doc);
            const additive = event.ctrlKey || event.metaKey;
            if (
                point.key === undefined &&
                (!point.clip ||
                    additive ||
                    Math.abs(event.clientY - canvas.getBoundingClientRect().top - canvas.clientHeight / 2) >
                        canvas.clientHeight / 2 - 4)
            ) {
                beginBox(event);
                return;
            }
            selectTarget();
            canvas.focus({ preventScroll: true });
            if (point.key !== undefined) {
                const keys = selection.get(i);
                if (additive && keys?.has(point.key)) {
                    const remaining = new Set(keys);
                    remaining.delete(point.key);
                    if (remaining.size) selection.set(i, remaining);
                    else selection.delete(i);
                    focusSingleKey();
                    refresh();
                    return;
                }
                if (!additive && !keys?.has(point.key)) selection = new Map();
                selection.set(i, new Set([...(selection.get(i) ?? []), point.key]));
                activeTick = point.key;
                seek(point.key, selection);
            } else {
                selection = new Map();
                refresh();
            }
            canvas.setPointerCapture(event.pointerId);
            drag = {
                click: true,
                x: event.clientX,
                y: event.clientY,
                origin: point.tick,
                key: point.key,
                original: selection,
                draft: rows
            };
        };
        canvas.onpointermove = (event) => {
            if (!canvas.hasPointerCapture(event.pointerId)) {
                const over = pointAt(event, rows[i].doc);
                canvas.style.cursor =
                    over.key !== undefined ? 'ew-resize' : over.clip && !event.ctrlKey ? 'grab' : 'crosshair';
                return;
            }
            if (!drag) return;
            drag.click &&= isClick(drag, event);
            const delta = hit(canvas, event, doc, axis, settings.fps, startTick).tick - drag.origin;
            if (drag.key !== undefined) {
                const result = moveSelection(rows, endTick, drag.original, delta);
                if (!result) {
                    drag.draft = rows;
                    stop();
                    seek(drag.key, drag.original);
                    return;
                }
                if (drag.key + result.delta === tick) return;
                drag.draft = result.draft;
                stop();
                activeTick = drag.key + result.delta;
                seek(activeTick, result.moved);
            } else {
                const bounds = range(doc);
                const offset = Math.max(
                    0,
                    Math.min(Number.MAX_SAFE_INTEGER - bounds.lengthTick, bounds.startTick + delta)
                );
                drag.draft = rows.slice();
                const blocked = doc.keys.some((k) => k.sound && k.tick + offset - bounds.startTick >= endTick);
                if (!blocked) drag.draft[i] = { ...rows[i], doc: moveKeys(doc, offset) };
                stop();
                seek(tick);
            }
        };
        canvas.onpointerup = (event) => {
            if (!drag) return;
            const click = drag.click && isClick(drag, event);
            const { draft, key, original } = drag;
            drag = undefined;
            if (key !== undefined) {
                const moved = selection;
                if (key !== tick) {
                    if (graph.active && original.size === 1) {
                        selection = original;
                        commitRows(draft, index, endTick, startTick, key, settings, tick);
                    } else commitRows(draft, index);
                    if (draft.some((row) => row.doc.keys.some((k) => k.anim && k.tick >= endTick)))
                        status.textContent = 'Unsaved · Anim key starts at or after Timeline End';
                }
                selection = moved;
                refresh();
                if (click && key === tick) jumpToInspector();
            } else if (range(draft[i].doc).startTick !== range(doc).startTick) commitRows(draft, index);
            else seek(hit(canvas, event, doc, axis, settings.fps, startTick).tick);
        };
        canvas.onpointercancel = cancel;
        canvas.onblur = (event) => {
            if (
                graph.active &&
                event.relatedTarget instanceof Node &&
                (fields.contains(event.relatedTarget) || toolbar.contains(event.relatedTarget))
            )
                return;
            if ((event.relatedTarget as HTMLElement | null)?.classList?.contains('tl-expand')) return;
            // PCUI slider handles take pointer lock without focusing an input.
            if (
                keyEditor &&
                (!event.relatedTarget ||
                    (event.relatedTarget as HTMLElement).closest?.(
                        '#layout-attributes, #layout-viewport, #layout-toolbar, .tl-graph'
                    ))
            )
                return;
            if (event.relatedTarget instanceof HTMLCanvasElement && lanes.contains(event.relatedTarget)) return;
            cancel();
            if (selection.size && event.relatedTarget !== deleteKey) {
                selection = new Map();
                refresh();
            }
        };
        canvas.onkeydown = (event) => {
            if (event.key === 'Delete') {
                event.preventDefault();
                event.stopPropagation();
                if (!drag && !box && selection.size && !event.repeat) deleteKey.click();
            }
            if (event.key === 'Escape') {
                event.stopPropagation();
                if (drag || box) {
                    cancel();
                    refresh();
                } else {
                    selection = new Map();
                    refresh();
                }
            }
        };
    }
    lanes.addEventListener('scroll', refresh);
    new ResizeObserver(refresh).observe(lanes);
    panel.on('resize', () => {
        if (!panel.collapsed) remember('height', panel.height);
    });
    panel.on('collapse', () => {
        graph.close();
        releaseKey();
        cancel();
        waves.clear();
        resumePreview = !!session && !session.closed;
        stop();
        remember('collapse', true);
    });
    panel.on('expand', () => {
        updateTitle();
        remember('collapse', false);
        views.forEach((view) => view.layout());
        if (resumePreview && !session && rows.length) seek(tick, selection);
        resumePreview = false;
        reveal();
        follow();
    });
    editor.on('entities:remove', (entity) => {
        const id = entity.get('resource_id');
        const attrs = getBinding(entity);
        if (attrs) ownerAssets.remove(id, attrs.timeline);
        if (id === owner) void open('', false);
        if (rows.some((r) => r.target === entity.get('resource_id'))) {
            stop();
            selectRow();
        }
        refresh();
    });
    editor.on('entities:add', (entity) => {
        const attrs = getBinding(entity);
        const id = entity.get('resource_id');
        if (attrs) ownerAssets.restore(id, attrs.timeline);
        if (rows.some((r) => r.target === entity.get('resource_id')) || getBinding(entity)) {
            selectRow();
            updateTitle();
            refresh();
        }
    });
    editor.on('assets:add', (asset) => {
        const selected = api.entities.get(api.selection.items[0]?.get('resource_id'));
        if (!busy && !dirty && selected && getBinding(selected)?.timeline === asset.get('id'))
            switchTimeline(selected.get('resource_id'));
    });
    updateTitle();
    editor.on('scene:unload', () => {
        graph.close();
        ownerAssets.clear();
        setBusy(false);
        void open('', false);
    });
    editor.on('entities:load', updateRecovery);
    updateRecovery();
    selectRow();
    refresh();
}

if (config.features?.timeline) editor.once('load', mount);
