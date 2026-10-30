import type { EntityStore } from './store';
import type { Conflict, Entities, Entity, Found, IdMap, RootData, Side, SingleApply } from './types';
import {
    addToChildren,
    byConflictId,
    descendants,
    entityMap,
    findConflict,
    isChildren,
    markDeleted,
    matchOf,
    removeFromChildren,
    SCRIPT_NAME,
    SCRIPT_ORDER,
    syncReorder
} from './util';

/**
 * Keeps only the added or deleted entities an apply-override applies: the entity and what is
 * under it. Any other override adds and deletes nothing.
 *
 * @param found - The conflicts found, changed in place.
 * @param single - The override, if applying one.
 * @param sides - Each side's entities.
 * @param store - The entity store.
 */
export const filterEntities = (
    found: Found,
    single: SingleApply | undefined,
    sides: Record<Side, RootData>,
    store: EntityStore
) => {
    if (!single) {
        return;
    }
    let under: Entities = {};
    const keepUnder = (main: Entity | undefined, ents: Entity[], field: 'added' | 'deleted') => {
        under = descendants(main, entityMap(ents)).map;
        found[field] = found[field].filter((e) => under[e.resource_id]);
    };

    if (single.override_type === 'override_add_entity') {
        found.deleted = [];
        const main = found.added.find((e) => e.resource_id === single.src_resource_id);
        keepUnder(main, found.added, 'added');
    } else if (single.override_type === 'override_delete_entity') {
        found.added = [];
        const main = found.deleted.find((e) => found.deletedTemplate[e.resource_id] === single.src_resource_id);

        // what was under it goes too, reparented or not
        keepUnder(main, sides.dst.entities, 'deleted');
        const deleted = entityMap(found.deleted);
        Object.keys(under)
            .filter((id) => !deleted[id])
            .forEach((id) => markDeleted(under[id], store.templateOf[id], found));
    } else {
        found.added = [];
        found.deleted = [];
    }
};

// the parent change, with the entity moved out of its old parent's children into the new one's
const reparent = (conflicts: Conflict[], id: string) => {
    const res: Conflict[] = [];
    const parent = findConflict(conflicts, id, 'parent');
    if (parent) {
        res.push(parent);
        const from = findConflict(conflicts, parent.dst as string, 'children');
        if (from) {
            removeFromChildren(from, id);
            res.push(from);
        }
        const to = findConflict(conflicts, parent.src as string, 'children');
        if (to) {
            addToChildren(to, id);
            res.push(to);
        }
    }
    return res;
};

// an added or deleted entity with what is under it, and its place in its parent's children
const wholeEntity = (conflicts: Conflict[], single: SingleApply, dstId: string, deletedTemplate: IdMap) => {
    const res: Conflict[] = [];
    const isAdd = single.override_type === 'override_add_entity';
    const kind = isAdd ? 'add' : 'delete';
    let id = dstId;
    if (!isAdd) {
        const c = conflicts.find((h) => deletedTemplate[h.id] === single.src_resource_id && h.kind === kind);
        id = c && c.id;
    }
    const mainCon = id && conflicts.find((c) => c.id === id && c.kind === kind);
    const main = mainCon && ((isAdd ? mainCon.src : mainCon.dst) as Entity);

    // the conflicts left are the main entity's and its descendants'
    const ents = byConflictId(conflicts.filter((c) => c.kind === kind));
    const children: Conflict[] = [];
    conflicts
        .filter((c) => ents[c.id])
        .forEach((c) => {
            if (c.kind === kind) {
                res.push(c);
            } else if (isChildren(c)) {
                res.push(c);
                children.push(c);
            }
        });
    if (isAdd) {
        children.forEach((c) => {
            c.src = (c.src as string[]).filter((v) => ents[v]);
        });
    }

    const parent = main && findConflict(conflicts, main.parent, 'children');
    if (parent) {
        res.push(parent);
        if (isAdd) {
            addToChildren(parent, id);
        } else {
            removeFromChildren(parent, id);
        }
    }
    return res;
};

// the script and its place in the script order
const addOrRemoveScript = (conflicts: Conflict[], single: SingleApply, id: string) => {
    const res: Conflict[] = [];
    const name = matchOf(single.override_path, SCRIPT_NAME);
    const order = findConflict(conflicts, id, SCRIPT_ORDER);
    if (order) {
        res.push(order);
    }
    const script = findConflict(conflicts, id, single.override_path);
    if (script) {
        res.push(script);
    }
    if (order) {
        if (single.override_type === 'override_add_script') {
            addToChildren(order, name);
        } else {
            removeFromChildren(order, name);
        }
    }
    return res;
};

/**
 * The conflicts that apply one override.
 *
 * @param conflicts - All conflicts, in dst's ids.
 * @param single - The override.
 * @param map - Src id to dst id.
 * @param deletedTemplate - Deleted entity to its template id.
 * @returns The conflicts to apply.
 */
export const filterConflicts = (conflicts: Conflict[], single: SingleApply, map: IdMap, deletedTemplate: IdMap) => {
    const type = single.override_type;
    const id = map[single.src_resource_id];
    const byPaths = (paths: string[]) => conflicts.filter((c) => c.id === id && c.path && paths.includes(c.path));

    // another instance can have the same override, and so no conflict
    const reorder = (path: string) => {
        const c = findConflict(conflicts, id, path);
        if (!c) {
            return [];
        }
        c.src = syncReorder(c.src as string[], c.dst as string[]);
        return [c];
    };

    if (type === 'override_reparent_entity') {
        return reparent(conflicts, id);
    } else if (type === 'override_reorder_children') {
        return reorder('children');
    } else if (type === 'override_add_entity' || type === 'override_delete_entity') {
        return wholeEntity(conflicts, single, id, deletedTemplate);
    } else if (type === 'override_add_script' || type === 'override_delete_script') {
        return addOrRemoveScript(conflicts, single, id);
    } else if (type === 'override_reorder_scripts') {
        return reorder(SCRIPT_ORDER);
    } else if (single.override_path === 'template_id') {
        return byPaths(['template_id', 'template_ent_ids']);
    } else if (!type) {
        return byPaths([single.override_path]);
    }
    return [];
};
