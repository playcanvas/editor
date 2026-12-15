import { readFileSync } from 'fs';

import type { Ctx, Entities, Entity, IdMap, ScriptAttrs } from '../../../../src/backend/templates/types';
import { setIdGenerator } from '../../../../src/backend/templates/util';
import { Schema } from '../../../../src/editor-api/schema';

export const schema = new Schema(JSON.parse(readFileSync('src/json/editor-schema.json', 'utf8')));

export const ATTRS: ScriptAttrs = {
    mover: { speed: { type: 'number' }, target: { type: 'entity' }, targets: { type: 'entity', array: true } },
    cfg: {
        point: {
            type: 'json',
            schema: [
                { name: 'ent', type: 'entity' },
                { name: 'n', type: 'number' }
            ]
        },
        list: {
            type: 'json',
            array: true,
            schema: [
                { name: 'ent', type: 'entity' },
                { name: 'n', type: 'number' }
            ]
        }
    }
};

export const ctx = (attrs: ScriptAttrs = ATTRS): Ctx => ({ schema, attrs });

/**
 * A plain entity.
 *
 * @param id - Its id.
 * @param parent - Its parent's id.
 * @param children - Its children's ids.
 * @param extra - Fields to set.
 * @returns The entity.
 */
export const ent = (
    id: string,
    parent: string | null,
    children: string[] = [],
    extra: Partial<Entity> = {}
): Entity => ({
    name: id,
    resource_id: id,
    parent,
    children,
    position: [0, 0, 0],
    components: {},
    ...extra
});

export const entities = (...list: Entity[]) => {
    const h: Entities = {};
    list.forEach((e) => {
        h[e.resource_id] = e;
    });
    return h;
};

/**
 * Copies a template's entities as an instance under a parent, ids prefixed.
 *
 * @param prefix - The instance's id prefix.
 * @param templateId - The template asset id.
 * @param tpl - The template's entities.
 * @param parent - The instance's parent.
 * @returns The instance's entities.
 */
export const instanceOf = (prefix: string, templateId: number, tpl: Entities, parent: string) => {
    const map: IdMap = {};
    Object.keys(tpl).forEach((id) => {
        map[id] = `${prefix}-${id}`;
    });
    const list = Object.values(structuredClone(tpl)).map((e) => {
        e.resource_id = map[e.resource_id];
        e.parent = e.parent ? map[e.parent] : parent;
        e.children = e.children.map((c) => map[c]);
        return e;
    });
    const root = list.find((e) => e.parent === parent);
    root.template_id = templateId;
    root.template_ent_ids = {};
    Object.keys(map).forEach((t) => {
        root.template_ent_ids[map[t]] = t;
    });
    return entities(...list);
};

// predictable ids, from `id-1` on
export const countIds = () => {
    let n = 0;
    setIdGenerator(() => `id-${++n}`);
    return () => n;
};

export const randomIds = () => setIdGenerator(() => crypto.randomUUID());
