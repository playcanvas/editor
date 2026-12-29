import type { Entity } from 'playcanvas';

import { BASE_HREF } from '../../common/base-href.ts';
import { TPS, parseDocument, timelineSchema } from '../../timeline-runtime/core/document.ts';
import type { TimelineDocument, PositionTimeline, PlaybackSettings } from '../../timeline-runtime/core/document.ts';
import { resolveMotions } from '../../timeline-runtime/playcanvas/motion.ts';

import { nextTimelineName } from './filename.ts';
import { graphReference } from './graph-reference.ts';
import { generatedScript } from './runtime-script.ts';
import { checkSound } from './sound.ts';
export { previewAll } from './preview.ts';

// Bound waits at individual async boundaries. A timeout must not resume the save
// pipeline when an old response arrives after the user has retried.
export function withDeadline<T>(operation: Promise<T>, ms = 20000): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(Error('Timeline operation timed out. Check the saved version before retrying.')),
            ms
        );
        operation.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

interface AssetRecord {
    get(path: string): unknown;
}

interface SceneEntity {
    viewportEntity?: Entity | null;
    get(path: string): unknown;
    addScript(name: string, options: { attributes: Binding; history?: boolean }): Promise<void>;
    removeScript(name: string, options?: { history?: boolean }): void;
    history?: { enabled: boolean };
    set(path: string, value: unknown): void;
}

interface EditorApi {
    assets: {
        list(): AssetRecord[];
        createScript(options: { filename: string; text: string; preload: true }): Promise<AssetRecord>;
        getAssetForScript(name: string): AssetRecord | null;
        createJson(options: { name: string; json: object; spaces: number; preload: true }): Promise<AssetRecord>;
        get(id: number): AssetRecord | null;
    };
    entities: { get(id: string): SceneEntity | null };
    rest: {
        assets: {
            assetUpdate(
                id: string,
                data: { type: string; filename: string; file: File; noConvert: boolean; timelineBase: string }
            ): { on(event: string, fn: (status: number) => void): unknown };
        };
    };
    transport: { fetch: typeof fetch };
    realtime: { scenes: { current: { whenNothingPending(callback: () => void): void } } };
}

const groupPath = 'components.script.scripts.timelineGroup.attributes';
type Binding = { timeline: number };
export interface Instance {
    target: string;
    name?: string;
    doc: PositionTimeline;
}

export function binding(owner?: SceneEntity | null): Binding | undefined {
    return owner?.get(groupPath) as Binding | undefined;
}

export async function loadTimeline(api: EditorApi, attrs: Binding) {
    const doc = await readDocument(api, attrs.timeline);
    return {
        startTick: doc.startTick,
        endTick: doc.endTick,
        settings: { fps: doc.fps, loop: doc.loop },
        rows: doc.instances.map((item) => ({
            name: item.name,
            target: item.targetGuid,
            doc: { keys: item.keys }
        }))
    };
}

async function readJson(api: EditorApi, id: number) {
    const asset = api.assets.get(id);
    const url = asset?.get('file.url');
    if (asset?.get('type') !== 'json' || typeof url !== 'string') throw Error('Missing JSON asset');
    const response = await withDeadline(api.transport.fetch(url));
    if (!response.ok) throw Error('Timeline read failed');
    return withDeadline(response.json());
}

// Each loaded asset supplies the precondition for the next explicit Save.
const snapshots = new WeakMap<AssetRecord, string>();

async function readDocument(api: EditorApi, id: number): Promise<TimelineDocument> {
    const data = await readJson(api, id);
    const doc = parseDocument(data);
    snapshots.set(api.assets.get(id)!, JSON.stringify(data));
    return doc;
}

async function writeDocument(
    api: EditorApi,
    document: TimelineDocument,
    currentId: number | undefined,
    guard: () => void,
    created: (id: number) => void,
    onWrite: (rollback: () => Promise<void>) => void
): Promise<number> {
    let id: number | undefined;
    if (currentId) {
        const asset = api.assets.get(currentId);
        if (!asset) throw Error('Missing Timeline JSON');
        const current = await readJson(api, currentId);
        guard();
        const text = JSON.stringify(current);
        if (parseDocument(current).ownerGuid === document.ownerGuid) {
            if (text === JSON.stringify(document)) return currentId;
            if (snapshots.get(asset) !== text) throw Error('Timeline changed externally. Reload before saving.');
            const filename = String(asset.get('file.filename'));
            const replace = async (value: unknown, base: string) => {
                const file = new File([JSON.stringify(value, null, 2)], filename, { type: 'application/json' });
                return withDeadline(
                    new Promise<boolean>((resolve, reject) => {
                        const request = api.rest.assets.assetUpdate(String(currentId), {
                            type: 'json',
                            filename,
                            timelineBase: base,
                            file,
                            noConvert: true
                        });
                        request.on('load', () => resolve(true));
                        request.on('error', (status) =>
                            status === 412
                                ? resolve(false)
                                : reject(
                                      Error(
                                          status === 409
                                              ? 'Timeline changed externally. Reload before saving.'
                                              : 'Timeline update failed: ' + status
                                      )
                                  )
                        );
                    })
                );
            };
            if (await replace(document, text)) {
                id = currentId;
                onWrite(async () => {
                    // Only roll back our own version; never replace a newer edit.
                    if (!(await replace(current, JSON.stringify(document)))) throw Error('Timeline now shared');
                    snapshots.set(asset, text);
                });
            }
        }
    }
    // Duplicated Timelines must not overwrite another owner's assets.
    if (!id) {
        guard();
        const name = nextTimelineName(api.assets.list().map((asset) => String(asset.get('name'))));
        const creation = api.assets.createJson({ name, json: document, spaces: 2, preload: true });
        const asset = await withDeadline(creation).catch((error) => {
            // Reconcile a late asset creation via the worker's reference check.
            creation.then(
                (late) => created(Number(late.get('id'))),
                () => undefined
            );
            throw error;
        });
        id = Number(asset.get('id'));
        created(id);
    }
    const result = parseDocument(await readJson(api, id));
    if (JSON.stringify(result) !== JSON.stringify(document)) throw Error('Timeline read-back mismatch');
    snapshots.set(api.assets.get(id)!, JSON.stringify(result));
    return id;
}

export const invalidTarget = 'A Timeline cannot control itself or its ancestors.';

export function ownerHierarchy(entities: EditorApi['entities'], owner: string) {
    const ids = new Set<string>();
    for (let id: unknown = owner; typeof id === 'string' && id && !ids.has(id);) {
        ids.add(id);
        id = entities.get(id)?.get('parent');
    }
    return ids;
}

export async function saveInstances(
    api: EditorApi,
    ownerId: string,
    rows: Instance[],
    endTick = 6 * TPS,
    startTick = 0,
    options: {
        settings?: PlaybackSettings;
        guard?: () => void;
        cleanup?: (id: number) => void;
    } = {}
): Promise<number> {
    const scene = api.realtime.scenes.current;
    const owner = api.entities.get(ownerId);
    const document = parseDocument({
        ...timelineSchema,
        ownerGuid: ownerId,
        ticksPerSecond: TPS,
        startTick,
        endTick,
        ...options.settings,
        instances: rows.map(({ target, name, doc }) => {
            const partial = doc.keys.some(
                ({ transform }) => transform?.rotation && Object.keys(transform.rotation).length < 3
            );
            const angles = partial ? api.entities.get(target)?.get('rotation') : undefined;
            if (partial && !Array.isArray(angles)) throw Error('Missing rotation baseline: ' + target);
            const rotationBase = Array.isArray(angles) ? { x: angles[0], y: angles[1], z: angles[2] } : undefined;
            return { targetGuid: target, name, rotationBase, keys: doc.keys };
        })
    });
    const targets = document.instances.map((row) => row.targetGuid);
    const entities = targets.map((id) => api.entities.get(id));
    if (!owner || !scene || entities.some((e) => !e)) throw Error('Missing scene or binding');
    const before = JSON.stringify(binding(owner));
    const previous = binding(owner);
    function checkMedia() {
        for (const [i, row] of document.instances.entries()) {
            const entity = entities[i]!;
            const target = entity.viewportEntity;
            checkSound(entity, target, row, (id) => api.assets.get(id)?.get('type'));
            if (!row.keys.some((key) => key.anim)) continue;
            if (!target) throw Error('Missing Anim target: ' + row.targetGuid);
            const rootId = entity.get('components.anim.rootBone');
            const root = target.anim?.rootBone;
            if (rootId && (!root || root.getGuid() !== rootId || (root !== target && !root.isDescendantOf(target))))
                throw Error('Invalid Anim root bone: ' + target.path);
            const assignments = entity.get('components.anim.animationAssets') as Record<string, { asset: number }>;
            for (const { motion, id } of resolveMotions(target, row, endTick, graphReference(entity))) {
                if (!api.assets.get(id) || assignments?.[motion.layer + ':' + motion.state]?.asset !== id)
                    throw Error('Missing animation: ' + motion.state);
            }
        }
    }
    function checkScene(expected = before): void {
        options.guard?.();
        if (
            scene !== api.realtime.scenes.current ||
            api.entities.get(ownerId) !== owner ||
            targets.some((id, i) => api.entities.get(id) !== entities[i]) ||
            JSON.stringify(binding(owner)) !== expected
        )
            throw Error('Scene or binding changed during save');
        const excluded = ownerHierarchy(api.entities, ownerId);
        if (targets.some((id) => excluded.has(id))) throw Error(invalidTarget);
        checkMedia();
    }
    checkScene();
    const filename = 'timeline-group.mjs';
    const response = await withDeadline(fetch(BASE_HREF + 'js/' + filename));
    if (!response.ok) throw Error('Timeline bundle unavailable');
    const text = generatedScript(await withDeadline(response.text()));
    const name = 'timelineGroup';
    const existing = api.assets.getAssetForScript(name);
    let saved: string | undefined;
    if (existing) {
        if (existing.get('file.filename') !== filename) throw Error('Unexpected Timeline script filename');
        const source = await withDeadline(api.transport.fetch(String(existing.get('file.url'))));
        if (!source.ok) throw Error('Cannot read Timeline script');
        saved = await withDeadline(source.text());
    }
    const replaceScript = (source: string, base: string) =>
        withDeadline(
            new Promise<void>((resolve, reject) => {
                const request = api.rest.assets.assetUpdate(String(existing!.get('id')), {
                    type: 'script',
                    filename,
                    file: new File([source], filename, { type: 'text/javascript' }),
                    noConvert: true,
                    timelineBase: base
                });
                request.on('load', () => resolve());
                request.on('error', (status) => reject(Error('Timeline script update failed: ' + status)));
            })
        );
    checkScene();
    let created: number | undefined;
    let failed = false;
    let rollback: (() => Promise<void>) | undefined;
    const hadScript = !!owner.get(groupPath);
    let attempted: Binding | undefined;
    try {
        const timeline = await writeDocument(
            api,
            document,
            previous?.timeline,
            checkScene,
            (id) => {
                if (failed) options.cleanup?.(id);
                else created = id;
            },
            (undo) => {
                rollback = undo;
            }
        );
        checkScene();
        if (!existing) {
            await withDeadline(api.assets.createScript({ filename, text, preload: true }));
            checkScene();
        }
        const attrs = { timeline };
        attempted = attrs;
        if (!hadScript) await withDeadline(owner.addScript(name, { attributes: attrs, history: false }));
        else if (JSON.stringify(previous) !== JSON.stringify(attrs)) {
            const history = owner.history;
            const enabled = history?.enabled;
            if (history) history.enabled = false;
            try {
                owner.set(groupPath, attrs);
            } finally {
                if (history) history.enabled = !!enabled;
            }
        }
        if (scene !== api.realtime.scenes.current) throw Error('Scene closed during save');
        await withDeadline(new Promise<void>((resolve) => scene.whenNothingPending(resolve)));
        // The runtime is shared across scenes. Only roll back the Timeline document and binding.
        if (saved !== undefined) await replaceScript(text, saved);
        checkScene(JSON.stringify(attrs));
        return timeline;
    } catch (error) {
        failed = true;
        if (
            attempted &&
            scene === api.realtime.scenes.current &&
            api.entities.get(ownerId) === owner &&
            JSON.stringify(owner.get(groupPath)) === JSON.stringify(attempted)
        ) {
            if (!hadScript) owner.removeScript(name, { history: false });
            else if (previous && JSON.stringify(previous) !== JSON.stringify(attempted)) {
                const history = owner.history;
                const enabled = history?.enabled;
                if (history) history.enabled = false;
                try {
                    owner.set(groupPath, previous);
                } finally {
                    if (history) history.enabled = !!enabled;
                }
            }
        }
        if (created) options.cleanup?.(created);
        if (rollback) {
            try {
                await rollback();
            } catch {
                throw Error(String(error) + '; rollback not confirmed. Reload before saving.');
            }
        }
        throw error;
    }
}
