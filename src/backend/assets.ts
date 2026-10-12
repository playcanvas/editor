import type ShareDB from 'sharedb';

import { API_PATH, BASE_HREF } from '@/common/base-href';

import { animationMeta, glbJson, gsplatMeta, isNormalMap, modelMeta, pngInfo, textureMetaOps } from './asset-meta';
import { variantOpt } from './basisu';
import { BRANCH_ID, PROJECT_ID, PROJECT_SETTINGS_ID, PROJECT_USER_SETTINGS_ID, USER_ID, schema } from './config-base';
import type { FloatImage } from './hdr';
import { job } from './jobs';
import { mapLimit } from './map-limit';
import { node } from './scene-data';
import { sceneIds } from './scenes';
import { peek, submitAt } from './store';
import { initTemplateJobs, templateUpdate } from './template-jobs';
import { decodeTga } from './tga';
import type { RestReply } from './worker-client';

// item id, sharedb doc id and unique id are all the same number here; starts above the seeded ids
const FIRST_ID = 100;

// extensions the backend treats as already-converted, i.e. not a source asset. mirrors
// `TARGET_EXTENSIONS` in hosted's shared libs
const TARGET_EXTENSIONS = new Set([
    '.jpg',
    '.jpeg',
    '.png',
    '.webp',
    '.avif',
    '.gif',
    '.m4a',
    '.mp3',
    '.mp4',
    '.ogg',
    '.opus',
    '.wav',
    '.vert',
    '.frag',
    '.glsl',
    '.atlas',
    '.html',
    '.css',
    '.json',
    '.js',
    '.mjs',
    '.xml',
    '.txt',
    '.wasm',
    '.ply',
    '.sog'
]);

const MIME: Record<string, string> = {
    '.css': 'text/css',
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.mjs': 'text/javascript',
    '.txt': 'text/plain'
};

const SCRIPT_DATA = { order: 100, scripts: {}, lastParsedHash: '0' };

// the type an uploaded file gets from its extension, mirroring `TYPE_TO_EXT` in hosted's shared
// libs
const EXT_TYPE: Record<string, string> = Object.fromEntries(
    Object.entries({
        script: ['.mjs', '.js'],
        scene: ['.fbx', '.dae', '.obj', '.3ds', '.glb'],
        text: ['.txt', '.xml', '.atlas'],
        html: ['.html'],
        css: ['.css'],
        json: ['.json'],
        texture: ['.tif', '.tga', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.dds', '.hdr', '.exr', '.webp', '.avif'],
        audio: ['.m4a', '.mp3', '.mp4', '.ogg', '.opus', '.wav'],
        shader: ['.glsl', '.frag', '.vert'],
        font: ['.ttf', '.otf', '.ttc', '.dfont'],
        wasm: ['.wasm'],
        gsplat: ['.ply', '.sog']
    }).flatMap(([type, exts]) => exts.map((ext) => [ext, type]))
);

// the types whose declared type survives an upload; `Asset.create()` retypes every other file
const KEPT_TYPES = new Set(['cubemap', 'model', 'textureatlas', 'gsplat', 'font']);

// the `data` the hosted `asset-create` job starts these types with
const TEXTURE_DATA = {
    addressu: 'repeat',
    addressv: 'repeat',
    minfilter: 'linear_mip_linear',
    magfilter: 'linear',
    anisotropy: 1,
    rgbm: false,
    srgb: true,
    mipmaps: true
};
const DATA_DEFAULTS: Record<string, Record<string, unknown>> = {
    texture: TEXTURE_DATA,
    textureatlas: { ...TEXTURE_DATA, mipmaps: false, frames: {} },
    wasm: { moduleName: '', glueScriptId: null, fallbackScriptId: null }
};

const COMPRESS = {
    alpha: false,
    normals: false,
    dxt: false,
    pvr: false,
    pvrBpp: 4,
    etc1: false,
    etc2: false,
    basis: false,
    quality: 128
};

// the formats the hosted `texture-compress` job takes, of which only basis compresses here
const COMPRESS_FORMATS = ['dxt', 'pvr', 'etc1', 'etc2', 'basis'];

// the largest side the hosted `texture-compress` job accepts
const MAX_COMPRESS_SIZE = 4096;

// texture meta reads in flight at once during a model import, each a blob and an image decode
const META_CONCURRENCY = 16;

// printable ascii, the characters a font gets when the upload names none
const FONT_CHARS = String.fromCharCode(...Array.from({ length: 0x7f - 0x20 }, (_, i) => 0x20 + i));

// the entity fields that link an instance to its template
const TEMPLATE_FIELDS = ['template_id', 'template_ent_ids'];

// the asset types the code editor opens, each backed by a `documents` doc holding its file as text.
// mirrors hosted's realtime server
const TEXT_TYPES = new Set(['css', 'html', 'json', 'script', 'shader', 'text']);

// the js type a declared attribute default must have to be usable, and the value used when it
// hasn't one. both mirror `ATTR_DECL_TO_JS_TYPE` / `ATTR_TYPE_TO_DEFAULT` in hosted's script
// attribute utils, including the types missing from either map
const ATTR_JS_TYPE: Record<string, string> = {
    boolean: 'boolean',
    number: 'number',
    string: 'string',
    json: 'object',
    asset: 'number',
    entity: 'string',
    rgb: 'object',
    rgba: 'object',
    vec2: 'object',
    vec3: 'object',
    vec4: 'object',
    curve: 'object',
    gradient: 'object'
};

const ATTR_DEFAULT: Record<string, unknown> = {
    boolean: false,
    number: 0,
    slider: 0,
    string: '',
    json: {},
    asset: null,
    entity: null,
    rgb: [1, 1, 1],
    rgba: [1, 1, 1, 1],
    vec2: [0, 0],
    vec3: [0, 0, 0],
    vec4: [0, 0, 0, 0],
    curve: { keys: [0, 0], type: 4 },
    curveset: { keys: [], type: 4 },
    gradient: { type: 4, keys: [], betweenCurves: false }
};

const ENT_SCRIPTS_PATH = ['components', 'script', 'scripts'];

// the non-source types hosted downloads as a zip it builds, which local mode has no job for
const ARCHIVE_TYPES = new Set(['bundle', 'material', 'model', 'cubemap', 'font']);

const NOT_FOUND: RestReply = { status: 404, body: { error: 'asset not found' } };

// the model formats the wasm build of fact reads, with its gltf, ufbx, collada, 3ds and dxf readers
const SCENE_READERS = new Set(['.glb', '.gltf', '.fbx', '.obj', '.dae', '.3ds', '.dxf']);

// the fact options `scene-meta` uses when the user's pipeline settings lack one
const FACT_DEFAULTS = {
    useGlb: false,
    useContainers: false,
    meshCompression: 'none',
    dracoMeshSize: 0.5,
    animSampleRate: 10,
    animCurveTolerance: 0,
    animEnableCubic: false,
    animUseFbxFilename: false,
    unwrapUv: false,
    unwrapUvTexelsPerMeter: 16,
    importMorphNormals: true,
    useUniqueIndices: false
};

// the texture formats an import keeps, as `getTextureOptions` does; everything else becomes jpeg or png
const KEPT_TEXTURE_FORMATS = new Set(['gif', 'avif', 'webp']);

// the formats a resize can encode, which `convertToBlob` would otherwise silently turn into png
const ENCODABLE_FORMATS = new Set(['jpeg', 'png', 'webp']);

// the float decoders by meta format, for the sources `getTextureOptions` converts to rgbm png when
// their depth is above 8
const FLOAT_DECODERS: Record<string, (bytes: Uint8Array) => Promise<FloatImage>> = {
    hdr: (bytes) => job('hdr', bytes),
    exr: (bytes) => job('exr', bytes),
    tiff: async (bytes) => {
        const { width, height, float } = await job('tif', bytes);
        return { width, height, data: float };
    }
};

// the texture sources hosted can't read, which it keeps without meta, target or error
const UNREAD_TEXTURES = new Set(['.dds']);

// the store items `project:module:addModule` imports by name, vendored in `static/module` as
// `<file>.js` (fallback), `<file>.wasm.js` (glue) and `<file>.wasm.wasm`
const STORE_MODULES = [
    { id: 1, name: 'ammo.js', moduleName: 'Ammo', file: 'ammo' },
    { id: 2, name: 'basis.js', moduleName: 'BASIS', file: 'basis' },
    { id: 3, name: 'draco.js', moduleName: 'DracoDecoderModule', file: 'draco' }
];

export type Part = { filename: string; type: string; bytes: ArrayBuffer };

export type Form = Record<string, string | Part>;

// the client-side connection type, which is what `Backend.connect()` hands back
type Conn = ReturnType<ShareDB['connect']>;

type Entry = {
    doc: ReturnType<Conn['get']>;
    created: string;
    part?: Part;
    thumbs?: Record<string, ArrayBuffer>;
    // compressed files by format, as `file.variants` names them
    variants?: Record<string, Part>;
};

type ParsedAttr = {
    name?: string;
    type?: string;
    array?: boolean;
    default?: unknown;
    // a curve declares its parameters as a channel string ('rgb') or a list of curve names
    color?: string;
    curves?: string[];
    enum?: Record<string, unknown>[];
    schema?: ParsedAttr[];
};

type StoredAttr = Omit<ParsedAttr, 'enum' | 'schema'> & {
    enum?: { order: string[]; options: Record<string, unknown> };
    schema?: StoredAttr[];
};

type ParsedScript = { attributesOrder?: string[]; attributes: Record<string, ParsedAttr> };

type StoredScript = { attributesOrder?: string[]; attributes: Record<string, StoredAttr> };

// as much of a scene document's entity node as the script tasks read
type SceneEntity = {
    resource_id: string;
    components?: { script?: { scripts?: Record<string, { attributes?: Record<string, unknown> }> } };
};

/** The `parse_result` the esm/classic script parsers hand to the `script-attributes` pipeline job. */
export type ParseResult = { scripts: Record<string, ParsedScript>; loading: boolean };

const assets = new Map<number, Entry>();

// settles once an asset's `documents` doc exists
const documents = new Map<number, Promise<void>>();

let next = FIRST_ID;
let conn: Conn;
let broadcast: (name: string, data: unknown) => void;

const str = (form: Form, key: string) => (typeof form[key] === 'string' ? (form[key] as string) : undefined);

const part = (form: Form, key: string) => (typeof form[key] === 'object' ? (form[key] as Part) : undefined);

const extension = (name: string) => {
    const i = name.lastIndexOf('.');
    return i === -1 ? '' : name.slice(i).toLowerCase();
};

const digest = async (bytes: ArrayBuffer) => {
    const out = await crypto.subtle.digest('SHA-1', bytes);
    return [...new Uint8Array(out)]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 32);
};

/**
 * Renders a texture's thumbnails the way the hosted `texture-thumbnails` job does: squashed to each
 * square size, rgbm decoded, as quality 75 jpegs, whose encoder flattens alpha onto black as the
 * job does.
 *
 * @param data - The asset document.
 * @param stored - The asset's file.
 * @param float - The float source an rgbm target was made from, which the job tonemaps instead.
 * @returns The jpeg bytes by size name, or undefined for a type the job skips or a file the
 * browser can't decode.
 */
const thumbnails = async (data: Record<string, unknown>, stored?: Part, float?: FloatImage) =>
    (data.type !== 'texture' && data.type !== 'textureatlas') || data.source || !stored
        ? undefined
        : job('thumbnails', stored, !!(data.data as { rgbm?: boolean } | null)?.rgbm, float);

const wait = (fn: (cb: (err: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

const path = (parent: number | null): number[] =>
    parent ? [...((assets.get(parent)?.doc.data.path as number[]) ?? []), parent] : [];

const fileUrl = (id: number, filename: string) =>
    `${API_PATH}assets/${id}/file/${encodeURIComponent(filename)}?branchId=${BRANCH_ID}`;

/**
 * Renders an asset the way the backend's `Asset.render()` does for the editor: the live sharedb
 * document (so ops applied by any page are reflected) under the REST envelope.
 *
 * @param id - The asset id.
 * @returns The asset JSON.
 */
const render = (id: number) => {
    const { doc, created } = assets.get(id);
    const d = doc.data;
    return {
        id,
        uniqueId: id,
        createdAt: created,
        modifiedAt: new Date().toISOString(),
        name: d.name,
        type: d.type,
        scope: d.scope,
        source: d.source,
        tags: d.tags,
        task: d.task,
        taskInfo: d.taskInfo,
        preload: d.preload,
        exclude: d.exclude,
        data: d.data,
        i18n: d.i18n,
        hasThumbnail: d.has_thumbnail,
        file: d.file && { ...d.file, url: fileUrl(id, d.file.filename) },
        parent: d.path.length ? d.path[d.path.length - 1] : null
    };
};

const submit = (id: number, op: object[]) => wait((cb) => assets.get(id).doc.submitOp(op, {}, cb));

const importError = async (id: number, err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    const d = assets.get(id)?.doc.data;
    if (d) {
        await submit(id, [
            { p: ['task'], oi: 'failed', od: d.task },
            { p: ['taskInfo'], oi: message, od: d.taskInfo }
        ]);
    }
    console.error('local asset import failed', err);
    return message;
};

const submitDoc = (doc: Entry['doc'], ops: object[]) =>
    ops.length ? wait((cb) => doc.submitOp(ops, {}, cb)) : undefined;

// every scene's latest snapshot, by reference: a job reads it and submits at its version
const fetchScenes = () =>
    sceneIds().map((sceneId) => ({ id: `${sceneId}`, ...(peek('scenes', `${sceneId}`) as { v: number; data: any }) }));

const submitScene = (scene: { id: string; v: number }, ops: object[]) =>
    ops.length ? submitAt('scenes', scene.id, scene.v, ops) : undefined;

/**
 * Edits the project's script loading order, as the hosted asset jobs do for every project not on
 * legacy scripts. Ids are stored as numbers.
 *
 * @param edit - Builds the ops from the current order.
 */
const scriptOrder = async (edit: (order: number[]) => object[]) => {
    const doc = conn.get('settings', PROJECT_SETTINGS_ID);
    await wait((cb) => doc.fetch(cb));
    if (!doc.data || doc.data.useLegacyScripts) {
        return;
    }

    const ops = edit(doc.data.scripts);
    if (ops.length) {
        await wait((cb) => doc.submitOp(ops, {}, cb));
    }
};

const orderAdd = (id: number) =>
    scriptOrder((order) => (order.includes(id) ? [] : [{ p: ['scripts', order.length], li: id }]));

const orderRemove = (ids: Set<number>) =>
    scriptOrder((order) => {
        const next = order.filter((id) => !ids.has(id));
        return next.length === order.length ? [] : [{ p: ['scripts'], od: order, oi: next }];
    });

/**
 * Keeps a script in the loading order while it is preloaded, as hosted's realtime server does when a page
 * toggles `preload`.
 *
 * @param id - The asset id.
 * @param doc - The asset document.
 */
const watchPreload = (id: number, doc: Entry['doc']) => {
    doc.on('op', (ops: { p: unknown[]; oi?: unknown }[]) => {
        const op = ops.find((o) => o.p[0] === 'preload' && 'oi' in o);
        if (!op || doc.data.type !== 'script') {
            return;
        }
        (op.oi ? orderAdd(id) : orderRemove(new Set([id]))).catch((err: unknown) =>
            console.error('local script order failed', err)
        );
    });
};

// hosted's realtime server stores documents with LF line endings
const textOf = (part?: Part) => (part ? new TextDecoder().decode(part.bytes) : '').replace(/\r\n?/g, '\n');

// a document's latest snapshot, since pages submit ops on their own connections
const fetchDocument = async (id: number) => {
    await documents.get(id);
    const doc = conn.get('documents', `${id}`);
    await wait((cb) => doc.fetch(cb));
    return doc;
};

/**
 * Gives the asset store the connection it creates and mutates documents on, plus the channel it
 * announces changes over. Runs once, from the worker's own scope.
 *
 * @param connection - A backend connection, independent of the pages'.
 * @param send - Broadcasts a messenger message to every connected page.
 */
export const initAssets = (connection: Conn, send: typeof broadcast) => {
    conn = connection;
    broadcast = send;
    initTemplateJobs(connection, send, {
        schema,
        projectId: PROJECT_ID,
        branchId: BRANCH_ID,
        assets: () => [...assets].map(([id, { doc }]) => [id, doc.data]),
        sceneIds
    });
};

/**
 * @returns The ids to continue from and when each asset was created, for storage.
 */
export const assetState = () => ({
    next,
    created: Object.fromEntries([...assets].map(([id, { created }]) => [id, created]))
});

/**
 * @returns Every asset's file fields, which storage compares by reference to find what changed.
 */
export const assetFiles = () =>
    [...assets].map(([id, { part, thumbs, variants }]) => [id, { part, thumbs, variants }] as [number, Record<string, unknown>]);

/**
 * Rebuilds the store from a stored Sandbox whose documents the backend already holds, before any
 * page connects.
 *
 * @param ids - The stored asset ids.
 * @param texts - The ids of the stored `documents` docs.
 * @param state - What `assetState()` returned when it was stored.
 * @param files - Each asset's stored file fields.
 */
export const assetRestore = async (
    ids: number[],
    texts: number[],
    state: { next?: number; created?: Record<string, string> },
    files: Map<number, Partial<Pick<Entry, 'part' | 'thumbs' | 'variants'>>>
) => {
    const docs = await Promise.all(
        ids.map(async (id) => {
            const doc = conn.get('assets', `${id}`);
            await wait((cb) => doc.subscribe(cb));
            return doc;
        })
    );

    // in id order, which is the order they were created in
    ids.forEach((id, i) => {
        watchPreload(id, docs[i]);
        assets.set(id, { doc: docs[i], created: state.created?.[id] ?? new Date().toISOString(), ...files.get(id) });
        next = Math.max(next, id + 1);
    });
    next = Math.max(next, state.next ?? 0);

    for (const id of texts) {
        documents.set(id, Promise.resolve());
    }
};

/**
 * Creates an asset the seeded project already has, before any page connects, so nothing is
 * announced. Later ids start above it.
 *
 * @param id - The asset id.
 * @param data - The asset document.
 * @param stored - The asset's file, if it has one.
 */
export const assetImport = async (id: number, data: Record<string, unknown>, stored?: Part) => {
    const thumbs = await thumbnails(data, stored);
    const doc = conn.get('assets', `${id}`);
    await wait((cb) => doc.create({ ...data, has_thumbnail: !!thumbs }, cb));
    await wait((cb) => doc.subscribe(cb));
    watchPreload(id, doc);

    assets.set(id, { doc, created: new Date().toISOString(), part: stored, thumbs });
    next = Math.max(next, id + 1);
};

/**
 * Stores a new asset document, keeps a preloaded script in the loading order, and announces it as
 * the hosted create jobs do.
 *
 * @param id - The new asset id.
 * @param data - The asset document.
 * @param stored - The asset's file, if it has one.
 * @param float - The float source of an rgbm texture, for its thumbnails.
 */
const insert = async (id: number, data: Record<string, unknown>, stored?: Part, float?: FloatImage) => {
    const created = new Date().toISOString();

    // rendered before the doc exists, so a page never asks for a thumbnail that isn't there yet
    const thumbs = await thumbnails(data, stored, float);
    const doc = conn.get('assets', `${id}`);
    await wait((cb) => doc.create({ ...data, has_thumbnail: !!thumbs }, cb));
    await wait((cb) => doc.subscribe(cb));
    watchPreload(id, doc);

    assets.set(id, { doc, created, part: stored, thumbs });

    if (data.type === 'script' && data.preload) {
        await orderAdd(id);
    }

    broadcast('asset.new', {
        asset: {
            id: `${id}`,
            branchId: BRANCH_ID,
            type: data.type,
            source: data.source,
            status: 'complete',
            source_asset_id: data.source_asset_id === null ? null : String(data.source_asset_id),
            createdAt: created
        }
    });
};

/**
 * A new asset document: the fields every hosted create job writes, under the given ones.
 *
 * @param id - The new asset id.
 * @param fields - The document's own fields.
 * @returns The asset document.
 */
const newDoc = (id: number, fields: Record<string, unknown>) => ({
    branch_id: BRANCH_ID,
    checkpoint_id: 0,
    data: null,
    has_thumbnail: false,
    file: null,
    immutable_backup: null,
    item_id: `${id}`,
    license: null,
    i18n: {},
    meta: null,
    path: [],
    preload: false,
    exclude: false,
    region: null,
    revision: 1,
    same_as_backup: 0,
    scope: { type: 'project', id: PROJECT_ID },
    source: false,
    source_asset_id: null,
    tags: [],
    task: null,
    taskInfo: null,
    user_id: USER_ID,
    ...fields
});

/**
 * Creates an asset from a `POST /api/assets` form, mirroring the field handling of the backend's
 * `Asset.create()` and the document shape of `pipeline.asset.create`.
 *
 * @param form - The multipart fields.
 * @returns The created asset JSON.
 */
export const assetCreate = async (form: Form): Promise<RestReply> => {
    const upload = part(form, 'file');
    const ext = upload ? extension(upload.filename) : '';
    const declared = str(form, 'type');
    const type = upload && !KEPT_TYPES.has(declared) ? (EXT_TYPE[ext] ?? 'binary') : declared;
    const name = str(form, 'name') ?? upload?.filename;
    const source = upload ? type !== 'binary' && !TARGET_EXTENSIONS.has(ext) : type === 'folder';
    const parent = form.parent ? Number(form.parent) : null;
    const tags = str(form, 'tags');
    const sourceAssetId = str(form, 'source_asset_id');

    if (parent !== null && assets.get(parent)?.doc.data.type !== 'folder') {
        return { status: 404, body: { error: 'parent folder is not found' } };
    }

    const rawData = str(form, 'data');
    let data = rawData ? JSON.parse(rawData) : type === 'script' ? { ...SCRIPT_DATA } : null;
    const rawMeta = str(form, 'meta');
    let meta = rawMeta ? JSON.parse(rawMeta) : null;

    // the defaults the hosted `asset-create` job fills in, under what the caller sent
    if (DATA_DEFAULTS[type]) {
        const srgb = data?.srgb ?? meta?.srgb;
        data = { ...DATA_DEFAULTS[type], ...(srgb !== undefined && { srgb }), ...data };
    }
    if ((type === 'texture' || type === 'textureatlas') && !source) {
        const alpha = !!(meta?.alpha || meta?.type?.toLowerCase() === 'truecoloralpha');
        const set = Object.fromEntries(Object.entries(meta?.compress ?? {}).filter(([key]) => key in COMPRESS));

        // hosted keeps only `compress` and leaves the rest to the meta job, which local mode lacks
        meta = { ...meta, compress: { ...COMPRESS, alpha, ...set } };
    } else if (type === 'font' && !source) {
        meta = { ...meta, chars: meta?.chars ?? FONT_CHARS };
    }

    const id = next++;

    let stored: Part | undefined;
    if (upload) {
        const filename = extension(name) === ext ? name : name + ext;
        stored = { filename, type: upload.type || MIME[ext] || 'application/octet-stream', bytes: upload.bytes };
    }

    const file = stored
        ? { filename: stored.filename, size: stored.bytes.byteLength, hash: await digest(stored.bytes) }
        : null;

    // imports run after the upload replies
    const convert = !!stored && str(form, 'noConvert') !== 'true';
    const scene = convert && type === 'scene';
    const texture = convert && (type === 'texture' || type === 'textureatlas');

    await insert(
        id,
        newDoc(id, {
            data,
            file,
            meta,
            name,
            path: path(parent),
            preload: !source && str(form, 'preload') === 'true',
            source,
            source_asset_id: sourceAssetId ? Number(sourceAssetId) : null,
            tags: tags ? tags.split('\n').filter(Boolean) : [],
            task: scene || texture ? 'running' : null,
            type
        }),
        stored
    );

    if (scene) {
        importScene(id, form).catch(console.error);
    } else if (texture) {
        importTexture(id, form).catch((err: unknown) => importError(id, err));
    } else if (stored && (type === 'model' || type === 'gsplat')) {
        assetMeta(id).catch((err: unknown) => console.error('local asset meta failed', err));
    }

    return { status: 201, body: render(id) };
};

// the parts of fact's `materials.json` an import reads
type FactMaterials = {
    materialInfo: {
        textures: { uri: string; srgb: boolean }[];
        materials: { name: string; parameters: { name: string; type: string; data: unknown }[] }[];
        mappings: { material: number }[];
    };
};

// a node of fact's `scene.json`, and the render component it gives a mesh node
type FactEntity = {
    name: string;
    parent: number;
    position: number[];
    rotation: number[];
    scale: number[];
    children?: number[];
    components?: Record<string, Record<string, unknown>> & {
        render?: { id: number; materials: string[]; rootBone?: number };
    };
};

type FactScene = {
    scene: {
        assets: {
            renders?: {
                name: string;
                index: number;
                meshes?: number;
                numMeshes?: number;
                skinned?: boolean;
                vertices?: number;
                triangles?: number;
                attributes?: Record<string, number>;
                meshCompression?: string;
            }[];
        };
        entities: Record<string, FactEntity>;
    };
};

// what `texture-meta` records for an image
type TextureMeta = {
    format: string;
    type: string;
    width: number;
    height: number;
    alpha: boolean;
    depth: number;
    srgb: boolean;
    interlaced: boolean;
};

export const partOf = (filename: string, bytes: Uint8Array): Part => ({
    filename,
    type: MIME[extension(filename)] ?? 'application/octet-stream',
    bytes: bytes.slice().buffer
});

const fileOf = async ({ filename, bytes }: Part) => ({ filename, size: bytes.byteLength, hash: await digest(bytes) });

/**
 * Reads an image's meta as `texture-meta` does, for the formats the browser decodes, TGA, TIFF and
 * the float formats. A png takes its depth, grayscale and alpha from its IHDR and tRNS chunks.
 *
 * @param name - The image's filename, whose extension names its format.
 * @param bytes - The image.
 * @returns The meta, or null for an image the browser can't decode.
 */
const textureMeta = async (name: string, bytes: Uint8Array<ArrayBuffer>): Promise<TextureMeta | null> => {
    const ext = extension(name).slice(1);
    if (ext === 'tif' || ext === 'tiff') {
        const { width, height, depth, channels, alpha, srgb } = await job('tif', bytes);
        return {
            format: 'tiff',
            type: `${channels <= 2 ? 'Grayscale' : 'TrueColor'}${alpha ? 'Alpha' : ''}`,
            width,
            height,
            alpha,
            depth,
            srgb,
            interlaced: false
        };
    }

    const format = ext === 'jpg' ? 'jpeg' : ext;
    if (FLOAT_DECODERS[format]) {
        const { width, height } = await FLOAT_DECODERS[format](bytes);
        return { format, type: 'TrueColor', width, height, alpha: false, depth: 32, srgb: false, interlaced: false };
    }
    const tga = format === 'tga' ? decodeTga(bytes) : null;
    const bmp = tga ? null : await createImageBitmap(new Blob([bytes])).catch(() => null);
    if (!tga && !bmp) {
        return null;
    }
    const width = tga?.image.width ?? bmp.width;
    const height = tga?.image.height ?? bmp.height;
    bmp?.close();

    // sharp reads a grayscale or 16 bit png as a non-srgb space
    const png = format === 'png' ? pngInfo(bytes) : null;
    const alpha = tga?.alpha ?? !!png?.alpha;
    const grey = !!png?.grey;
    return {
        format,
        type: `${grey ? 'Grayscale' : 'TrueColor'}${alpha ? 'Alpha' : ''}`,
        width,
        height,
        alpha,
        depth: png?.depth ?? 8,
        srgb: !grey && png?.depth !== 16,
        interlaced: false
    };
};

/**
 * Converts an image as the hosted `texture-convert` job does with the options
 * `getTextureOptions` picks: jpeg unless the image is png or has alpha, gif/avif/webp kept, and a
 * resize to the nearest power of two. An image that needs neither is kept as it is. A float image
 * or a tiff deeper than 8 bits becomes an rgbm png at its own size, which the job never resizes.
 *
 * @param bytes - The image.
 * @param meta - Its meta.
 * @param pow2 - Whether to resize to powers of two.
 * @returns The image bytes, the format and size they have, and the float image of an rgbm one.
 */
const textureConvert = async (bytes: Uint8Array<ArrayBuffer>, meta: TextureMeta, pow2: boolean) => {
    const decode = meta.depth > 8 && FLOAT_DECODERS[meta.format];
    if (decode) {
        const float = await decode(bytes);
        return { bytes: await job('rgbm', float), format: 'png', width: float.width, height: float.height, float };
    }
    const tif = meta.format === 'tiff' ? await job('tif', bytes) : null;

    const format = KEPT_TEXTURE_FORMATS.has(meta.format)
        ? meta.format
        : meta.format === 'png' || meta.alpha
          ? 'png'
          : 'jpeg';
    const nearest = (size: number) => (pow2 ? 2 ** Math.round(Math.log2(size)) : size);
    const width = nearest(meta.width);
    const height = nearest(meta.height);

    if (
        format === meta.format &&
        ((width === meta.width && height === meta.height) || !ENCODABLE_FORMATS.has(format))
    ) {
        return { bytes, format, width: meta.width, height: meta.height };
    }

    const canvas = new OffscreenCanvas(width, height);
    if (meta.format === 'tga' || tif) {
        const image = tif ? new ImageData(tif.rgba, tif.width, tif.height) : decodeTga(bytes).image;
        const source = new OffscreenCanvas(image.width, image.height);
        source.getContext('2d').putImageData(image, 0, 0);
        canvas.getContext('2d').drawImage(source, 0, 0, width, height);
    } else {
        const bmp = await createImageBitmap(new Blob([bytes]));
        canvas.getContext('2d').drawImage(bmp, 0, 0, width, height);
        bmp.close();
    }
    const blob = await canvas.convertToBlob({ type: `image/${format}`, quality: 0.92 });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), format, width, height };
};

const importTexture = async (id: number, opts: Record<string, unknown>) => {
    const src = assets.get(id);
    const d = src.doc.data;
    const meta = await textureMeta(src.part.filename, new Uint8Array(src.part.bytes));
    if (!meta && UNREAD_TEXTURES.has(extension(src.part.filename))) {
        await submit(id, [
            { p: ['task'], oi: null, od: d.task },
            { p: ['taskInfo'], oi: null, od: d.taskInfo }
        ]);
        return;
    }
    if (!meta) {
        throw new Error(`${extension(src.part.filename)} texture import is not available in local mode`);
    }

    const own = {
        ...d.meta,
        ...meta,
        ...(!d.source && { compress: { ...d.meta?.compress, alpha: meta.alpha } })
    };
    await submit(id, [{ p: ['meta'], oi: own, od: d.meta }]);

    if (d.source) {
        const pow2 = opts.pow2 === undefined || `${opts.pow2}` === 'true';
        const out = await textureConvert(new Uint8Array(src.part.bytes), meta, pow2);
        const name = `${src.part.filename.slice(0, -extension(src.part.filename).length)}.${out.format}`;
        const stored = partOf(name, out.bytes);
        const target = [...assets].find(
            ([, { doc }]) =>
                doc.data.source_asset_id === id &&
                doc.data.type === d.type &&
                doc.data.name === name &&
                (opts.searchRelatedAssets === undefined || `${opts.searchRelatedAssets}` === 'true' ||
                    doc.data.path.join() === d.path.join())
        )?.[0];
        const nextMeta = {
            ...meta,
            format: out.format,
            width: out.width,
            height: out.height,

            // what `texture-meta` reads back from the rgbm png
            ...(out.float && { type: 'TrueColorAlpha', alpha: true, depth: 8, srgb: true }),
            compress: { ...COMPRESS, alpha: meta.alpha }
        };

        if (target === undefined) {
            const nid = next++;
            await insert(
                nid,
                newDoc(nid, {
                    type: d.type,
                    name,
                    path: d.path,
                    preload: opts.preload === undefined || `${opts.preload}` === 'true',
                    source_asset_id: id,
                    data: out.float
                        ? { ...TEXTURE_DATA, rgbm: true, srgb: meta.srgb }
                        : { ...TEXTURE_DATA, srgb: d.data?.srgb ?? meta.srgb },
                    meta: nextMeta,
                    file: await fileOf(stored)
                }),
                stored,
                out.float
            );
        } else {
            const entry = assets.get(target);
            nextMeta.compress = entry.doc.data.meta?.compress ?? nextMeta.compress;
            entry.part = stored;
            entry.variants = {};
            entry.thumbs = await thumbnails({ ...entry.doc.data, meta: nextMeta }, stored, out.float);
            await submit(target, [
                { p: ['file'], oi: { ...(await fileOf(stored)), variants: {} }, od: entry.doc.data.file },
                { p: ['meta'], oi: nextMeta, od: entry.doc.data.meta },
                { p: ['has_thumbnail'], oi: !!entry.thumbs, od: entry.doc.data.has_thumbnail }
            ]);
            compressFromMeta(target, id);
        }
    } else {
        src.thumbs = await thumbnails({ ...d, meta: own }, src.part);
        await submit(id, [{ p: ['has_thumbnail'], oi: !!src.thumbs, od: d.has_thumbnail }]);
    }

    await submit(id, [
        { p: ['task'], oi: null, od: d.task },
        { p: ['taskInfo'], oi: null, od: d.taskInfo }
    ]);

    // after the task clears, since compression runs its own on the same asset
    if (!d.source) {
        compressFromMeta(id, id);
    }
};

/**
 * Imports a model the way the hosted `scene-meta` job and the `scene-convert` job after it do on
 * the glb and containers path. Fact converts the source, which gets the meta hosted gives it, then
 * the animation, texture, material, container, render and template assets are made next to it, or
 * updated where an earlier import of it made them, as the overwrite options say.
 *
 * @param id - The source scene asset id.
 * @param opts - The convert options the upload form or reimport body sent.
 */
const sceneImport = async (id: number, opts: Record<string, unknown>) => {
    const src = assets.get(id);
    const d = src.doc.data;
    const flag = (key: string) => opts[key] === undefined || `${opts[key]}` === 'true';

    const ext = extension(src.part.filename);
    if (!SCENE_READERS.has(ext)) {
        throw new Error(`${ext} import is not available in local mode, only glb, fbx, obj, dae, 3ds and dxf`);
    }

    const settings = conn.get('settings', PROJECT_USER_SETTINGS_ID);
    await wait((cb) => settings.fetch(cb));
    const pipeline = { ...FACT_DEFAULTS, ...settings.data?.editor?.pipeline };
    if (!pipeline.useGlb || !pipeline.useContainers) {
        throw new Error('importing models without glb containers is not available in local mode');
    }

    // bits per channel from the mesh size, as `scene-meta` derives them
    const lerp = (a: number, b: number) => Math.floor(a + (b - a) * pipeline.dracoMeshSize);
    const { filename } = src.part;
    const { files, error } = await job('fact', filename, src.part.bytes, [
        ...['-m', 'model.glb', '-a', 'animation.glb', '-r', 'materials.json', '-n', 'manifest.json'],
        ...['-g', 'scene.json', '-l', 'true', '-c', 'true', '-f', 'numbered'],
        ...['-k', `${pipeline.animSampleRate > 0 ? 1 / pipeline.animSampleRate : 0}`],
        ...['-t', `${pipeline.animCurveTolerance}`, '-b', `${!!pipeline.animEnableCubic}`],
        ...['-u', `${!!pipeline.unwrapUv}`, '-q', `${pipeline.unwrapUvTexelsPerMeter}`],
        ...['-N', `${!!pipeline.importMorphNormals}`, '-U', `${!!pipeline.useUniqueIndices}`],
        ...['-C', pipeline.meshCompression === 'draco' ? 'draco' : 'none', '--draco-encode-speed', '0'],
        ...['--draco-decode-speed', `${lerp(0, 10)}`, '--draco-position-bits', `${lerp(2, 20)}`],
        ...['--draco-normal-bits', `${lerp(2, 16)}`, '--draco-color-bits', `${Math.min(8, lerp(1, 16))}`],
        ...['--draco-texcoord-bits', `${lerp(1, 20)}`, '--draco-generic-bits', `${lerp(1, 16)}`]
    ]);
    if (error) {
        throw new Error(error);
    }

    // where fact puts the images it extracts, as `scene-meta`'s `getFbmPath` finds them
    const fbm = `${ext === '.fbx' ? filename.slice(0, -ext.length) : filename}.fbm`;
    const json = (name: string) => JSON.parse(new TextDecoder().decode(files.get(name)));
    const manifest = json('manifest.json') as Record<string, string[]>;
    const { materialInfo } = json('materials.json') as FactMaterials;
    const { scene } = json('scene.json') as FactScene;
    const tagged = (tag: string) =>
        Object.keys(manifest)
            .filter((file) => manifest[file].includes(tag))
            .map((file) => file.slice(file.lastIndexOf('/') + 1));
    const base = filename.slice(0, filename.length - ext.length);

    // the source's meta, as `scene-meta` records it
    const textures = await mapLimit(materialInfo.textures, META_CONCURRENCY, async ({ uri, srgb }) => {
        const bytes = files.get(`${fbm}/${uri}`);
        return { name: uri, meta: bytes && (await textureMeta(uri, bytes).catch(() => null)), data: { srgb } };
    });
    const animFiles = tagged('animation');
    const meta = {
        model: { file: tagged('model')[0], name: `${base}.glb` },
        textures,
        materials: materialInfo.materials.map((m) => ({
            name: m.name,
            textures: m.parameters.filter((p) => p.type === 'texture').map((p) => p.data)
        })),
        mappings: materialInfo.mappings.map((m) => m.material),
        animations: animFiles.map((file, i) => {
            const meta = animationMeta(glbJson(files.get(file)));
            const name = pipeline.animUseFbxFilename ? `${base}${animFiles.length > 1 ? `_${i}` : ''}` : meta.name;
            return { name: `${name}.glb`, file, meta };
        }),
        ...(Object.keys(scene.entities).length && { scene: { file: 'scene.json', name: base } })
    };
    await submit(id, [{ p: ['meta'], oi: meta, od: d.meta }]);

    const related = flag('searchRelatedAssets');
    const preload = flag('preload');

    // an earlier import's asset, found as `getTargetAsset` does
    const target = (type: string, name: string) =>
        [...assets].find(
            ([, { doc }]) =>
                doc.data.source_asset_id === id &&
                doc.data.type === type &&
                doc.data.name === name &&
                (related || doc.data.path.join() === d.path.join())
        )?.[0];

    const make = async (fields: Record<string, unknown>, stored?: Part) => {
        const nid = next++;
        await insert(
            nid,
            newDoc(nid, {
                path: d.path,
                preload,
                source_asset_id: id,
                ...fields,
                ...(stored && { file: await fileOf(stored) })
            }),
            stored
        );
        return nid;
    };

    // gives an existing asset a new file, and its thumbnails with it
    const replace = async (tid: number, stored: Part, ops: object[] = []) => {
        const entry = assets.get(tid);
        entry.part = stored;
        entry.thumbs = await thumbnails(entry.doc.data, stored);
        await submit(tid, [
            { p: ['file'], oi: await fileOf(stored), od: entry.doc.data.file },
            { p: ['has_thumbnail'], oi: !!entry.thumbs, od: entry.doc.data.has_thumbnail },
            ...ops
        ]);
    };

    for (const anim of meta.animations) {
        const stored = partOf(anim.name, files.get(anim.file));
        const tid = target('animation', anim.name);
        if (tid === undefined) {
            await make({ type: 'animation', name: anim.name, meta: anim.meta }, stored);
        } else if (flag('overwriteAnimation')) {
            await replace(tid, stored, [{ p: ['meta'], oi: anim.meta, od: assets.get(tid).doc.data.meta }]);
        }
    }

    // fact's texture index to the texture asset holding it
    const textureIds = new Map<number, number>();
    for (const [i, tex] of textures.entries()) {
        if (!tex.meta) {
            continue;
        }
        const out = await textureConvert(files.get(`${fbm}/${tex.name}`), tex.meta, flag('pow2'));
        const name = `${tex.name.slice(0, tex.name.length - extension(tex.name).length)}.${out.format}`;
        const stored = partOf(name, out.bytes);
        const texMeta = { ...tex.meta, format: out.format, width: out.width, height: out.height };
        const tid = target('texture', name);
        if (tid === undefined) {
            textureIds.set(
                i,
                await make(
                    {
                        type: 'texture',
                        name,
                        data: { ...TEXTURE_DATA, rgbm: !!out.float, srgb: tex.data.srgb ?? tex.meta.srgb },
                        meta: { ...texMeta, compress: { ...COMPRESS, normals: false } }
                    },
                    stored
                )
            );
        } else {
            textureIds.set(i, tid);
            if (flag('overwriteTexture')) {
                const old = assets.get(tid).doc.data.meta;
                await replace(tid, stored, [{ p: ['meta'], oi: { ...old, ...texMeta }, od: old }]);
            }
        }
    }

    // the material asset for each name, which the template's render components point at
    const defaults = schema.assets.getDefaultData('material');
    const materialIds = new Map<string, number>();
    for (const [i, mat] of materialInfo.materials.entries()) {
        const data: Record<string, unknown> = Object.fromEntries(mat.parameters.map((p) => [p.name, p.data]));

        // `material-convert` blends a material with opacity that doesn't name its blend type
        if (
            ((Object.hasOwn(data, 'opacity') && data.opacity !== 1) || data.opacityMap) &&
            !Object.hasOwn(data, 'blendType')
        ) {
            data.blendType = 2;
        }
        for (const [key, value] of Object.entries(defaults)) {
            if (key.endsWith('Map')) {
                data[key] = Object.hasOwn(data, key) ? (textureIds.get(data[key] as number) ?? null) : null;
            } else if (!Object.hasOwn(data, key)) {
                data[key] = structuredClone(value);
            }
        }

        const tid = target('material', mat.name);
        if (tid === undefined) {
            materialIds.set(mat.name, await make({ type: 'material', name: mat.name, data, meta: { index: i } }));
        } else {
            materialIds.set(mat.name, tid);
            if (flag('overwriteMaterial')) {
                const old = assets.get(tid).doc.data;
                await submit(tid, [
                    { p: ['data'], oi: data, od: old.data },
                    { p: ['meta'], oi: { index: i }, od: old.meta }
                ]);
            }
        }
    }

    // `scene-convert` has no container to make when fact found no nodes
    if (meta.scene) {
        const model = partOf(meta.model.name, files.get(meta.model.file));
        let cid = target('container', meta.model.name);
        if (cid === undefined) {
            cid = await make({ type: 'container', name: meta.model.name, data: {} }, model);
        } else {
            await replace(cid, model);
        }

        // renders match an earlier import's by name and occurrence, as `container-convert` does
        const keyed = <T extends { name: string }>(list: T[]) => {
            const seen: Record<string, number> = {};
            return new Map(list.map((a) => [`${a.name}#${(seen[a.name] = (seen[a.name] ?? -1) + 1)}`, a]));
        };
        const existing = keyed(
            [...assets]
                .filter(([, { doc }]) => doc.data.type === 'render' && doc.data.data?.containerAsset === cid)
                .map(([rid, { doc }]) => ({ id: rid, name: doc.data.name as string, doc }))
                .sort((a, b) => a.doc.data.data.renderIndex - b.doc.data.data.renderIndex)
        );
        const renders = keyed(scene.assets.renders ?? []);
        const renderIds: number[] = [];
        for (const [key, r] of renders) {
            const rmeta = {
                meshes: r.meshes || r.numMeshes,
                skinned: !!r.skinned,
                vertices: r.vertices || -1,
                triangles: r.triangles || -1,
                attributes: r.attributes || {},
                meshCompression: r.meshCompression || 'none'
            };
            const old = existing.get(key);
            if (old) {
                await submit(old.id, [
                    { p: ['data', 'renderIndex'], oi: r.index, od: old.doc.data.data.renderIndex },
                    { p: ['meta'], oi: rmeta, od: old.doc.data.meta }
                ]);
                renderIds[r.index] = old.id;
            } else {
                renderIds[r.index] = await make({
                    type: 'render',
                    name: r.name,
                    source_asset_id: null,
                    meta: rmeta,
                    data: { containerAsset: cid, renderIndex: r.index }
                });
            }
        }
        const stale = [...existing].filter(([key]) => !renders.has(key)).map(([, a]) => a.id);
        if (stale.length) {
            await assetDelete(stale);
        }

        // the template's entities, as `template-convert` builds them from fact's nodes
        const ents = scene.entities;
        const ids = Object.fromEntries(Object.keys(ents).map((k) => [k, crypto.randomUUID()]));
        const entities = Object.fromEntries(
            Object.entries(ents).map(([k, e]) => {
                const components: Record<string, unknown> = {};
                for (const [name, c] of Object.entries(e.components ?? {})) {
                    if (name === 'render') {
                        const { id: index, materials, rootBone } = c as FactEntity['components']['render'];
                        components.render = {
                            ...schema.components.getDefaultData('render'),
                            type: 'asset',
                            asset: renderIds[index] ?? null,
                            rootBone: rootBone ? (ids[rootBone] ?? null) : null,
                            materialAssets: materials.length ? materials.map((m) => materialIds.get(m) ?? null) : [null]
                        };
                    } else if (name === 'camera' || name === 'light') {
                        components[name] = { ...schema.components.getDefaultData(name), ...c };
                    }
                }
                return [
                    ids[k],
                    {
                        ...node(e.name, ids[k], ids[e.parent] ?? null),
                        position: e.position,
                        rotation: e.rotation,
                        scale: e.scale,
                        components,
                        children: (e.children ?? []).map((c) => ids[c]).filter(Boolean)
                    }
                ];
            })
        );

        const tpl = [...assets].find(
            ([, { doc }]) => doc.data.type === 'template' && doc.data.meta?.containerAsset === cid
        )?.[0];
        if (tpl === undefined) {
            await make({
                type: 'template',
                name: base,
                source_asset_id: null,
                meta: { containerAsset: cid },
                data: { entities }
            });
        } else {
            await templateUpdate(tpl, { entities });
        }
    }

    await submit(id, [
        { p: ['task'], oi: null, od: d.task },
        { p: ['taskInfo'], oi: null, od: d.taskInfo }
    ]);
};

const importScene = (id: number, opts: Record<string, unknown>) =>
    sceneImport(id, opts).then(
        () => null,
        (err: unknown) => importError(id, err)
    );

/**
 * Recomputes an asset's meta as the hosted `pipeline.<type>.meta` jobs the realtime `meta` message
 * and uploads queue. An asset without a file, or a type with no local meta job, is left as it is.
 *
 * @param id - The asset id.
 */
export const assetMeta = async (id: number) => {
    const entry = assets.get(id);
    const d = entry?.doc.data;
    if (!d?.file) {
        return;
    }
    const { part } = entry;
    const bytes = part && new Uint8Array(part.bytes);

    if (d.type === 'texture' || d.type === 'textureatlas') {
        if (!bytes) {
            await submit(id, [{ p: ['task'], oi: 'failed', od: d.task }]);
            return;
        }
        const meta = await textureMeta(part.filename, bytes);
        if (!meta) {
            return;
        }

        // the pixels the normal map test reads; hdr and other undecodable images are never one
        let px: ArrayLike<number> | null = null;
        if (meta.format === 'tga') {
            px = decodeTga(bytes).image.data;
        } else {
            const bmp = await createImageBitmap(new Blob([bytes])).catch(() => null);
            if (bmp) {
                const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
                ctx.drawImage(bmp, 0, 0);
                px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
                bmp.close();
            }
        }
        const own = { ...meta, interlaced: !!d.meta?.interlaced };
        await submit(id, textureMetaOps(d, own, !!px && isNormalMap(px)));
    } else if (d.type === 'model' && bytes) {
        const meta = {
            ...modelMeta(part.filename, bytes),
            ...(d.meta?.userMapping && { userMapping: d.meta.userMapping })
        };
        await submit(id, [
            { p: ['meta'], oi: meta, od: d.meta },
            { p: ['task'], oi: null, od: d.task }
        ]);
    } else if (d.type === 'gsplat' && bytes) {
        await submit(id, [{ p: ['meta'], oi: await gsplatMeta(part.filename, bytes), od: d.meta }]);
    } else if (d.type === 'animation' && bytes) {
        await submit(id, [{ p: ['meta'], oi: animationMeta(glbJson(bytes)), od: d.meta }]);
    }
};

/**
 * Reimports a model or texture and updates the assets made from its source.
 *
 * @param id - The source scene asset id.
 * @param body - The JSON body, with the pipeline options.
 * @returns The source asset JSON, once the import is done.
 */
export const assetReimport = async (id: number, body: unknown): Promise<RestReply> => {
    const entry = assets.get(id);
    if (!entry) {
        return NOT_FOUND;
    }
    const type = entry.doc.data.type;

    // hosted converts only sources and textures; of the rest it reruns just a model's meta
    if (type !== 'scene' && type !== 'texture' && type !== 'textureatlas') {
        const error = type === 'model' ? await assetMeta(id).then(() => null, String) : null;
        return error ? { status: 500, body: { error } } : { status: 200, body: render(id) };
    }
    if (!entry.part) {
        return { status: 400, body: { error: 'only models and textures with a file can be reimported in local mode' } };
    }

    const source = type === 'scene' ? id : (entry.doc.data.source_asset_id ?? id);
    const src = assets.get(source);
    if (!src?.part) {
        return { status: 404, body: { error: 'source asset not found' } };
    }
    await submit(source, [
        { p: ['task'], oi: 'running', od: src.doc.data.task },
        { p: ['taskInfo'], oi: null, od: src.doc.data.taskInfo }
    ]);
    const opts = JSON.parse((body as string) || '{}');
    const error = type === 'scene'
        ? await importScene(source, opts)
        : await importTexture(source, opts).then(
              () => null,
              (err: unknown) => importError(source, err)
          );
    return error ? { status: 500, body: { error } } : { status: 200, body: render(id) };
};

/**
 * Answers the exact-name store search `project:module:addModule` runs with the vendored module of
 * that name. Regex searches, which the store picker and MCP send, find nothing.
 *
 * @param url - The request url.
 * @returns The matching store items.
 */
export const storeList = (url: string): RestReply => {
    const query = new URLSearchParams(url.split('?')[1]);
    const result = query.has('regexp')
        ? []
        : STORE_MODULES.filter((m) => m.name === query.get('search')).map(({ id, name }) => ({ id, name }));
    return {
        status: 200,
        body: { result, pagination: { skip: 0, limit: 0, total: result.length, hasMore: false } }
    };
};

/**
 * Clones a vendored module into the project, standing in for the `storeitem-clone` pipeline job: a
 * folder named after the store item, holding the fallback and glue scripts and the preloaded wasm
 * asset that names them.
 *
 * @param id - The store item id.
 * @param body - The JSON body, with the optional `store` and `targetFolderId`.
 * @returns The created asset ids.
 */
export const storeClone = async (id: number, body: unknown): Promise<RestReply> => {
    const { store, targetFolderId } = JSON.parse((body as string) || '{}') as {
        store?: string;
        targetFolderId?: string | null;
    };
    const mod = STORE_MODULES.find((m) => m.id === id);

    // my assets and sketchfab clone through the same route
    if (!mod || (store && store !== 'playcanvas')) {
        return { status: 404, body: { error: 'store item not found' } };
    }

    const files = await Promise.all(
        [`${mod.file}.js`, `${mod.file}.wasm.js`, `${mod.file}.wasm.wasm`].map(async (filename) => {
            const res = await fetch(`${BASE_HREF}module/${filename}`);
            return res.ok
                ? { filename, type: res.headers.get('content-type') ?? '', bytes: await res.arrayBuffer() }
                : null;
        })
    );
    if (files.includes(null)) {
        return { status: 500, body: { error: `module ${mod.name} is missing its files` } };
    }

    const folder = await assetCreate({
        type: 'folder',
        name: mod.name,
        ...(targetFolderId && { parent: targetFolderId })
    });
    if (folder.status !== 201) {
        return folder;
    }

    const idOf = (res: RestReply) => (res.body as { id: number }).id;
    const [js, glueJs, wasmFile] = files as Part[];
    const parent = String(idOf(folder));
    const fallback = await assetCreate({ file: js, parent, preload: 'false' });
    const glue = await assetCreate({ file: glueJs, parent, preload: 'false' });
    const wasm = await assetCreate({
        file: wasmFile,
        parent,
        preload: 'true',
        data: JSON.stringify({ moduleName: mod.moduleName, glueScriptId: idOf(glue), fallbackScriptId: idOf(fallback) })
    });

    return { status: 201, body: { assets: [folder, fallback, glue, wasm].map(idOf) } };
};

/**
 * Copies a texture into a new texture atlas, standing in for the `asset-duplicate` pipeline job
 * behind `POST /api/assets/:id/duplicate`, the only duplicate hosted runs as a job.
 *
 * @param id - The texture asset id.
 * @param body - The JSON body, with the new `type`.
 * @returns The new asset JSON.
 */
export const assetDuplicate = async (id: number, body: unknown): Promise<RestReply> => {
    const entry = assets.get(id);
    if (!entry) {
        return NOT_FOUND;
    }

    const { type } = JSON.parse((body as string) || '{}') as { type?: string };
    const d = entry.doc.data;
    if (d.type !== 'texture' || d.source || (type && type !== 'textureatlas')) {
        return { status: 400, body: { error: 'Invalid asset type' } };
    }

    const dup = next++;
    const data = structuredClone(d);
    await insert(
        dup,
        {
            ...data,
            item_id: `${dup}`,
            source_asset_id: null,
            revision: 1,
            task: null,
            ...(type && { type, data: { ...data.data, frames: {} } })
        },
        entry.part && { ...entry.part }
    );
    assets.get(dup).variants = { ...entry.variants };

    return { status: 201, body: render(dup) };
};

// a template entity, as much of it as the id remap touches
type TemplateEntity = {
    resource_id: string;
    parent: string | null;
    children: string[];
    components?: Record<string, Record<string, unknown>> & {
        script?: { scripts?: Record<string, { attributes?: Record<string, unknown> }> };
    };
    template_ent_ids?: Record<string, string>;
    template_id?: number | null;
    name?: string;
};

// the declaration a script class has in whichever script asset parsed it
const scriptDecl = (name: string) =>
    [...assets.values()]
        .map(({ doc }) => doc.data.data?.scripts)
        .find((scripts) => scripts && Object.hasOwn(scripts, name))?.[name] as StoredScript | undefined;

/**
 * Gives a copied template's entities new ids, rewriting every reference between them, as the hosted
 * `asset-copy` job's `RemapTemplateAssets` does: parents, children, entity fields of components,
 * entity script attributes (json ones included) and the keys of nested `template_ent_ids`.
 *
 * @param entities - The template's entities by id.
 * @param given - New ids to keep, by old id; the other entities get fresh ones.
 * @returns The remapped entities by their new ids.
 */
const remapTemplate = (entities: Record<string, TemplateEntity>, given: Record<string, string> = {}) => {
    const ids: Record<string, string> = {
        ...given,
        ...Object.fromEntries(
            Object.keys(entities)
                .filter((id) => !given[id])
                .map((id) => [id, crypto.randomUUID()])
        )
    };
    const map = (v: unknown) => (typeof v === 'string' && ids[v]) || v;

    // rewrites the ids at a dotted path, where `*` walks every key
    const remap = (obj: unknown, parts: string[]) => {
        if (!obj || typeof obj !== 'object') {
            return;
        }
        const node = obj as Record<string, unknown>;
        const [key, ...rest] = parts;
        for (const k of key === '*' ? Object.keys(node) : [key]) {
            if (rest.length) {
                remap(node[k], rest);
            } else if (Array.isArray(node[k])) {
                node[k] = (node[k] as unknown[]).map(map);
            } else if (k in node) {
                node[k] = map(node[k]);
            }
        }
    };

    return Object.fromEntries(
        Object.values(entities).map((src) => {
            const ent = structuredClone(src);
            ent.resource_id = ids[src.resource_id];
            ent.parent = map(src.parent) as string | null;
            ent.children = src.children.map(map) as string[];

            for (const [name, data] of Object.entries(ent.components ?? {})) {
                for (const field of schema.components.getFieldsOfType(name, 'entity')) {
                    remap(data, field.split('.'));
                }
            }

            for (const [name, inst] of Object.entries(ent.components?.script?.scripts ?? {})) {
                for (const [attr, decl] of Object.entries(scriptDecl(name)?.attributes ?? {})) {
                    if (decl.type === 'entity') {
                        remap(inst.attributes, [attr]);
                    } else if (decl.type === 'json') {
                        const value = inst.attributes?.[attr];
                        for (const item of Array.isArray(value) ? value : [value]) {
                            for (const field of decl.schema ?? []) {
                                if (field.type === 'entity') {
                                    remap(item, [field.name]);
                                }
                            }
                        }
                    }
                }
            }

            if (ent.template_ent_ids) {
                ent.template_ent_ids = Object.fromEntries(
                    Object.entries(ent.template_ent_ids).map(([k, v]) => [map(k) as string, v])
                );
            }
            return [ent.resource_id, ent];
        })
    );
};

/** The `template-instance` pipeline message a page sends to add instances of templates to a scene. */
export type TemplateInstanceData = {
    jobId: string;
    parentId: string;
    sceneId: string | number;
    children: string[];
    childIndex?: number;
    templates: { id: number; opts?: { subtreeRootId?: string; srcToDst?: Record<string, string> } }[];
};

/**
 * Adds instances of templates to a scene, standing in for the hosted `template-instance` job's
 * `AddInstanceHandler`: each template's entities are copied under new ids with every reference
 * remapped, the instance root is linked to its template, and the roots join the parent's children
 * from `childIndex` on. A `subtreeRootId` copies only that entity and what is under it, reusing the
 * ids `srcToDst` gives, which is how a page reverts a deleted entity of an instance.
 *
 * @param data - The message data.
 * @returns The `template.instance` reply, with each new root's id.
 */
export const templateInstance = async (data: TemplateInstanceData) => {
    const snap = peek('scenes', `${data.sceneId}`) as { v: number; data: any };
    const parent = snap?.data?.entities?.[data.parentId];
    if (!parent) {
        throw new Error(`entity ${data.parentId} not found`);
    }

    const ops: object[] = [];
    const roots: string[] = [];
    const children = [...parent.children];
    for (const [i, { id, opts = {} }] of data.templates.entries()) {
        const tpl = assets.get(Number(id))?.doc.data;
        if (tpl?.type !== 'template') {
            throw new Error(`template asset ${id} not found`);
        }

        // the whole template, or the subtree being restored
        const all = tpl.data.entities as Record<string, TemplateEntity>;
        const sub = opts.subtreeRootId && all[opts.subtreeRootId] ? opts.subtreeRootId : null;
        const picked: Record<string, TemplateEntity> = {};
        const pick = (eid: string) => {
            picked[eid] = all[eid];
            all[eid].children.forEach(pick);
        };
        if (sub) {
            pick(sub);
        } else {
            Object.assign(picked, all);
        }

        const srcToDst = { ...opts.srcToDst };
        for (const eid of Object.keys(picked)) {
            srcToDst[eid] ??= crypto.randomUUID();
        }
        const ents = remapTemplate(picked, srcToDst);
        const root = ents[srcToDst[sub ?? Object.values(picked).find((e) => !e.parent).resource_id]];
        root.parent = data.parentId;

        // only a whole instance is linked to its template, as `setRootFields` does
        if (!sub) {
            root.template_id = Number(id);
            root.template_ent_ids = Object.fromEntries(Object.entries(srcToDst).map(([src, dst]) => [dst, src]));
            root.name = tpl.name;
        }

        // each entity lands without children, which are then inserted one by one, as hosted
        // serializes them so pages see a consistent hierarchy
        for (const ent of Object.values(ents)) {
            ops.push({ p: ['entities', ent.resource_id], oi: { ...ent, children: [] } });
        }
        for (const ent of Object.values(ents)) {
            ent.children.forEach((c, at) => ops.push({ p: ['entities', ent.resource_id, 'children', at], li: c }));
        }

        const at = Math.min((data.childIndex ?? 0) + i, children.length);
        children.splice(at, 0, root.resource_id);
        ops.push({ p: ['entities', data.parentId, 'children', at], li: root.resource_id });
        roots.push(root.resource_id);
    }

    await submitAt('scenes', `${data.sceneId}`, snap.v, ops);
    return roots;
};

/**
 * Copies assets within the project, standing in for the `asset-copy` pipeline job behind
 * `POST /api/assets/paste`, as hosted does inside one branch: a selected folder brings everything
 * in it, `keepFolderStructure` recreates the selection's folders under the target (reusing a folder
 * already at the same path), references between assets are left as they are, templates get new
 * entity ids, and preloaded scripts join the loading order.
 *
 * @param body - The JSON body.
 * @returns The new assets.
 */
export const assetPaste = async (body: unknown): Promise<RestReply> => {
    const req = JSON.parse(body as string) as {
        projectId: number | string;
        branchId: string;
        assets: (number | string)[];
        targetFolderId?: number | string;
        keepFolderStructure?: boolean;
    };

    // one project and one branch locally, so only a paste within them can name its sources
    if (Number(req.projectId) !== PROJECT_ID || req.branchId !== BRANCH_ID) {
        return { status: 400, body: { error: 'Cannot copy paste assets between projects' } };
    }

    const target = req.targetFolderId ? Number(req.targetFolderId) : null;
    if (target !== null && assets.get(target)?.doc.data.type !== 'folder') {
        return { status: 404, body: { error: `Folder ${target} does not exist` } };
    }

    const settings = conn.get('settings', PROJECT_SETTINGS_ID);
    await wait((cb) => settings.fetch(cb));
    const legacy = !!settings.data?.useLegacyScripts;

    const selected = new Set(req.assets.map(Number).filter((id) => assets.has(id)));
    const data = (id: number) => assets.get(id).doc.data;
    const copied = [...assets.keys()].filter(
        (id) =>
            (selected.has(id) || (data(id).path as number[]).some((p) => selected.has(p))) &&
            !(legacy && data(id).type === 'script')
    );

    const ids = new Map(copied.map((id) => [id, next++]));
    const created: number[] = [];

    // the folder with this name directly under a parent, made if it is not there yet
    const folderIn = async (parent: number[], src: number) => {
        const { name } = data(src);
        const found = [...assets].find(
            ([, { doc }]) =>
                doc.data.type === 'folder' &&
                doc.data.name === name &&
                (doc.data.path as number[]).join() === parent.join()
        );
        if (found) {
            return found[0];
        }

        const id = next++;
        await insert(id, { ...structuredClone(data(src)), item_id: `${id}`, path: parent });
        created.push(id);
        return id;
    };

    const base = path(target);
    for (const id of copied) {
        const p = data(id).path as number[];

        // the part of the path inside the selection, and the selected root it hangs from
        const top = p.findIndex((f) => selected.has(f));
        const inner = top === -1 ? [] : p.slice(top);
        const root = top === -1 ? id : p[top];

        let parent = base;
        if (req.keepFolderStructure) {
            // skip the root's folders the target is already in, then recreate the rest
            const outer = data(root).path as number[];
            let i = 0;
            while (i < outer.length && base[i] === outer[i]) {
                i++;
            }
            for (const folder of outer.slice(i)) {
                parent = [...parent, await folderIn(parent, folder)];
            }
        }

        const src = structuredClone(data(id));
        const dup = ids.get(id);
        await insert(
            dup,
            {
                ...src,
                item_id: `${dup}`,
                path: [...parent, ...inner.map((f) => ids.get(f) ?? f)],
                ...(src.type === 'template' &&
                    src.data?.entities && { data: { ...src.data, entities: remapTemplate(src.data.entities) } })
            },
            assets.get(id).part && { ...assets.get(id).part }
        );
        created.push(dup);
    }

    return created.length
        ? { status: 201, body: { result: created.map(render) } }
        : { status: 200, body: { result: [] } };
};

/**
 * @param id - The asset id.
 * @returns The asset JSON.
 */
export const assetGet = (id: number): RestReply => (assets.has(id) ? { status: 200, body: render(id) } : NOT_FOUND);

/**
 * @returns Every asset, in the shape the `designer` view of the project asset list returns, plus the
 * name the `launcher` view adds: the launch page builds script paths from folder names.
 */
export const assetList = (): RestReply => ({
    status: 200,
    body: [...assets].map(([id, { doc, created }]) => ({
        id,
        uniqueId: id,
        name: doc.data.name,
        createdAt: created,
        modifiedAt: created
    }))
});

/**
 * Serves an asset's bytes, or a variant's for a filename with its extension. Otherwise the filename
 * is ignored, since a rename moves it while the engine and the editor may still hold an older url.
 *
 * @param id - The asset id.
 * @param filename - The filename in the url.
 * @returns The file bytes.
 */
export const assetFile = (id: number, filename = ''): RestReply => {
    const entry = assets.get(id);
    if (entry && !entry.part && entry.doc.data.type === 'bundle') {
        return { status: 200, body: bundleFile(entry.doc.data.data?.assets ?? []), type: 'application/x-tar' };
    }
    const file =
        Object.values(entry?.variants ?? {}).find((v) => extension(v.filename) === extension(filename)) ?? entry?.part;
    return file ? { status: 200, body: file.bytes, type: file.type } : NOT_FOUND;
};

/**
 * Serves a texture thumbnail, standing in for hosted `GET /api/assets/:id/thumbnail/:size`.
 *
 * @param id - The asset id.
 * @param size - The size name: small, medium, large or xlarge.
 * @returns The jpeg bytes.
 */
export const assetThumbnail = (id: number, size: string): RestReply => {
    const bytes = assets.get(id)?.thumbs?.[size];
    return bytes ? { status: 200, body: bytes, type: 'image/jpeg' } : NOT_FOUND;
};

/**
 * Re-renders a texture's thumbnails for the `thumbnails` pipeline message a page sends when
 * `data.rgbm` changes, then sets the flag the page cleared on its side.
 *
 * @param id - The asset id.
 */
export const assetThumbnails = async (id: number) => {
    const entry = assets.get(id);
    if (!entry) {
        return;
    }
    entry.thumbs = await thumbnails(entry.doc.data, entry.part);
    await submit(id, [{ p: ['has_thumbnail'], oi: !!entry.thumbs, od: entry.doc.data.has_thumbnail }]);
};

/** The `compress` pipeline message data `assets:textures:compress` sends. */
export type CompressData = {
    asset: number;
    source?: number;
    options: {
        formats: string[];
        alpha?: boolean;
        mipmaps?: boolean;
        normals?: boolean;
        noFlip?: boolean;
        compressionMode?: string;
        quality?: number;
        pvrBpp?: number;
    };
};

/**
 * Compresses a texture to basis as the hosted `texture-compress-basis` job does: from the source
 * texture when the target isn't a png, as a png flipped unless `noFlip` says it already is, into
 * `file.variants.basis` unless the asset went or was renamed meanwhile.
 *
 * @param id - The target asset id.
 * @param opts - The compress options.
 */
const compressBasis = async (id: number, opts: CompressData['options']) => {
    const target = assets.get(id);
    const d = target.doc.data;
    const name = d.name;
    const from = d.source_asset_id && d.meta?.format !== 'png' ? assets.get(Number(d.source_asset_id)) : undefined;
    const src = from?.doc.data.type === 'texture' && from.doc.data.meta ? from : target;
    if (typeof opts.quality !== 'number' || !d.file || !src.part) {
        throw new Error(`asset ${id} can't be compressed`);
    }

    if (!d.file.variants) {
        await submit(id, [{ p: ['file', 'variants'], oi: {} }]);
    }

    const bytes = src.part.bytes;
    let png = new Uint8Array(bytes);
    const ext = extension(src.part.filename);
    if (ext !== '.png' || !opts.noFlip) {
        const bmp = await createImageBitmap(ext === '.tga' ? decodeTga(png).image : new Blob([png]), {
            imageOrientation: opts.noFlip ? 'from-image' : 'flipY'
        });
        const canvas = new OffscreenCanvas(bmp.width, bmp.height);
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        bmp.close();
        png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    }

    const out = await job('basisu', png, { ...opts, quality: opts.quality });
    if (out.error) {
        throw new Error(out.error);
    }
    const entry = assets.get(id);
    if (!entry || entry.doc.data.name !== name) {
        throw new Error(`asset ${id} deleted or renamed before finishing compression`);
    }

    // a replaced file's own compress writes its variant
    if (src.part?.bytes !== bytes) {
        return;
    }

    const own = entry.doc.data.file.filename as string;
    const stored = {
        filename: `${own.slice(0, own.length - extension(own).length)}.basis`,
        type: 'image/basis',
        bytes: out.bytes.slice().buffer
    };
    const gz = await new Response(new Blob([stored.bytes]).stream().pipeThrough(new CompressionStream('gzip')))
        .arrayBuffer();
    entry.variants = { ...entry.variants, basis: stored };
    await submit(id, [
        {
            p: ['file', 'variants', 'basis'],
            oi: {
                ...(await fileOf(stored)),
                sizeGzip: gz.byteLength,
                opt: variantOpt(opts),
                quality: opts.quality,
                compressionMode: opts.compressionMode,
                noFlip: opts.noFlip
            },
            od: entry.doc.data.file.variants.basis ?? null
        }
    ]);
};

/**
 * Runs the `compress` pipeline message as the hosted `texture-compress` job does. The target's task
 * runs while its formats compress; only basis compresses here, so the others end like a failed
 * hosted job, with the task cleared and no variant.
 *
 * @param data - The message data.
 */
export const textureCompress = async ({ asset, source, options }: CompressData) => {
    const id = Number(asset);
    const target = assets.get(id);
    const meta = assets.get(Number(source ?? id))?.doc.data.meta;

    // what hosted rejects before starting the task
    if (
        !target ||
        !meta ||
        !Array.isArray(options?.formats) ||
        options.formats.some((f) => !COMPRESS_FORMATS.includes(f)) ||
        meta.width > MAX_COMPRESS_SIZE ||
        meta.height > MAX_COMPRESS_SIZE
    ) {
        return;
    }

    await submit(id, [{ p: ['task'], oi: 'running', od: target.doc.data.task }]);
    const [err] = await Promise.all(options.formats.map((f) => f === 'basis' && compressBasis(id, options))).then(
        () => [null],
        (e: unknown) => [e]
    );
    if (assets.has(id)) {
        await submit(id, [{ p: ['task'], oi: null, od: assets.get(id).doc.data.task }]);
    }
    if (err) {
        throw err;
    }
};

/**
 * Compresses a converted texture again in the formats its `meta.compress` enables, as the hosted
 * `texture-convert` job's `startTextureCompressJob` does.
 *
 * @param id - The converted texture asset id.
 * @param source - The asset it was converted from.
 */
const compressFromMeta = (id: number, source: number) => {
    const d = assets.get(id)?.doc.data;
    const c = d?.meta?.compress;
    const formats = COMPRESS_FORMATS.filter((f) => c?.[f]);
    if (formats.length) {
        textureCompress({
            asset: id,
            source,
            options: {
                formats,
                alpha: c.alpha && (d.meta.alpha || d.meta.type?.toLowerCase() === 'truecoloralpha'),
                pvrBpp: c.pvrBpp,
                mipmaps: d.data?.mipmaps,
                normals: c.normals,
                quality: c.quality,
                compressionMode: c.compressionMode,
                noFlip: true
            }
        }).catch(console.error);
    }
};

/**
 * Drops texture variants for the `delete-variant` pipeline message, as the hosted
 * `asset-delete-variant` job does, leaving the task alone.
 *
 * @param data - The message data: the `asset` and the `options.formats` to drop.
 */
export const deleteVariant = async ({
    asset,
    options
}: {
    asset: number;
    options?: { formats?: string[]; format?: string };
}) => {
    const id = Number(asset);
    const entry = assets.get(id);
    const variants = entry?.doc.data.file?.variants;
    const gone = (options?.formats ?? (options?.format ? [options.format] : [])).filter((f) => variants?.[f]);
    if (!gone.length) {
        return;
    }
    // a new object, since storage compares file fields by reference
    if (entry.variants) {
        entry.variants = Object.fromEntries(Object.entries(entry.variants).filter(([f]) => !gone.includes(f)));
    }
    await submit(
        id,
        gone.map((f) => ({ p: ['file', 'variants', f], od: variants[f] }))
    );
};

/**
 * Builds a bundle's archive, standing in for the `bundle-update` job's tar: each member's file at
 * `files/assets/<id>/<revision>/<filename>`, where launch points the members of a loaded bundle.
 * A plain ustar, which the engine's `Untar` reads.
 *
 * @param members - The bundle's asset ids.
 * @returns The archive.
 */
const bundleFile = (members: number[]) => {
    const enc = new TextEncoder();
    const blocks: Uint8Array[] = [];

    for (const id of members) {
        const entry = assets.get(Number(id));
        if (!entry?.part) {
            continue;
        }

        const name = `files/assets/${id}/${entry.doc.data.revision}/${entry.part.filename}`;
        const bytes = new Uint8Array(entry.part.bytes);

        // a long name splits into the ustar prefix, which the engine joins back without a separator
        const cut = enc.encode(name).length > 100 ? name.lastIndexOf('/') + 1 : 0;
        const header = new Uint8Array(512);
        const put = (value: string, at: number) => header.set(enc.encode(value), at);
        put(name.slice(cut), 0);
        put('0000644\0', 100);
        put('0000000\0', 108);
        put('0000000\0', 116);
        put(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124);
        put('00000000000\0', 136);
        put('        ', 148);
        put('0', 156);
        put('ustar\0', 257);
        put('00', 263);
        put(name.slice(0, cut), 345);
        put(`${header.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `, 148);

        blocks.push(header, bytes, new Uint8Array((512 - (bytes.length % 512)) % 512));
    }
    blocks.push(new Uint8Array(1024));

    const out = new Uint8Array(blocks.reduce((sum, b) => sum + b.length, 0));
    let at = 0;
    for (const b of blocks) {
        out.set(b, at);
        at += b.length;
    }
    return out.buffer;
};

/**
 * Serves an asset's file as an attachment, as hosted `controllers/assets/download.ts` does for
 * everything it does not zip.
 *
 * @param id - The asset id.
 * @returns The file bytes.
 */
export const assetDownload = (id: number): RestReply => {
    const entry = assets.get(id);
    if (!entry) {
        return NOT_FOUND;
    }

    const d = entry.doc.data;
    if (!d.source && ARCHIVE_TYPES.has(d.type)) {
        return { status: 404, body: { error: 'not available in local mode' } };
    }
    if (!entry.part) {
        return { status: 404, body: { error: 'Not Found' } };
    }

    const { filename, type, bytes } = entry.part;
    return {
        status: 200,
        body: bytes,
        type,
        disposition: `attachment;filename*=utf-8''${encodeURIComponent(filename)}`
    };
};

/**
 * Serves an asset's bytes by its virtual path, the folder names then the filename, as launch
 * builds them in `assets-sync.ts`.
 *
 * @param path - The url-encoded path under `/api/assets/files/`.
 * @returns The file bytes.
 */
export const assetFileByPath = (path: string): RestReply => {
    const names = path.split('/').map(decodeURIComponent);
    const filename = names.pop();
    const match = [...assets].find(
        ([, { doc, part, variants }]) =>
            [part, ...Object.values(variants ?? {})].some((f) => f?.filename === filename) &&
            (doc.data.path as number[]).map((id) => assets.get(id)?.doc.data.name).join('/') === names.join('/')
    );
    return match ? assetFile(match[0], filename) : NOT_FOUND;
};

/**
 * Creates a text asset's `documents` doc from its file the first time a page fetches or subscribes
 * to it, as hosted's realtime server does. Other ids are left alone.
 *
 * @param id - The asset id, which is also the document id.
 * @returns Settles once the document exists.
 */
export const documentLoad = (id: number) => {
    const entry = assets.get(id);
    if (!documents.has(id) && entry && TEXT_TYPES.has(entry.doc.data.type)) {
        const doc = conn.get('documents', `${id}`);
        const created = wait((cb) => doc.create(textOf(entry.part), 'text', cb));

        // let a later request retry
        created.catch(() => documents.delete(id));
        documents.set(id, created);
    }
    return documents.get(id);
};

/**
 * Writes a document back to its asset's file, standing in for the `document-save` pipeline job:
 * the bytes are replaced and the asset's `file` gets the new size and hash.
 *
 * @param id - The asset id.
 */
export const documentSave = async (id: number) => {
    const entry = assets.get(id);
    if (!entry || !documents.has(id)) {
        throw new Error('document not open');
    }

    const doc = await fetchDocument(id);
    const bytes = new TextEncoder().encode(doc.data as string).buffer;
    const d = entry.doc.data;
    const filename = entry.part?.filename ?? d.name;

    entry.part = { filename, type: entry.part?.type ?? MIME[extension(filename)] ?? 'text/plain', bytes };
    await submit(id, [
        { p: ['file'], oi: { filename, size: bytes.byteLength, hash: await digest(bytes) }, od: d.file }
    ]);
};

/**
 * Applies a `PUT /api/assets/:id` form: rename (which also renames the file), reparent, and file
 * replacement. Everything lands as sharedb ops, so every page sees it.
 *
 * @param id - The asset id.
 * @param form - The multipart fields.
 * @returns The updated asset JSON.
 */
export const assetUpdate = async (id: number, form: Form): Promise<RestReply> => {
    const entry = assets.get(id);
    if (!entry) {
        return NOT_FOUND;
    }

    const d = entry.doc.data;
    const ops: object[] = [];
    const name = str(form, 'name');

    if (name && name !== d.name) {
        if (entry.part && d.file) {
            const ext = extension(entry.part.filename);
            const filename = extension(name) === ext ? name : name + ext;
            if (filename !== entry.part.filename) {
                // variants keep their own extensions, as hosted's rename replaces only the base name
                const [from, to] = [entry.part.filename, filename].map((f) => f.slice(0, f.length - ext.length));
                const rename = <T extends { filename: string }>(v: T) => ({
                    ...v,
                    filename: v.filename.replace(from, to)
                });
                if (entry.variants) {
                    entry.variants = Object.fromEntries(
                        Object.entries(entry.variants).map(([fmt, v]) => [fmt, rename(v)])
                    );
                }
                const variants =
                    d.file.variants &&
                    Object.fromEntries(
                        Object.entries<{ filename: string }>(d.file.variants).map(([fmt, v]) => [fmt, rename(v)])
                    );
                entry.part = { ...entry.part, filename };

                // hosted replaces the whole file, so observers see `file:set`; the code editor closes
                // a renamed script's tab on it
                ops.push({ p: ['file'], oi: { ...d.file, filename, ...(variants && { variants }) }, od: d.file });
            }
        }
        ops.push({ p: ['name'], oi: name, od: d.name });
    }

    if (form.parent !== undefined) {
        const parent = form.parent === 'null' ? null : Number(form.parent);
        const current = d.path.length ? d.path[d.path.length - 1] : null;
        if (current !== parent) {
            ops.push({ p: ['path'], oi: path(parent), od: d.path });
        }
    }

    const file = part(form, 'file');
    if (file) {
        entry.part = { ...file, filename: entry.part?.filename ?? file.filename };
        const size = file.bytes.byteLength;
        const hash = await digest(file.bytes);

        // an asset without a file yet, like a cubemap getting its prefiltered data, gets a whole one
        ops.push(
            ...(d.file
                ? [
                      { p: ['file', 'size'], oi: size, od: d.file.size },
                      { p: ['file', 'hash'], oi: hash, od: d.file.hash }
                  ]
                : [{ p: ['file'], oi: { filename: entry.part.filename, size, hash }, od: null }])
        );

        // the upload job starts a texture's variants over
        if (d.file && (d.type === 'texture' || d.type === 'textureatlas') && !d.source) {
            ops.push({ p: ['file', 'variants'], oi: {}, od: d.file.variants ?? null });
            entry.variants = {};
        }

        // hosted clears the flag with the new file and sets it once the thumbnails exist, which is
        // what makes a page reload them
        if (d.has_thumbnail) {
            ops.push({ p: ['has_thumbnail'], oi: false, od: true });
        }
    }

    if (ops.length) {
        await submit(id, ops);
    }

    if (file) {
        entry.thumbs = await thumbnails(entry.doc.data, entry.part);
        if (entry.thumbs) {
            await submit(id, [{ p: ['has_thumbnail'], oi: true, od: false }]);
        }
    }

    // an open document follows its file, as the upload job's `updateScriptDocument` does
    if (file && documents.has(id)) {
        const doc = await fetchDocument(id);
        const old = doc.data as string;
        const text = textOf(entry.part);
        if (old !== text) {
            const op = [...(old ? [{ d: old.length }] : []), ...(text ? [text] : [])];
            await wait((cb) => doc.submitOp(op, {}, cb));
        }
    }

    if (file && str(form, 'noConvert') !== 'true' && (d.type === 'scene' || d.type === 'texture' || d.type === 'textureatlas')) {
        await submit(id, [
            { p: ['task'], oi: 'running', od: d.task },
            { p: ['taskInfo'], oi: null, od: d.taskInfo }
        ]);
        if (d.type === 'scene') {
            importScene(id, form).catch(console.error);
        } else {
            importTexture(id, form).catch((err: unknown) => importError(id, err));
        }
    } else if (file && (d.type === 'model' || d.type === 'gsplat')) {
        assetMeta(id).catch((err: unknown) => console.error('local asset meta failed', err));
    }

    return { status: 200, body: render(id) };
};

/**
 * Deletes assets and everything under them, then tells every page.
 *
 * @param ids - The asset ids.
 * @returns An empty 200.
 */
export const assetDelete = async (ids: number[]): Promise<RestReply> => {
    const doomed = new Set(ids.filter((id) => assets.has(id)));
    for (const [id, { doc }] of assets) {
        if ((doc.data?.path as number[] | undefined)?.some((p) => doomed.has(p))) {
            doomed.add(id);
        }
    }

    const scripts = new Set([...doomed].filter((id) => assets.get(id).doc.data.type === 'script'));
    const templates = new Set([...doomed].filter((id) => assets.get(id).doc.data.type === 'template'));

    for (const id of doomed) {
        const entry = assets.get(id);

        // an overlapping delete from another tab may have removed it while this one awaited
        if (!entry) {
            continue;
        }
        await wait((cb) => entry.doc.del({}, cb));
        entry.doc.destroy();
        assets.delete(id);
    }

    broadcast('assets.delete', { assets: [...doomed].map(String) });

    if (scripts.size) {
        await orderRemove(scripts);
    }
    if (templates.size) {
        await templateUnlink(templates);
    }

    return { status: 200, body: {} };
};

/**
 * Turns the instances of deleted templates back into plain entities, in every scene and remaining
 * template, as the hosted `asset-delete` job's `HandleDeleteTemplateAssets` does.
 *
 * @param ids - The deleted template ids.
 */
const templateUnlink = async (ids: Set<number>) => {
    const ops = (entities: Record<string, Record<string, unknown>> = {}, base: string[] = []) =>
        Object.values(entities)
            .filter((ent) => ids.has(Number(ent.template_id)))
            .flatMap((ent) =>
                TEMPLATE_FIELDS.map((field) => ({
                    p: [...base, 'entities', ent.resource_id, field],
                    oi: null,
                    od: ent[field]
                }))
            );

    const scenes = fetchScenes();
    const templates = [...assets.values()].filter(({ doc }) => doc.data.type === 'template');
    await Promise.all([
        ...scenes.map((s) => submitScene(s, ops(s.data?.entities))),
        ...templates.map(({ doc }) => submitDoc(doc, ops(doc.data.data?.entities, ['data'])))
    ]);
};

/**
 * Drops a cubemap's prefiltered data, standing in for the `cubemap-clear` pipeline job the
 * `cubemap:clear:` realtime message starts.
 *
 * @param id - The cubemap asset id.
 */
export const cubemapClear = async (id: number) => {
    const entry = assets.get(id);
    if (entry?.doc.data.type !== 'cubemap' || !entry.doc.data.file) {
        return;
    }
    entry.part = undefined;
    await submit(id, [{ p: ['file'], oi: null, od: entry.doc.data.file }]);
};

/**
 * Rewrites one attribute the way the `script-attributes` job does before it is stored: an `enum`
 * is a list of single-key objects out of the parser, but an ordered map in the document, and a
 * `json` attribute's `schema` items carry enums of their own.
 *
 * @param attr - A parsed attribute.
 * @returns The attribute in document shape.
 */
const convertAttr = (attr: ParsedAttr): StoredAttr => ({
    ...attr,
    ...(attr.enum && {
        enum: { order: attr.enum.map((o) => Object.keys(o)[0]), options: Object.assign({}, ...attr.enum) }
    }),
    ...(attr.schema && { schema: attr.schema.map(convertAttr) })
});

/**
 * The default value for one stored attribute declaration, mirroring the job's
 * `script-attrs/default-script-attr-value.js`: a declared default of the right type wins, else the
 * type's own default, with a `json` attribute's sub-schema and a `curve`'s keys filled in.
 *
 * @param decl - The attribute declaration, in document shape.
 * @returns The default value.
 */
const defaultAttr = (decl: StoredAttr): unknown => {
    const declared = decl.default;
    const typed = (v: unknown) => typeof v === ATTR_JS_TYPE[decl.type];

    if (decl.array) {
        return Array.isArray(declared) && declared.every(typed) ? declared : [];
    }

    if (declared !== undefined && declared !== null && typed(declared)) {
        return declared;
    }

    const value = structuredClone(ATTR_DEFAULT[decl.type]);
    const params = decl.color ?? decl.curves;

    if (decl.type === 'curve' && params) {
        // one key pair per declared parameter, flat for a single one; a color curve starts at 1
        const y = decl.color ? 1 : 0;
        (value as { keys: unknown[] }).keys =
            params.length === 1 ? [0, y] : Array.from({ length: params.length }, () => [0, y]);
    } else if (decl.type === 'json') {
        for (const field of decl.schema ?? []) {
            (value as Record<string, unknown>)[field.name] = defaultAttr(field);
        }
    }

    return value;
};

/**
 * Whether two attribute values or declarations are the same, as the job's `isDeepEqual`: by
 * identity, or by their own keys for objects and arrays.
 *
 * @param a - One value.
 * @param b - The other value.
 * @returns Whether they are equal.
 */
const same = (a: unknown, b: unknown): boolean => {
    if (a === b) {
        return true;
    }
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
        return false;
    }
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
    );
};

/**
 * Whether a curve value's keys are the wrong shape for `count` declared parameters.
 *
 * @param keys - The value's keys.
 * @param count - The declared parameter count.
 * @returns Whether the keys need rebuilding.
 */
const badCurve = (keys: unknown[], count: number) =>
    count === 1 ? Array.isArray(keys[0]) : !Array.isArray(keys[0]) || keys.length !== count;

/**
 * Whether an entity's value for an attribute has to be rewritten, mirroring the job's
 * `script-attrs/is-attr-default-needed.js`: a missing value, a changed type, array flag or json
 * schema, a value still at the old default, or a curve that no longer fits its declaration.
 *
 * @param decl - The attribute declaration, in document shape.
 * @param orig - The declaration the value was written for; the same one for a new attribute.
 * @param value - The entity's current value, if any.
 * @returns Whether to rewrite the value.
 */
const needsDefault = (decl: StoredAttr, orig: StoredAttr, value: unknown) => {
    if (value === undefined || decl.type !== orig.type || !!decl.array !== !!orig.array) {
        return true;
    }

    if ((decl.type === 'json' && !same(decl.schema, orig.schema)) || same(value, defaultAttr(orig))) {
        return true;
    }

    if (decl.type !== 'curve') {
        return false;
    }

    const params = decl.color ?? decl.curves;
    const keys = (v: unknown) => (v as { keys?: unknown[] })?.keys;

    if (!params) {
        return !keys(value) || Array.isArray(keys(value)[0]);
    }

    return decl.array
        ? !Array.isArray(value) || value.some((v) => badCurve(keys(v) ?? [], params.length))
        : badCurve(keys(value) ?? [], params.length);
};

/**
 * A json value rebuilt for a new schema, mirroring the job's `script-attrs/attr-val-for-json.js`:
 * the new defaults, with every field that still fits its declaration carried over.
 *
 * @param decl - The attribute declaration, in document shape.
 * @param orig - The declaration the value was written for.
 * @param value - The entity's current value.
 * @returns The rebuilt value, or null when the default applies instead.
 */
const jsonValue = (decl: StoredAttr, orig: StoredAttr, value: unknown) => {
    if (!value || decl.type !== 'json' || orig.type !== 'json' || decl.array !== orig.array) {
        return null;
    }

    const rebuild = (item: Record<string, unknown>) => {
        const out = defaultAttr({ ...decl, array: false }) as Record<string, unknown>;
        for (const field of orig.schema ?? []) {
            const next = decl.schema?.find((f) => f.name === field.name);
            const cur = item[field.name];
            if (next && cur !== undefined && !needsDefault(next, field, cur)) {
                out[field.name] = structuredClone(cur);
            }
        }
        return out;
    };

    if (!decl.array) {
        return rebuild(value as Record<string, unknown>);
    }

    const items = value as (Record<string, unknown> | null)[];
    return items.length ? items.map((item) => (item ? rebuild(item) : item)) : null;
};

/**
 * The scene ops that bring one entity's stored attributes in line with a script declaration,
 * mirroring the conflicts the job's `script-attrs/script-attr-ent-conflicts.js` builds.
 *
 * @param ent - The entity node from the scene document.
 * @param name - The script class name.
 * @param script - The script declaration.
 * @param orig - The declaration the entity's values were written for, if the class had one.
 * @returns The ops, relative to the scene document.
 */
const scriptAttrOps = (ent: SceneEntity, name: string, script: StoredScript, orig = script) => {
    const entry = ent?.components?.script?.scripts?.[name];
    if (!entry) {
        return [];
    }

    const p = ['entities', ent.resource_id, ...ENT_SCRIPTS_PATH, name, 'attributes'];
    const current = entry.attributes;
    const ops: object[] = current ? [] : [{ p, oi: {} }];

    for (const [attr, value] of Object.entries(current ?? {})) {
        if (!script.attributes[attr]) {
            ops.push({ p: [...p, attr], od: value });
        }
    }

    for (const attr of script.attributesOrder ?? Object.keys(script.attributes)) {
        const decl = script.attributes[attr];
        const prev = orig.attributes[attr] ?? decl;
        const value = current?.[attr];

        if (!decl || !needsDefault(decl, prev, value)) {
            continue;
        }

        const next = jsonValue(decl, prev, value) ?? defaultAttr(decl);

        // an op that writes the same value would only churn every page
        if (value !== undefined && same(next, value)) {
            continue;
        }
        ops.push(value === undefined ? { p: [...p, attr], oi: next } : { p: [...p, attr], oi: next, od: value });
    }

    return ops;
};

/**
 * Stores a parse result on a script asset, standing in for the `handle_parsed_script` pipeline job:
 * the entities of every scene and template that run a parsed class are first brought in line with
 * its new declaration, then parsed classes replace the stored ones, classes gone from the file are
 * dropped, and `loading` follows the result. As hosted, entities keep the classes gone from the
 * file.
 *
 * @param id - The script asset id.
 * @param result - The `parse_result` the editor sent with the job.
 */
export const assetScriptAttrs = async (id: number, result: ParseResult) => {
    const entry = assets.get(id);
    if (!entry) {
        return;
    }

    const data = entry.doc.data.data ?? {};
    const orig = (data.scripts ?? {}) as Record<string, StoredScript>;
    const parsed: Record<string, StoredScript> = Object.fromEntries(
        Object.entries(result.scripts).map(([name, script]) => [
            name,
            {
                attributesOrder: script.attributesOrder ?? [],
                attributes: Object.fromEntries(
                    Object.entries(script.attributes).map(([attr, decl]) => [attr, convertAttr(decl)])
                )
            }
        ])
    );

    // against the stored declarations, so before the asset takes the new ones
    const entityOps = (entities: Record<string, SceneEntity> = {}) =>
        Object.values(entities).flatMap((ent) =>
            Object.entries(parsed).flatMap(([name, script]) => scriptAttrOps(ent, name, script, orig[name]))
        );

    const scenes = fetchScenes();
    const templates = [...assets.values()].filter(({ doc }) => doc.data.type === 'template');

    await Promise.all([
        ...scenes.map((s) => submitScene(s, entityOps(s.data?.entities))),
        ...templates.map(({ doc }) =>
            submitDoc(
                doc,
                entityOps(doc.data.data?.entities).map((op) => ({ ...op, p: ['data', ...(op as { p: unknown[] }).p] }))
            )
        )
    ]);

    const ops: object[] = [];

    for (const name of Object.keys(orig)) {
        if (!parsed[name]) {
            ops.push({ p: ['data', 'scripts', name], od: orig[name] });
        }
    }

    for (const [name, script] of Object.entries(parsed)) {
        const p = ['data', 'scripts', name];
        ops.push(name in orig ? { p, oi: script, od: orig[name] } : { p, oi: script });
    }

    if (result.loading !== data.loading) {
        const p = ['data', 'loading'];
        ops.push(data.loading === undefined ? { p, oi: result.loading } : { p, oi: result.loading, od: data.loading });
    }

    await submitDoc(entry.doc, ops);
};

/**
 * Fills in the attribute defaults of a script just added to entities, standing in for the
 * `set_entity_defaults` pipeline job: the script asset is found by class name, attributes its
 * declaration no longer has are dropped, and the rest get their defaults. Submitted on the
 * worker's own connection, so every page picks the ops up the way it does the hosted job's.
 *
 * @param sceneId - The scene document id.
 * @param name - The script class added to the entities.
 * @param entIds - The resource ids of the entities it was added to.
 * @returns An error message if no asset declares the script, which hosted also fails the job on.
 */
export const entityScriptDefaults = async (sceneId: string, name: string, entIds: string[]) => {
    const script = [...assets.values()]
        .map(({ doc }) => doc.data.data?.scripts)
        .find((scripts) => scripts && Object.hasOwn(scripts, name))?.[name] as StoredScript;

    if (!script) {
        return `local pipeline: script '${name}' has not been parsed`;
    }

    const snap = peek('scenes', sceneId) as { v: number; data: any };
    const ops = entIds.flatMap((id) => scriptAttrOps(snap?.data?.entities?.[id], name, script));

    if (ops.length) {
        await submitAt('scenes', sceneId, snap.v, ops);
    }
};

/**
 * Moves assets under a new parent, keeping the relative paths of anything inside them. This is the
 * `fs` realtime message the asset panel sends when dragging, not a REST route.
 *
 * @param ids - The asset ids to move.
 * @param to - The target folder id, or null for the root.
 */
export const assetMove = async (ids: number[], to: number | null) => {
    // the checks and messages of the hosted `asset-move` job, which hosted's realtime server only logs
    if (to !== null && assets.get(to)?.doc.data.type !== 'folder') {
        throw new Error('not found: parent');
    }

    const found = ids.filter((id) => assets.has(id));
    const parents = (id: number) => assets.get(id).doc.data.path as number[];

    // a selected asset inside a selected folder moves with it
    const moved = found.filter((id) => !parents(id).some((p) => found.includes(p)));
    if (!moved.length) {
        throw new Error('not found: assets');
    }

    const base = path(to);
    const from = parents(moved[0]);
    if ((from[from.length - 1] ?? null) === to) {
        return;
    }
    if (moved.some((id) => base.includes(id))) {
        throw new Error('cannot move assets to its own child');
    }
    if (moved.some((id) => parents(id).length !== from.length || parents(id).at(-1) !== from.at(-1))) {
        throw new Error('cannot move assets from different folders');
    }

    for (const id of moved) {
        // an overlapping delete from another tab may have removed it while this one awaited
        if (!assets.has(id)) {
            continue;
        }

        const descendants = [...assets].filter(([, { doc }]) => (doc.data.path as number[]).includes(id));

        // the hosted job's guard against a path naming a folder twice
        const paths = descendants.map(([, { doc }]) => {
            const p = doc.data.path as number[];
            return [...base, ...p.slice(p.indexOf(id))];
        });
        if ([base, ...paths].some((p) => new Set(p).size !== p.length)) {
            throw new Error('asset path contains duplicate folder ids');
        }

        await submit(id, [{ p: ['path'], oi: base, od: assets.get(id).doc.data.path }]);

        for (const [child, { doc }] of descendants) {
            const p = doc.data.path as number[];
            await submit(child, [{ p: ['path'], oi: [...base, ...p.slice(p.indexOf(id))], od: p }]);
        }
    }
};
