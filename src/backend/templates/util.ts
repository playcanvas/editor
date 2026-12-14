import type { Conflict, Entities, Entity, Found, IdMap, Op } from './types';

export const SCRIPT_ORDER = 'components.script.order';

export const SCRIPT_NAME = /^components\.script\.scripts\.([^.]+)$/;

const LAST_INDEX = /\.(\d+)$/;

// a property of an element of a json array attribute, and the part naming the element
const JSON_ELEMENT_PROP = /^components\.script\.scripts\.[^.]+\.attributes\.[^.]+\.\d+\.[^.]+$/;
const LAST_PROP = /\.[^.]+$/;

const DIGITS = /^\d+$/;

const NULLABLE = new Set(['template_id', 'template_ent_ids']);

/**
 * A failure whose message reaches the page.
 */
export class TemplateError extends Error {
    declare known: boolean;

    // named and shaped as hosted's, since replies carry it
    constructor(message: string) {
        super();
        this.name = 'NormalError';
        this.message = message;
        this.known = true;
    }
}

let gen = () => crypto.randomUUID() as string;

/**
 * Replaces the id generator, so tests can predict the ids the jobs make.
 *
 * @param fn - Returns the next id.
 */
export const setIdGenerator = (fn: () => string) => {
    gen = fn;
};

export const newId = () => gen();

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export const isMap = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Deep equality: `==` on primitives, own enumerable keys on objects, as hosted compares.
 */
export const isEqual = (a: unknown, b: unknown) => {
    if (a === b) {
        return true;
    }
    const ao = typeof a === 'object' && a !== null;
    const bo = typeof b === 'object' && b !== null;
    if (!ao || !bo) {
        return !ao && !bo && (a == b || (Number.isNaN(a as number) && Number.isNaN(b as number)));
    }
    if (Object.prototype.toString.call(a) !== Object.prototype.toString.call(b)) {
        return false;
    }
    if (a instanceof Date) {
        return a.getTime() === (b as Date).getTime();
    }
    if (a instanceof RegExp) {
        return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;
    }
    if (Array.isArray(a)) {
        const bs = b as unknown[];
        return a.length === bs.length && a.every((v, i) => isEqual(v, bs[i]));
    }
    const ka = Object.keys(a);
    const bm = b as Record<string, unknown>;
    return (
        ka.length === Object.keys(bm).length &&
        ka.every(
            (k) => Object.prototype.hasOwnProperty.call(bm, k) && isEqual((a as Record<string, unknown>)[k], bm[k])
        )
    );
};

export const toPath = (s: string) => s.split('.');

export const step = (node: unknown, k: string) =>
    isMap(node) || (Array.isArray(node) && DIGITS.test(k)) ? (node as Record<string, unknown>)[k] : undefined;

export const nodeAt = (node: unknown, path: string[]) => path.reduce(step, node);

// creates the maps on the way, as hosted does
export const setAt = (node: Record<string, unknown>, path: string[], v: unknown) => {
    let cur = node;
    for (const k of path.slice(0, -1)) {
        cur[k] = cur[k] || {};
        cur = cur[k] as Record<string, unknown>;
    }
    cur[path[path.length - 1]] = v;
};

export const setDefault = <T>(h: Record<string, T>, k: string, v: T) => {
    h[k] = h[k] || v;
    return h[k];
};

export const entityMap = (ents: Entity[]) => {
    const h: Entities = {};
    ents.forEach((e) => {
        h[e.resource_id] = e;
    });
    return h;
};

export const invert = (h: IdMap) => {
    const res: IdMap = {};
    Object.keys(h).forEach((k) => {
        res[h[k]] = k;
    });
    return res;
};

export const identity = (h: Record<string, unknown>) => {
    const res: IdMap = {};
    Object.keys(h).forEach((k) => {
        res[k] = k;
    });
    return res;
};

export const combine = (a: IdMap, b: IdMap) => {
    const res: IdMap = {};
    Object.keys(a).forEach((k) => {
        res[k] = b[a[k]];
    });
    return res;
};

export const rootOf = (ents: Entity[]) => ents.find((e) => !e.parent);

export const childEnts = (ent: Entity, byId: Entities) => ent.children.map((id) => byId[id]);

export const withId = (ent: Entity, id: string) => {
    const h = clone(ent);
    h.resource_id = id;
    return h;
};

/**
 * An entity and everything under it, first seen first.
 *
 * @param ent - The entity.
 * @param byId - Where to find its children.
 * @param res - The result so far.
 * @returns The entities, as a list and by id.
 */
export const descendants = (
    ent: Entity | undefined,
    byId: Entities,
    res = { map: {} as Entities, list: [] as Entity[] }
) => {
    const id = ent && ent.resource_id;
    if (id && !res.map[id]) {
        res.map[id] = ent;
        res.list.push(ent);
        ent.children.forEach((c) => descendants(byId[c], byId, res));
    }
    return res;
};

// the instance roots above an entity
export const ancestorRoots = (byId: Entities, id: string) => {
    const res: Entity[] = [];
    let cur = byId[byId[id].parent];
    while (cur) {
        if (cur.template_ent_ids) {
            res.push(cur);
        }
        cur = byId[cur.parent];
    }
    return res;
};

export const addUnique = (list: Entity[], ent: Entity) => {
    if (!list.find((e) => e.resource_id === ent.resource_id)) {
        list.push(ent);
    }
};

export const remapIds = (ids: string[], map: IdMap) => ids.map((v) => map[v] || null);

// references outside the map become null
export const remapAt = (ent: Record<string, unknown>, paths: string[][], map: IdMap) =>
    paths.forEach((path) => {
        const v = nodeAt(ent, path);
        if (v) {
            setAt(ent, path, Array.isArray(v) ? remapIds(v, map) : map[v as string] || null);
        }
    });

// keys a map has no id for get fresh ones, remembered per map so each keeps its own
const freshIds = new WeakMap<IdMap, IdMap>();

export const remapKeys = (h: IdMap, map: IdMap) => {
    const res: IdMap = {};
    Object.keys(h).forEach((k) => {
        let id = map[k];
        if (!id) {
            const fresh = freshIds.get(map) ?? {};
            freshIds.set(map, fresh);
            id = fresh[k] || newId();
            fresh[k] = id;
        }
        res[id] = h[k];
    });
    return res;
};

export const sameList = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export const isReorder = (a: unknown[], b: unknown[]) =>
    a.length === b.length && sameList(a.slice().sort(), b.slice().sort());

// drops the indexes that are the list's tail
const dropTail = (list: unknown[], inds: number[]) => {
    let first = -1;
    let n = list.length - 1;
    for (const i of inds.sort((a, b) => b - a)) {
        if (i !== n) {
            break;
        }
        first = i;
        n--;
    }
    return first >= 0 ? list.slice(0, first) : list;
};

// the order src gives the elements dst also has, with dst's own kept at their indexes
const keySet = (list: string[]) => {
    const h: Record<string, 1> = {};
    list.forEach((s) => {
        h[s] = 1;
    });
    return h;
};

export const syncReorder = (src: string[], dst: string[]) => {
    const inSrc = keySet(src);
    const inDst = keySet(dst);
    const res = src.filter((id) => inDst[id]);
    dst.forEach((id, i) => {
        if (!inSrc[id]) {
            res.splice(i, 0, id);
        }
    });
    return res;
};

export const matchOf = (s: string | undefined, re: RegExp) => {
    const m = re.exec(s);
    return m ? m[1] : null;
};

export const shortPath = (s: string) => JSON_ELEMENT_PROP.test(s) && s.replace(LAST_PROP, '');

export const newNulls = (orig: unknown, next: unknown) =>
    Array.isArray(orig) ? orig.some((v, i) => v && (next as unknown[])[i] === null) : !!orig && next === null;

export const byConflictId = (list: Conflict[]) => {
    const h: Record<string, Conflict> = {};
    list.forEach((c) => {
        h[c.id] = c;
    });
    return h;
};

export const findConflict = (list: Conflict[], id: string, path: string) =>
    list.find((c) => c.id === id && c.path === path);

export const isChildren = (c: Conflict) => c.path === 'children';

export const isScriptOrder = (c: Conflict) => c.path === SCRIPT_ORDER;

export const addToChildren = (c: Conflict, id: string) => {
    const i = (c.src as string[]).indexOf(id);
    c.src = (c.dst as string[]).slice();
    (c.src as string[]).splice(i, 0, id);
};

export const removeFromChildren = (c: Conflict, id: string) => {
    c.src = (c.dst as string[]).filter((v) => v !== id);
};

export const addConflict = (ent: Entity): Conflict => ({ src: ent, id: ent.resource_id, kind: 'add' });

export const deleteConflict = (ent: Entity): Conflict => ({ dst: ent, id: ent.resource_id, kind: 'delete' });

export const childrenConflict = (src: unknown[], dst: unknown[], id: string): Conflict => ({
    path: 'children',
    serialize: true,
    src,
    dst,
    id
});

export const parentConflict = (src: string, dst: string | null, id: string): Conflict => ({
    path: 'parent',
    src,
    dst,
    id
});

export const mapConflict = (id: string, src: IdMap, dst: IdMap): Conflict => ({
    path: 'template_ent_ids',
    src,
    dst,
    id
});

export const markDeleted = (ent: Entity, templateId: string, found: Found) => {
    found.deletedTemplate[ent.resource_id] = templateId;
    found.deleted.push(ent);
};

// adds first, deletes last, so pages see a consistent hierarchy
export const byKind = (list: Conflict[]) =>
    list
        .filter((c) => c.kind === 'add')
        .concat(list.filter((c) => !c.kind))
        .concat(list.filter((c) => c.kind === 'delete'));

export const pushTo = (h: Record<string, Conflict[]>, k: string, list: Conflict[]) => {
    (h[k] = h[k] || []).push(...list);
};

// list ops turning dst into src, deletes first
const arrayOps = (srcList: unknown[] | undefined, dstList: unknown[] | undefined, path: (string | number)[]) => {
    const ops: Op[] = [];
    let src = srcList || [];
    let dst = dstList || [];
    const strs = src.every((s) => typeof s === 'string') && dst.every((s) => typeof s === 'string');
    if (strs) {
        src = src.slice();
        dst = dst.slice();
    }

    const counts: Record<string, number> = {};
    (src as string[]).forEach((s) => {
        counts[s] = (counts[s] || 0) + 1;
    });
    const rm: number[] = [];
    if (strs) {
        (dst as string[]).forEach((s, i) => {
            if (counts[s]) {
                counts[s]--;
            } else {
                rm.push(i);
            }
        });
    } else {
        dst.forEach((_, i) => rm.push(i));
    }
    rm.reverse().forEach((i) => {
        ops.push({ p: path.concat([i]), ld: dst[i] });
        dst.splice(i, 1);
    });

    for (let i = 0; i < src.length; i++) {
        const j = strs ? dst.indexOf(src[i], i) : -1;
        if (j === -1) {
            ops.push({ p: path.concat([i]), li: src[i] });
            dst.splice(i, 0, src[i]);
        } else if (j !== i) {
            ops.push({ p: path.concat([j]), lm: i });
            const v = dst[j];
            for (let k = j; k > i; k--) {
                dst[k] = dst[k - 1];
            }
            dst[i] = v;
        }
    }
    return ops;
};

// conflicts inside the same array become one conflict on the whole array
const groupArrays = (list: Conflict[]) => {
    const groups: Record<string, Conflict[]> = {};
    const used: Record<string, 1> = {};
    const res: Conflict[] = [];
    const arrayPath = (c: Conflict) => c.path.replace(LAST_INDEX, '');

    list.forEach((c) => {
        const s = c.full && matchOf(c.path, LAST_INDEX);
        if (s) {
            c.index = parseInt(s, 10);
        }
        if (c.index !== undefined && c.id) {
            (groups[[c.id, arrayPath(c)].join('.')] ??= []).push(c);
        }
    });

    Object.values(groups).forEach((group) => {
        group.forEach((c) => {
            used[c.key] = 1;
        });
        const c = clone(group[0]);
        c.key = newId();
        res.push(c);
        c.serialize = true;
        c.path = arrayPath(c);
        c.dst = c.full.dst;
        const src = clone(c.dst) as unknown[];
        group
            .filter((g) => !g.missingSrc)
            .forEach((g) => {
                src[g.index] = g.src;
            });
        c.src = dropTail(
            src,
            group.filter((g) => g.missingSrc).map((g) => g.index)
        );
    });

    list.forEach((c) => {
        if (!used[c.key]) {
            res.push(c);
        }
    });
    return res;
};

/**
 * The json0 ops that apply conflicts, list deletes first so pages show them live.
 *
 * @param list - The conflicts.
 * @param start - Where the entities live in the document.
 * @returns The ops.
 */
export const toOps = (list: Conflict[], start: string[]) => {
    const ops: Op[] = [];
    groupArrays(list).forEach((c) => {
        const p = (c.id ? [...start, 'entities', c.id] : start).concat((c.path && toPath(c.path)) || []);
        if (c.serialize) {
            ops.push(...arrayOps(c.src as unknown[], c.dst as unknown[], p));
            return;
        }
        const op: Op = { p };
        if (c.src === undefined && NULLABLE.has(c.path)) {
            op.oi = null;
        } else if (c.src !== undefined) {
            op.oi = c.src;
        }
        if (c.dst !== undefined) {
            op.od = c.dst;
        }
        ops.push(op);
    });
    return ops.filter((op) => op.ld).concat(ops.filter((op) => !op.ld));
};
