import { instantiate, remapRefs } from './diff';
import type { Ctx, Entities, Entity, IdMap } from './types';
import { childEnts, clone, descendants, newId, rootOf, TemplateError } from './util';

// the scene id of the stand-in instance an update applies from
export const UPDATE_SCENE = 'update';

/**
 * Matches the updated template's entities to the current ones: roots to each other, then children
 * by name under matched parents. The rest get new ids.
 *
 * @param orig - The current entities.
 * @param updated - The updated entities.
 * @returns Updated id to current or new id, and both roots.
 */
const match = (orig: Entities, updated: Entities) => {
    const map: IdMap = {};
    const back: IdMap = {};
    const link = (u: string, o: string) => {
        map[u] = o;
        back[o] = u;
    };
    const fresh = (ent: Entity) => {
        link(ent.resource_id, newId());
        childEnts(ent, updated).forEach(fresh);
    };
    const walk = (o: Entity, u: Entity) => {
        const oc = childEnts(o, orig);
        const uc = childEnts(u, updated);
        uc.forEach((c) => {
            const m = oc.find((x) => c.name === x.name && !back[x.resource_id]);
            if (m) {
                link(c.resource_id, m.resource_id);
            }
        });
        uc.forEach((c) => {
            const m = map[c.resource_id] && orig[map[c.resource_id]];
            if (m) {
                walk(m, c);
            } else {
                fresh(c);
            }
        });
    };

    const origRoot = rootOf(Object.values(orig));
    const updatedRoot = rootOf(Object.values(updated));
    if (!updatedRoot) {
        throw new TemplateError('No root entity found');
    }
    link(updatedRoot.resource_id, origRoot.resource_id);
    walk(origRoot, updatedRoot);
    return { map, origRoot, updatedRoot };
};

// components the update drops stay, and so do dropped entities with scripts, under the root
const keepLocal = (origRoot: Entity, orig: Entities, updatedRoot: Entity, updated: Entities) => {
    const moved: Entity[] = [];
    const walk = (o: Entity) => {
        const u = updated[o.resource_id];
        if (u) {
            Object.keys(o.components).forEach((k) => {
                if (!u.components[k]) {
                    u.components[k] = o.components[k];
                }
            });
            childEnts(o, orig).forEach(walk);
        } else if (o.components.script) {
            moved.push(o);
        } else {
            childEnts(o, orig).forEach(walk);
        }
    };
    walk(origRoot);

    moved.forEach((sub) => {
        const copies = descendants(sub, orig).list.map((e) => clone(e));
        copies.find((e) => e.resource_id === sub.resource_id).parent = updatedRoot.resource_id;
        updatedRoot.children.push(sub.resource_id);
        copies.forEach((e) => {
            updated[e.resource_id] = e;
        });
    });
};

/**
 * A stand-in instance of the updated template, in the current template's ids where entities
 * match, to apply to the template and its instances as if a page had.
 *
 * @param orig - The template's current entities.
 * @param updated - The updated entities, changed in place.
 * @param templateId - The template asset id.
 * @param ctx - The schema and script attributes.
 * @returns The stand-in scene, and the instance root.
 */
export const standIn = (orig: Entities, updated: Entities, templateId: number, ctx: Ctx) => {
    const { map, origRoot, updatedRoot } = match(orig, updated);
    const remapped: Entities = {};
    Object.values(updated).forEach((e) => {
        const id = map[e.resource_id];
        e.resource_id = id;
        remapped[id] = e;
        remapRefs(e, ctx, map, true);
    });
    keepLocal(origRoot, orig, updatedRoot, remapped);

    const inst = instantiate(Object.values(remapped), ctx, templateId);
    return { scene: { id: UPDATE_SCENE, entities: inst.entities }, rootId: inst.root.resource_id };
};
