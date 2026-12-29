import { compile, playbackSettings } from '../../timeline-runtime/core/timeline';
import type { PlaybackSettings } from '../../timeline-runtime/core/timeline';

import { binding as getBinding, loadTimeline } from './adapter';
import type { Instance } from './adapter';

interface Snapshot {
    rows: Instance[];
    startTick: number;
    endTick: number;
    settings: PlaybackSettings;
}

interface Draft extends Snapshot {
    slot: ReturnType<typeof crypto.randomUUID>;
    owner: string;
    index: number;
    expected: string;
    baseline: string;
}

export function serializeRows({ rows, startTick, endTick, settings }: Snapshot) {
    return JSON.stringify({
        rows: rows.map(({ target, name, doc }) => ({ target, name, doc })),
        startTick,
        endTick,
        settings
    });
}

export function createDraftStore() {
    const api = editor.api.globals;
    const sceneKey = () => 'timeline.draft.' + api.projectId + '.' + api.realtime.scenes.current?.uniqueId;
    // Each unfinished edit keeps its own slot, including a deleted owner or an unnamed draft.
    const drafts = new Map<string, string>();
    function pending() {
        const prefix = sceneKey() + '.';
        try {
            for (const key of Object.keys(sessionStorage)) {
                if (key.startsWith(prefix) && !drafts.has(key)) {
                    const text = sessionStorage.getItem(key);
                    if (text) drafts.set(key, text);
                }
            }
        } catch {
            /* Session storage can be unavailable in a private tab. */
        }
        return [...drafts].reverse().find(([key]) => key.startsWith(prefix))?.[1];
    }

    function store(slot: Draft['slot'], draft?: Omit<Draft, 'slot'>) {
        if (!api.realtime.scenes.current) return true;
        const key = sceneKey() + '.' + slot;
        const text = draft && JSON.stringify({ slot, ...draft });
        if (text) drafts.set(key, text);
        else drafts.delete(key);
        try {
            if (text) sessionStorage.setItem(key, text);
            else sessionStorage.removeItem(key);
            return true;
        } catch {
            return false;
        }
    }

    async function recover() {
        const draft: Draft | null = JSON.parse(pending() || 'null');
        if (!draft || !Array.isArray(draft.rows)) return;
        if (
            !Number.isSafeInteger(draft.startTick) ||
            !Number.isSafeInteger(draft.endTick) ||
            draft.startTick < 0 ||
            draft.startTick >= draft.endTick ||
            !Number.isInteger(draft.index) ||
            draft.index < 0 ||
            draft.index >= Math.max(1, draft.rows.length)
        )
            throw Error('Invalid draft');
        const settings = playbackSettings(draft.settings);
        const rows = draft.rows.map((row: Instance) => ({ ...row, doc: compile(row.doc) }));
        const id = draft.owner;
        const entity = id && api.entities.get(id);
        const attrs = getBinding(entity || null);
        let attach = !!entity && (JSON.stringify(attrs) ?? '') === draft.expected;
        if (attach && attrs) {
            const loaded = await loadTimeline(api, attrs).catch(() => null);
            attach = !!loaded && serializeRows(loaded) === draft.baseline;
        }
        return { ...draft, rows, settings, attach };
    }

    return { pending, store, recover };
}
