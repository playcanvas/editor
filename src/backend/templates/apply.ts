import { findConflicts, overridesOf, prepare } from './diff';
import { filterConflicts, filterEntities } from './single';
import { EntityStore, sceneTemplate } from './store';
import type { Conflict, Ctx, Entity, IdMap, Overrides, SceneDoc, SingleApply, TemplateDoc } from './types';
import {
    childrenConflict,
    combine,
    deleteConflict,
    entityMap,
    identity,
    invert,
    isChildren,
    isEqual,
    isReorder,
    isScriptOrder,
    mapConflict,
    newId,
    parentConflict,
    pushTo,
    ancestorRoots,
    byKind,
    sameList,
    setDefault,
    shortPath,
    TemplateError,
    withId
} from './util';

// the parent of a root in the hierarchy the consistency pass builds
const TOP = '_';

const NO_PATHS = { all: {}, short: {} };

/**
 * Makes the hierarchy consistent after the planned changes: each entity but the root has a
 * parent whose children list it, and no other children list it. Entities no longer reached from
 * the root move under it, subtrees kept.
 *
 * @param rootId - The instance or template root.
 * @param conflicts - The planned changes.
 * @param ents - The instance's or template's entities.
 * @returns Changes that keep the hierarchy consistent.
 */
export const consistent = (rootId: string, conflicts: Conflict[], ents: Entity[]) => {
    const added: Record<string, Entity> = {};
    const next = { parent: {} as Record<string, unknown>, children: {} as Record<string, unknown> };
    const exp = { parent: {} as Record<string, string>, children: {} as Record<string, string[]> };
    const seen: Record<string, 1> = {};
    const res: Conflict[] = [];
    let work = false;

    conflicts.forEach((c) => {
        const link = c.path === 'parent' || c.path === 'children';
        work = work || link || !!c.kind;
        if (c.kind === 'add') {
            added[c.id] = c.src as Entity;
        }
        if (link) {
            next[c.path as 'parent'][c.id] = next[c.path as 'parent'][c.id] || c.src;
        } else {
            res.push(c);
        }
    });
    if (!work) {
        return conflicts;
    }

    const byId = entityMap(ents);
    ents.forEach((e) => {
        next.children[e.resource_id] = next.children[e.resource_id] || e.children;
        next.parent[e.resource_id] = next.parent[e.resource_id] || e.parent;
    });

    const place = (id: string, parent: string) => {
        if (seen[id] || !byId[id]) {
            return;
        }
        seen[id] = 1;
        exp.parent[id] = parent;
        exp.children[parent].push(id);
        exp.children[id] = [];
        (next.children[id] as string[]).forEach((c) => place(c, id));
    };
    exp.children[TOP] = [];
    place(rootId, TOP);

    const lost = ents.filter((e) => !e.parent || !byId[e.parent]);
    lost.push(...ents);
    lost.forEach((e) => place(e.resource_id, rootId));

    ents.forEach((e) => {
        const id = e.resource_id;
        const parent = exp.parent[id];
        if (parent !== TOP && parent !== e.parent) {
            if (added[id]) {
                added[id].parent = parent;
            } else {
                res.push(parentConflict(parent, e.parent, id));
            }
        }
        if (!sameList(exp.children[id], e.children)) {
            res.push(childrenConflict(exp.children[id], e.children, id));
        }
    });
    return byKind(res);
};

// the template's changes from the source instance
export const templateChanges = (store: EntityStore, srcRoot: string, single: SingleApply | undefined) => {
    const rootId = store.templateOf[srcRoot];
    const sides = { src: store.roots[srcRoot], dst: store.template };

    const found = findConflicts(sides, store, true);
    filterEntities(found, single, sides, store);
    let conflicts = found.conflicts;
    if (found.added.find((e) => e.template_id === store.templateId)) {
        throw new TemplateError('Cannot apply nested instance of the same template');
    }

    const added = found.added.map((src) => {
        const ent = withId(src, store.templateOf[src.resource_id]);
        store.addedToTemplate(ent);
        return ent;
    });
    found.deleted.forEach((ent) => {
        store.deletedFromTemplate(ent);
        conflicts.push(deleteConflict(ent));
    });
    conflicts = prepare(conflicts, added, store.templateOf, rootId, store.ctx, false);

    if (single) {
        conflicts = filterConflicts(conflicts, single, store.templateOf, found.deletedTemplate);
    }
    return consistent(rootId, conflicts, store.template.entities);
};

// keeps what the instance deleted or added itself in a children or script order change
export const respectOverrides = (c: Conflict, overrides: Overrides, children: boolean) => {
    const addedMap: Record<string, unknown> = children ? overrides.addedIds : overrides.addedScripts;
    const src = (c.src as string[]).filter((v) => (children ? v : !overrides.deletedScripts[v]));
    (c.dst as string[]).forEach((v, i) => {
        if (addedMap[v] && !src.includes(v)) {
            src.splice(i, 0, v);
        }
    });
    c.src = src;
    return c;
};

// another instance's changes from the source instance, its own overrides kept
export const instanceChanges = (
    store: EntityStore,
    srcRoot: string,
    dstRoot: string,
    single: SingleApply | undefined,
    overrides: Overrides
) => {
    const sides = { src: store.roots[srcRoot], dst: store.roots[dstRoot] };

    const found = findConflicts(sides, store, true);
    filterEntities(found, single, sides, store);
    let conflicts = found.conflicts;
    const toAdd = found.added.filter((e) => !overrides.deletedTemplateIds[store.templateOf[e.resource_id]]);
    const toDelete = found.deleted.filter((e) => !overrides.addedIds[e.resource_id]);

    const added = toAdd.map((src) => {
        const t = store.templateOf[src.resource_id];
        const ent = withId(src, store.roots[dstRoot].idByTemplate[t] || newId());
        store.addedToInstance(ent, dstRoot, src.resource_id);
        return ent;
    });
    toDelete.forEach((ent) => {
        store.deletedFromInstance(ent, dstRoot);
        conflicts.push(deleteConflict(ent));
    });

    const map = combine(store.templateOf, sides.dst.idByTemplate);
    conflicts = prepare(conflicts, added, map, dstRoot, store.ctx, false);
    conflicts.forEach((c, i) => {
        if (isChildren(c)) {
            conflicts[i] = respectOverrides(c, overrides, true);
        }
    });
    conflicts.forEach((c, i) => {
        if (isScriptOrder(c)) {
            conflicts[i] = respectOverrides(c, overrides, false);
        }
    });

    // an overridden path keeps the instance's value, but a list change beyond a reorder goes through
    conflicts = conflicts.filter((c) => {
        const h = overrides.paths[store.templateOf[c.id]] || NO_PATHS;
        const s = shortPath(c.path);
        const overridden = h.all[c.path] || h.short[c.path] || (s && h.all[s]);
        return (
            !overridden || ((isChildren(c) || isScriptOrder(c)) && !isReorder(c.src as unknown[], c.dst as unknown[]))
        );
    });

    // no conflicts if a smaller instance is applied after a bigger one it's nested in
    if (single && conflicts.length) {
        conflicts = filterConflicts(conflicts, single, map, found.deletedTemplate);
    }
    return consistent(dstRoot, conflicts, store.roots[dstRoot].entities);
};

/**
 * Entities added to a bigger instance and now applied to a smaller one nested in it already
 * exist there; the smaller instance's map gets them rather than new copies.
 *
 * @param store - The entity store.
 * @param srcRoot - The source instance root.
 */
export const reuseNestedIds = (store: EntityStore, srcRoot: string) => {
    // per bigger template, its entity id to the source entity it stands for
    const known: Record<string, IdMap> = {};
    const above = ancestorRoots(store.byId, srcRoot);
    store.roots[srcRoot].entities.forEach((src) => {
        above.forEach((r) => {
            const t = r.template_ent_ids[src.resource_id];
            if (t) {
                setDefault(setDefault(known, `${r.template_id}`, {}), t, src.resource_id);
            }
        });
    });

    store.mainRoots.forEach((root) => {
        const id = root.resource_id;
        const h = store.roots[id];
        const bigger: Pick<Entity, 'template_ent_ids' | 'template_id'>[] = ancestorRoots(store.byId, id);
        const t = sceneTemplate(store.sceneOf[id]);
        if (t) {
            const asset = store.assets.find((a) => a.id === t);
            bigger.push({ template_ent_ids: identity(asset.data.entities), template_id: t as unknown as number });
        }
        h.entities.forEach((ent) => {
            bigger.forEach((b) => {
                const inBig = b.template_ent_ids[ent.resource_id];
                const srcId = inBig && (known[b.template_id] || {})[inBig];
                if (srcId) {
                    const templateId = store.templateOf[srcId];
                    root.template_ent_ids[ent.resource_id] = templateId;
                    store.addToRoot(h, store.byId[ent.resource_id], templateId);
                }
            });
        });
    });
};

// drops map entries the template no longer has; deleted overrides keep theirs, to revert
export const syncMainRoot = (store: EntityStore, root: Entity) => {
    const map = root.template_ent_ids;
    const used: Record<string, 1> = {};
    const sync = (id: string) => {
        const t = store.templateOf[id];
        if (!store.inTemplate(t)) {
            delete map[id];
        } else if (!used[t]) {
            used[t] = 1;
            map[id] = t;
        }
    };
    Object.keys(map).forEach(sync);
    store.roots[root.resource_id].entities.forEach((e) => sync(e.resource_id));
};

// entities added to or deleted from an instance nested in another template change that template,
// so its other instances' maps follow
export const syncOtherRoots = (store: EntityStore) => {
    const others = store.otherRoots;
    Object.keys(store.addedIn)
        .map((k) => parseInt(k, 10))
        .forEach((templateId) => {
            const added = store.addedIn[templateId];
            others
                .filter((r) => r.template_id === templateId)
                .forEach((big) => {
                    Object.keys(added).forEach((t) => {
                        const sub = store.byId[added[t]];
                        const inMain = sub && sub.template_ent_ids[t];
                        const small = inMain && invert(big.template_ent_ids)[added[t]];
                        const h = small && store.roots[small];
                        const id = h && h.idByTemplate[inMain];
                        if (id) {
                            big.template_ent_ids[id] = t;
                        }
                    });
                });
        });

    others.forEach((r) => {
        const deleted = store.deletedIn[r.template_id];
        if (deleted) {
            Object.keys(r.template_ent_ids).forEach((k) => {
                if (deleted[r.template_ent_ids[k]]) {
                    delete r.template_ent_ids[k];
                }
            });
        }
    });
};

/**
 * Applies a source instance to its template and every other instance of it.
 *
 * @param templateId - The template asset id.
 * @param srcRoot - The source instance root.
 * @param scenes - Every scene.
 * @param assets - Every template.
 * @param ctx - The schema and script attributes.
 * @param single - The override, if applying one.
 * @returns The changes per scene, and the template's.
 */
export const propagate = (
    templateId: number,
    srcRoot: string,
    scenes: SceneDoc[],
    assets: TemplateDoc[],
    ctx: Ctx,
    single?: SingleApply
) => {
    const store = new EntityStore(scenes, templateId, assets, ctx).populate();
    const byScene: Record<string, Conflict[]> = {};

    const overrides: Record<string, Overrides> = {};
    store.mainRoots.forEach((r) => {
        overrides[r.resource_id] = overridesOf(store, r.resource_id);
    });
    reuseNestedIds(store, srcRoot);

    const template = templateChanges(store, srcRoot, single);
    store.mainRoots.forEach((r) => {
        const id = r.resource_id;
        const sceneId = store.sceneOf[id];
        if (id !== srcRoot) {
            pushTo(byScene, sceneId, instanceChanges(store, srcRoot, id, single, overrides[id]));
        }
    });

    store.mainRoots.forEach((r) => syncMainRoot(store, r));
    syncOtherRoots(store);
    store.mainRoots
        .concat(store.otherRoots)
        .filter((r) => !isEqual(store.origMaps[r.resource_id], r.template_ent_ids))
        .forEach((r) => {
            const id = r.resource_id;
            pushTo(byScene, store.sceneOf[id], [mapConflict(id, r.template_ent_ids, store.origMaps[id])]);
        });
    return { byScene, template };
};
