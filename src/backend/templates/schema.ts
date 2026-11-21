import type { Schema } from '../../editor-api/schema';

import { isMap } from './util';

type Node = Record<string, unknown>;

const COMPONENTS = ['entities', '*', 'components'];

// fields of each component that hold an entity reference
const entityFields = new WeakMap<Schema, Map<string, string[]>>();

// a nullable or optional field is an `anyOf` with `null`
const unwrap = (node: unknown) => {
    let v = node;
    while (isMap(v) && Array.isArray(v.anyOf)) {
        const next = (v.anyOf as unknown[]).find((n) => isMap(n) && n.type !== 'null');
        if (!next) {
            break;
        }
        v = next;
    }
    return v;
};

// any key but a path, an operator or an array method names an array element, as hosted resolves
const isIndex = (k: string) => !k.includes('.') && !k.startsWith('$') && !(k in []);

/**
 * The schema node at a path of the catalog, walked as hosted walks its schemas: an unknown node
 * answers for every path below it.
 *
 * @param root - Where to start.
 * @param parts - The path.
 * @returns The node, or null.
 */
const resolve = (root: unknown, parts: string[]) => {
    let cur = root;
    for (const k of parts) {
        const n = unwrap(cur);
        if (k === '' || !isMap(n)) {
            return null;
        }
        if (isMap(n.properties)) {
            if (!Object.hasOwn(n.properties, k)) {
                return null;
            }
            cur = n.properties[k];
        } else if (n.type === 'array') {
            if (!isIndex(k)) {
                return null;
            }
            cur = n.items;
        } else if (isMap(n.additionalProperties)) {
            cur = n.additionalProperties;
        } else if (!n.type && !n.properties && !n.items && !n.anyOf) {
            return cur;
        } else {
            return null;
        }
    }
    return cur;
};

const fields = (node: unknown) => {
    const n = unwrap(node);
    return isMap(n) && isMap(n.properties) ? (n.properties as Record<string, Node>) : {};
};

const mergeMethod = (schema: Schema, path: string[]) => {
    const s = path.join('.');
    const n = s && resolve(schema.getDocument('scene'), s.split('.'));
    return isMap(n) ? n['x-merge-method'] : undefined;
};

/**
 * Whether a scene path is compared as a whole.
 */
export const isWhole = (schema: Schema, path: string[]) => mergeMethod(schema, path) === 'stop_and_report_conflict';

/**
 * Whether a scene path is a script attribute's value.
 */
export const isScriptAttr = (schema: Schema, path: string[]) =>
    mergeMethod(schema, path) === 'merge_entity_script_attributes';

/**
 * A component's fields that reference an entity.
 *
 * @param schema - The schema catalog.
 * @param name - The component name.
 * @returns The field names.
 */
export const componentEntityFields = (schema: Schema, name: string) => {
    let cache = entityFields.get(schema);
    if (!cache) {
        cache = new Map();
        entityFields.set(schema, cache);
    }
    if (!cache.has(name)) {
        const comp = fields(resolve(schema.getDocument('scene'), COMPONENTS))[name];
        const fs = comp ? fields(comp) : {};
        cache.set(
            name,
            Object.keys(fs).filter((f) => fs[f]['x-editor-type'] === 'entity')
        );
    }
    return cache.get(name);
};
