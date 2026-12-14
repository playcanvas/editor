import { componentEntityFields, isScriptAttr, isWhole } from './schema';
import type {
    AttrDecl,
    Conflict,
    Ctx,
    Entity,
    Found,
    IdMap,
    Overrides,
    RootData,
    ScriptAttrs,
    Side,
    Sides
} from './types';
import {
    addConflict,
    byKind,
    childrenConflict,
    clone,
    entityMap,
    isChildren,
    isEqual,
    isMap,
    markDeleted,
    matchOf,
    newId,
    newNulls,
    nodeAt,
    remapAt,
    remapIds,
    remapKeys,
    SCRIPT_NAME,
    setAt,
    shortPath,
    step,
    toPath
} from './util';

// where a full `entities.<id>.components.script.scripts...` path names the script, the attribute,
// and a json attribute's property
const AT = { script: 5, attr: 7, prop: 8, arrayProp: 9 };

const IGNORE_ALL: Record<string, 1> = { resource_id: 1 };

// an instance root sits where its scene puts it, under its own name
const IGNORE_ROOT: Record<string, 1> = {
    parent: 1,
    template_id: 1,
    template_ent_ids: 1,
    position: 1,
    rotation: 1,
    name: 1
};

/**
 * What finding conflicts reads from the entity store.
 */
export type Ids = { templateOf: IdMap; ctx: Ctx };

type Frame = {
    side: Side;
    path: string[];
    known: Set<string>;
    ent: Entity;
    roots: Sides;
    conflicts: Conflict[];
    ctx: Ctx;
    full?: Sides;
    resolved?: { a: unknown; b: unknown; pa: unknown; pb: unknown };
};

const other = (side: Side): Side => (side === 'src' ? 'dst' : 'src');

const attrDecl = (attrs: ScriptAttrs, path: string[]) => {
    const h = attrs[path[AT.script]];
    return h && h[path[AT.attr]];
};

const isJson = (h: AttrDecl) => h.type === 'json' && !!h.schema;

// the declaration of the json attribute property a path names
const jsonProp = (h: AttrDecl, path: string[]) => {
    const name = path[h.array === true ? AT.arrayProp : AT.prop];
    return isJson(h) && name && (h.schema || []).find((f) => f.name === name);
};

const jsonNode = (attrs: ScriptAttrs, path: string[], a: unknown, b: unknown, arrays: boolean) => {
    const h = attrDecl(attrs, path);
    return (
        h &&
        isJson(h) &&
        !jsonProp(h, path) &&
        (arrays ? Array.isArray(a) && Array.isArray(b) && h.array === true : isMap(a) && isMap(b))
    );
};

/**
 * Compares a node of both sides: equal nodes stop, maps and json attributes recurse, anything
 * else is a conflict. Paths seen once are skipped, since both sides are walked.
 *
 * @param f - The frame.
 */
const visit = (f: Frame) => {
    const key = f.path.join('.');
    if (f.known.has(key)) {
        return;
    }

    const o = other(f.side);
    const r = f.resolved;
    const up = f.path.slice(0, -1);
    const a = r ? r.a : nodeAt(f.roots[f.side], f.path);
    const b = r ? r.b : nodeAt(f.roots[o], f.path);
    const pa = r ? r.pa : nodeAt(f.roots[f.side], up);
    const pb = r ? r.pb : nodeAt(f.roots[o], up);
    const nodes: Sides = { [f.side]: a, [o]: b };

    const report = () => {
        const c: Conflict = { key: newId() };
        if (nodes.src === undefined) {
            c.missingSrc = true;
        }
        if (nodes.dst === undefined) {
            c.missingDst = true;
        }
        if (f.path.length) {
            if (nodes.src !== undefined) {
                c.src = nodes.src;
            }
            if (nodes.dst !== undefined) {
                c.dst = nodes.dst;
            }
            c.path = key;
            c.full = f.full;
        }
        f.conflicts.push(c);
        f.known.add(key);
    };
    const recurse = (keys: string[]) =>
        keys.forEach((k) =>
            visit({ ...f, path: [...f.path, k], resolved: { a: step(a, k), b: step(b, k), pa: a, pb: b } })
        );

    const { schema, attrs } = f.ctx;
    const full = ['entities', f.ent.resource_id, ...f.path];
    const at = Number(f.path[f.path.length - 1]);
    if (Array.isArray(pa) && Array.isArray(pb) && at > Math.min(pa.length, pb.length) - 1) {
        report();
    } else if (isEqual(a, b)) {
        f.known.add(key);
    } else if (isWhole(schema, full) || key === 'template_ent_ids') {
        report();
    } else if (isScriptAttr(schema, full)) {
        if (jsonNode(attrs, full, a, b, true)) {
            f.full = nodes;
            recurse((a as unknown[]).map((_, i) => `${i}`));
        } else if (jsonNode(attrs, full, a, b, false)) {
            recurse(Object.keys(a));
        } else {
            report();
        }
    } else if (isMap(a) && isMap(b)) {
        recurse(Object.keys(a));
    } else {
        report();
    }
};

// an entity against its match; every conflict names the entity
const diffEntity = (ent: Entity, roots: Sides, ctx: Ctx) => {
    const conflicts: Conflict[] = [];
    const known = new Set<string>();
    for (const side of ['src', 'dst'] as Side[]) {
        visit({ side, path: [], known, ent, roots, conflicts, ctx });
    }
    conflicts.forEach((c) => {
        c.id = ent.resource_id;
    });
    return conflicts;
};

/**
 * The differences between two instances, or an instance and its template, matching entities by
 * their template entity ids.
 *
 * @param sides - Each side's entities.
 * @param ids - The template ids of instance entities.
 * @param dstFirst - Whether matched conflicts name dst's entities.
 * @returns The conflicts, and the entities only one side has.
 */
export const findConflicts = (sides: Record<Side, RootData>, ids: Ids, dstFirst: boolean) => {
    const seen: Record<string, 1> = {};
    const res: Found = { conflicts: [], added: [], deleted: [], deletedTemplate: {} };

    // with nested instances of one template several entities share a template id; only the one
    // the side maps it to counts
    const templateOf = (side: Side, ent: Entity) => {
        const t = ids.templateOf[ent.resource_id];
        return sides[side].idByTemplate[t] === ent.resource_id && t;
    };

    for (const side of (dstFirst ? ['dst', 'src'] : ['src', 'dst']) as Side[]) {
        sides[side].entities.forEach((ent) => {
            const t = templateOf(side, ent);
            if (t && seen[t]) {
                return;
            }
            if (t) {
                seen[t] = 1;
            }

            const o = other(side);
            const match = t && sides[o].byTemplate[t];
            const roots: Sides = { [side]: ent, [o]: match };
            if (roots.dst && roots.src) {
                res.conflicts.push(...diffEntity(ent, roots, ids.ctx));
            } else if (roots.dst) {
                markDeleted(ent, templateOf('dst', ent) as string, res);
            } else if (roots.src) {
                res.added.push(ent);
            }
        });
    }
    return res;
};

const scriptAttrPaths = (ent: Entity, attrs: ScriptAttrs) => {
    const res: string[][] = [];
    const scripts = (ent.components.script || {}).scripts || {};
    for (const name of Object.keys(scripts)) {
        const values = scripts[name].attributes || {};
        for (const attr of Object.keys(values)) {
            const h = (attrs[name] || {})[attr] || {};
            const pref = ['components', 'script', 'scripts', name, 'attributes', attr];
            if (h.type === 'entity') {
                res.push(pref);
            } else if (isJson(h)) {
                const names = h.schema.filter((f) => f.type === 'entity').map((f) => f.name);
                const v = values[attr];
                const keys = isMap(v) && Object.keys(v);
                const inds =
                    (Array.isArray(v) && v.map((_, i) => `${i}`)) ||
                    (keys && keys.every((k) => /^\d+$/.test(k)) && keys);
                for (const i of inds || [null]) {
                    names.forEach((n) => res.push(pref.concat(i === null ? [n] : [i, n])));
                }
            }
        }
    }
    return res;
};

/**
 * Rewrites an entity's references through a map: component entity fields, entity script
 * attributes and the keys of a nested instance's map.
 *
 * @param ent - The entity, changed in place.
 * @param ctx - The schema and script attributes.
 * @param map - Old id to new.
 * @param links - Whether `parent` and `children` are rewritten too.
 * @returns The paths rewritten.
 */
export const remapRefs = (ent: Entity, ctx: Ctx, map: IdMap, links: boolean) => {
    const paths = Object.keys(ent.components)
        .flatMap((name) => componentEntityFields(ctx.schema, name).map((f) => ['components', name, f]))
        .concat(scriptAttrPaths(ent, ctx.attrs));
    if (links) {
        paths.push(['parent'], ['children']);
    }
    remapAt(ent, paths, map);
    if (ent.template_ent_ids) {
        ent.template_ent_ids = remapKeys(ent.template_ent_ids, map);
    }
    return paths;
};

/**
 * Copies entities under new ids as an instance of a template, its root linked to the template.
 *
 * @param ents - The entities.
 * @param ctx - The schema and script attributes.
 * @param templateId - The template asset id.
 * @returns The copies by id, and their root.
 */
export const instantiate = (ents: Entity[], ctx: Ctx, templateId: number) => {
    const map: IdMap = {};
    const back: IdMap = {};
    let root: Entity;
    const copies = ents.map((src) => {
        const id = map[src.resource_id] || newId();
        const h = clone(src);
        h.resource_id = id;
        map[src.resource_id] = id;
        back[id] = src.resource_id;
        if (!src.parent) {
            root = h;
        }
        return h;
    });
    copies.forEach((h) => remapRefs(h, ctx, map, true));
    root.template_ent_ids = back;
    root.template_id = templateId;
    return { root, entities: entityMap(copies) };
};

const ignore = (c: Conflict, rootId: string, keepNewNulls: boolean) =>
    IGNORE_ALL[c.path] ||
    (c.id === rootId && IGNORE_ROOT[c.path]) ||
    ((!keepNewNulls || !c.newNulls) && isEqual(c.src, c.dst));

/**
 * Readies conflicts for ops: references are remapped into dst's ids, added entities get their
 * own conflicts with their children inserted one by one, conflicts that no longer differ go.
 *
 * @param conflicts - The conflicts, in src's ids.
 * @param added - The entities being added.
 * @param map - Src id to dst id.
 * @param rootId - Dst's root.
 * @param ctx - The schema and script attributes.
 * @param keepNewNulls - Whether a conflict whose remap nulls a reference stays.
 * @returns The conflicts, adds first and deletes last.
 */
export const prepare = (
    conflicts: Conflict[],
    added: Entity[],
    map: IdMap,
    rootId: string,
    ctx: Ctx,
    keepNewNulls: boolean
) => {
    conflicts.forEach((c) => {
        if (c.path === 'parent') {
            c.src = map[c.src as string];
        } else if (isChildren(c)) {
            c.src = remapIds(c.src as string[], map);
            c.serialize = true;
        } else if (c.path === 'template_ent_ids') {
            c.src = c.src && remapKeys(c.src as IdMap, map);
        } else if (!c.missingSrc && /^components/.test(c.path)) {
            // remapped inside a stand-in entity holding just this value
            const orig = clone(c.src);
            const path = toPath(c.path);
            const tmp = {} as Entity;
            setAt(tmp, path, c.src);
            const paths = remapRefs(tmp, ctx, map, false);
            const next = nodeAt(tmp, path);
            c.newNulls = paths.length > 0 && newNulls(orig, next);
            c.src = next;
        }
    });

    added.forEach((ent) => {
        ent.parent = map[ent.parent];
        const children = remapIds(ent.children, map);
        ent.children = [];
        conflicts.push(childrenConflict(children, ent.children, ent.resource_id));
        remapRefs(ent, ctx, map, false);
    });
    added.forEach((ent) => conflicts.push(addConflict(ent)));

    return byKind(conflicts.filter((c) => !ignore(c, rootId, keepNewNulls)));
};

/**
 * What an instance overrides against its template: the conflicts in template ids, the paths they
 * touch per template entity, and the entities and scripts it added or removed.
 *
 * @param store - The entity store.
 * @param rootId - The instance root.
 * @returns The overrides.
 */
export const overridesOf = (store: Ids & { roots: Record<string, RootData>; template: RootData }, rootId: string) => {
    const templateRoot = store.templateOf[rootId];
    const res = findConflicts({ src: store.roots[rootId], dst: store.template }, store, false) as Overrides;
    res.conflicts = prepare(res.conflicts, [], store.templateOf, templateRoot, store.ctx, true);

    res.paths = {};
    res.conflicts.forEach((c) => {
        const t = store.templateOf[c.id];
        const h = res.paths[t] || { all: {}, short: {} };
        h.all[c.path] = 1;
        const s = shortPath(c.path);
        if (s) {
            h.short[s] = 1;
        }
        res.paths[t] = h;
    });
    res.addedIds = entityMap(res.added);
    res.deletedTemplateIds = entityMap(res.deleted);
    res.addedScripts = {};
    res.deletedScripts = {};
    res.conflicts.forEach((c) => {
        const name = matchOf(c.path, SCRIPT_NAME);
        if (name && c.missingDst) {
            res.addedScripts[name] = 1;
        } else if (name && c.missingSrc) {
            res.deletedScripts[name] = 1;
        }
    });
    return res;
};
