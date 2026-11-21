import type { Schema } from '../../editor-api/schema';

export type IdMap = Record<string, string>;

export type ScriptComponent = {
    order?: string[];
    scripts?: Record<string, { attributes?: Record<string, unknown> }>;
};

/**
 * A scene or template entity, as much of it as the template jobs read.
 */
export type Entity = {
    resource_id: string;
    name?: string;
    parent: string | null;
    children: string[];
    components: Record<string, Record<string, unknown>> & { script?: ScriptComponent };
    template_id?: number | null;
    template_ent_ids?: IdMap | null;
    [key: string]: unknown;
};

export type Entities = Record<string, Entity>;

/**
 * A script attribute declaration, as a script asset stores it.
 */
export type AttrDecl = { type?: string; array?: boolean; schema?: { name: string; type?: string }[] };

/**
 * Script name to its attribute declarations.
 */
export type ScriptAttrs = Record<string, Record<string, AttrDecl>>;

/**
 * A scene, or a template's entities standing in for one.
 */
export type SceneDoc = { id: string; entities: Entities; v?: number };

export type TemplateDoc = { id: string; data: { entities: Entities } };

export type ScriptDoc = { id: string; data?: { scripts?: Record<string, { attributes?: Record<string, AttrDecl> }> } };

export type Ctx = { schema: Schema; attrs: ScriptAttrs };

export type Side = 'src' | 'dst';

export type Sides = { src?: unknown; dst?: unknown };

/**
 * A difference between two entities, or an entity one side lacks.
 */
export type Conflict = {
    // identifies conflicts found inside the same array
    key?: string;
    id?: string;
    path?: string;
    src?: unknown;
    dst?: unknown;
    missingSrc?: boolean;
    missingDst?: boolean;
    kind?: 'add' | 'delete';
    serialize?: boolean;
    full?: Sides;
    index?: number;
    newNulls?: boolean;
};

/**
 * One side of a comparison: an instance's or the template's entities, by template entity id.
 */
export type RootData = { entities: Entity[]; byTemplate: Record<string, Entity>; idByTemplate: IdMap };

export type Found = {
    conflicts: Conflict[];
    added: Entity[];
    deleted: Entity[];
    deletedTemplate: IdMap;
};

/**
 * The paths an instance overrides on one template entity.
 */
export type OverridePaths = { all: Record<string, 1>; short: Record<string, 1> };

/**
 * What an instance overrides relative to its template.
 */
export type Overrides = Found & {
    addedIds: Record<string, Entity>;
    deletedTemplateIds: Record<string, Entity>;
    addedScripts: Record<string, 1>;
    deletedScripts: Record<string, 1>;
    paths: Record<string, OverridePaths>;
};

/**
 * The one override an apply-override applies.
 */
export type SingleApply = { override_type?: string; override_path?: string; src_resource_id?: string };

/**
 * A json0 op.
 */
export type Op = { p: (string | number)[]; oi?: unknown; od?: unknown; li?: unknown; ld?: unknown; lm?: number };
