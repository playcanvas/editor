import type { Schema } from '../editor-api/schema';

export type Entity = {
    name: string;
    resource_id: string;
    parent: string | null;
    children: string[];
    template_ent_ids?: Record<string, string> | null;
    components?: Record<string, Record<string, unknown>>;
    [key: string]: unknown;
};

export type Entities = Record<string, Entity>;

// the hosted starter scene (`default-scene.ts`): each child of Root, its transform, and where its
// components differ from the schema defaults
const STARTER = [
    { name: 'Camera', position: [4, 3.5, 4], rotation: [-30, 45, 0], scale: [1, 1, 1], components: { camera: {} } },
    {
        name: 'Light',
        position: [2, 2, -2],
        rotation: [45, 135, 0],
        scale: [1, 1, 1],
        components: { light: { castShadows: true } }
    },
    {
        name: 'Box',
        position: [0, 0.5, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        components: { render: { type: 'box', materialAssets: [null] } }
    },
    {
        name: 'Plane',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [8, 1, 8],
        components: { render: { type: 'plane', materialAssets: [null] } }
    }
];

const uuid = () => crypto.randomUUID();

export const node = (name: string, id: string, parent: string | null) => ({
    name,
    parent,
    resource_id: id,
    tags: [] as string[],
    enabled: true,
    template: null,
    template_id: null,
    template_ent_ids: null,
    children: [] as string[]
});

/**
 * The Root, Camera, Light, Box and Plane hierarchy a new hosted scene starts with.
 *
 * @param schema - The editor schema.
 * @param newId - Makes a resource id.
 * @returns The entities, keyed by resource id.
 */
export const starterEntities = (schema: Schema, newId: () => string = uuid) => {
    const root = {
        ...node('Root', newId(), null),
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        components: {}
    };
    const kids = STARTER.map(({ name, components, ...transform }) => ({
        ...node(name, newId(), root.resource_id),
        ...transform,
        components: Object.fromEntries(
            Object.entries(components).map(([type, extra]) => [
                type,
                { ...schema.components.getDefaultData(type), ...extra }
            ])
        )
    }));
    root.children = kids.map((e) => e.resource_id);
    return Object.fromEntries([root, ...kids].map((e) => [e.resource_id, e])) as Entities;
};

/**
 * @param schema - The editor schema.
 * @returns The settings a new hosted scene starts with.
 */
export const starterSettings = (schema: Schema) => ({
    physics: schema.scene.getDefaultPhysicsSettings(),
    render: schema.scene.getDefaultRenderSettings(),
    priority_scripts: null
});

/**
 * Copies a scene's hierarchy under new resource ids, as hosted `Scene.duplicateHierarchy()` does:
 * parents, children, component entity fields, script attributes and template instance ids are
 * remapped into the copy. References to entities outside the scene are kept.
 *
 * @param entities - The source entities, which are not modified.
 * @param schema - The editor schema.
 * @param newId - Makes a resource id.
 * @returns The copy, keyed by the new resource ids.
 */
export const duplicateEntities = (entities: Entities, schema: Schema, newId: () => string = uuid) => {
    const ids = new Map(Object.keys(entities).map((id) => [id, newId()]));
    const fields = new Map(schema.components.list().map((c) => [c, schema.components.getFieldsOfType(c, 'entity')]));

    // any string naming a copied entity, at any depth
    const remap = (v: unknown): unknown => {
        if (typeof v === 'string') {
            return ids.get(v) ?? v;
        }
        if (Array.isArray(v)) {
            return v.map(remap);
        }
        return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)])) : v;
    };

    const out: Entities = {};
    for (const src of Object.values(structuredClone(entities))) {
        const e = { ...src, resource_id: ids.get(src.resource_id), parent: remap(src.parent) as string | null };
        e.children = src.children.map((id) => ids.get(id) ?? id);

        if (src.template_ent_ids) {
            e.template_ent_ids = Object.fromEntries(
                Object.entries(src.template_ent_ids)
                    .filter(([id]) => ids.has(id))
                    .map(([id, tpl]) => [ids.get(id), tpl])
            );
        }

        for (const [type, data] of Object.entries(e.components ?? {})) {
            for (const field of fields.get(type) ?? []) {
                if (field in data) {
                    data[field] = remap(data[field]);
                }
            }
        }

        // scripts 2.0 keep attributes by name, legacy scripts in a list; both hold references as strings
        const scripts = e.components?.script?.scripts as Record<string, { attributes?: unknown }> | undefined;
        for (const script of Object.values(scripts ?? {})) {
            if (script?.attributes) {
                script.attributes = remap(script.attributes);
            }
        }

        out[e.resource_id] = e;
    }
    return out;
};

/**
 * The camera state hosted's realtime server stores the first time a user opens a scene.
 *
 * @param schema - The editor schema.
 * @param scene - The scene id.
 * @param user - The user id.
 * @returns The `user_data` document.
 */
export const userData = (schema: Schema, scene: number, user: number) => {
    // the Schema API only exposes asset/scene/settings, so read user_data's default off the catalog
    const docs = schema.schema.documents as { user_data: { properties: { cameras: { default: unknown } } } };
    return {
        user,
        scene,
        accessed_at: new Date().toISOString(),
        cameras: structuredClone(docs.user_data.properties.cameras.default)
    };
};
