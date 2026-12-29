import type { Part } from './assets';
import type { RestReply } from './worker-client';

type Entities = Record<
    string,
    {
        components?: { script?: { scripts?: Record<string, { attributes?: Record<string, unknown> }> } };
    }
>;

type Entry = {
    doc: { data: { type?: string; data?: { entities?: Entities } } };
    part?: Part;
};

type TimelineStore = {
    assets: ReadonlyMap<number, Entry>;
    fetchScenes: () => { data: { entities: Entities } }[];
    textOf: (part?: Part) => string;
    insert: (id: number, data: Record<string, unknown>, part: Part) => Promise<void>;
    assetDelete: (ids: number[]) => Promise<RestReply>;
};

const timelineId = (entity?: Entities[string]) =>
    entity?.components?.script?.scripts?.timelineGroup?.attributes?.timeline;

export function createTimelineAssets({ assets, fetchScenes, textOf, insert, assetDelete }: TimelineStore) {
    // Keep the original id and bytes for entity Undo within this worker session.
    const removed = new Map<number, { owner: string; data: Record<string, unknown>; part: Part }>();
    let queue = Promise.resolve();

    function templateUses(matches: (entities: Entities) => boolean) {
        for (const { doc } of assets.values()) {
            if (doc.data?.type === 'template' && matches(doc.data.data?.entities ?? {})) return true;
        }
        return false;
    }

    // This must run before the worker replaces the file or yields to another update.
    function checkUpdate(id: number, entry: Entry, base: unknown): RestReply | undefined {
        if (typeof base !== 'string') return;
        const { doc, part } = entry;
        if (doc.data.type === 'script') {
            if (part?.filename !== 'timeline-group.mjs' || textOf(part) !== base.replace(/\r\n?/g, '\n')) {
                return { status: 409, body: { error: 'Timeline script changed externally' } };
            }
            return;
        }

        try {
            if (doc.data.type !== 'json' || JSON.stringify(JSON.parse(textOf(part))) !== base) {
                return { status: 409, body: { error: 'Timeline changed externally' } };
            }

            // A shared source is immutable. The editor forks it on edit.
            const uses = (entities: Entities = {}) =>
                Object.values(entities).filter((entity) => timelineId(entity) === id).length;
            if (
                fetchScenes().reduce((n, scene) => n + uses(scene.data?.entities), 0) > 1 ||
                templateUses((entities) => uses(entities) > 0)
            ) {
                return { status: 412, body: { error: 'Shared Timeline' } };
            }
        } catch {
            return { status: 409, body: { error: 'Invalid Timeline JSON' } };
        }
    }

    async function reconcile(id: number, owner: string) {
        const entry = assets.get(id);
        const saved = removed.get(id);
        if (!entry && saved?.owner !== owner) return;
        const scenes = fetchScenes();
        if (!scenes.length || scenes.some((scene) => !scene.data?.entities)) return;
        if (scenes.some(({ data }) => timelineId(data.entities[owner]) === id)) {
            if (!entry && saved) {
                await insert(id, saved.data, saved.part);
                removed.delete(id);
            }
            return;
        }
        if (entry?.doc.data?.type !== 'json' || !entry.part) return;
        try {
            const json = JSON.parse(textOf(entry.part));
            if (
                json?.schemaType !== 'timeline' ||
                json.schemaVersion !== 1 ||
                json.ownerGuid !== owner ||
                !Array.isArray(json.instances)
            )
                return;
        } catch {
            return;
        }

        // Deletion also protects references in other scripts, including nested attributes.
        const references = (value: unknown): boolean =>
            value === id || (!!value && typeof value === 'object' && Object.values(value).some(references));
        const inUse = (entities: Entities) =>
            Object.values(entities).some((entity) => references(entity.components?.script?.scripts));
        if (scenes.some(({ data }) => inUse(data.entities)) || templateUses(inUse)) return;

        const data = structuredClone(entry.doc.data);
        await assetDelete([id]);
        removed.set(id, { owner, data, part: entry.part });
    }

    function sync(message: unknown): Promise<void> {
        if (!message || typeof message !== 'object') return Promise.resolve();
        const { ids, owner } = message as { ids?: unknown; owner?: unknown };
        if (
            !Array.isArray(ids) ||
            ids.length !== 1 ||
            !Number.isSafeInteger(ids[0]) ||
            typeof owner !== 'string' ||
            !owner.trim()
        )
            return Promise.resolve();
        const id = ids[0];

        // Read the latest scene after preceding deletes/restores have settled.
        const task = queue.then(() => reconcile(id, owner));
        queue = task.catch(() => {
            // The caller receives the rejection via task. Allow subsequent requests to run.
        });
        return task;
    }

    return { checkUpdate, sync };
}
