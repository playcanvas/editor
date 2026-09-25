import type ShareDB from 'sharedb';

import { BRANCH_ID, PROJECT_ID, PROJECT_SETTINGS_ID, USER_ID } from './config-base';
import { sceneIds } from './scenes';
import type { RestReply } from './worker-client';

// item id, sharedb doc id and unique id are all the same number here; starts above the seeded ids
const FIRST_ID = 100;

// extensions the backend treats as already-converted, i.e. not a source asset. mirrors
// `TARGET_EXTENSIONS` in the monorepo's shared libs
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

// the asset types the code editor opens, each backed by a `documents` doc holding its file as text.
// mirrors the collab server's `documents.ts`
const TEXT_TYPES = new Set(['css', 'html', 'json', 'script', 'shader', 'text']);

// the js type a declared attribute default must have to be usable, and the value used when it
// hasn't one. both mirror `ATTR_DECL_TO_JS_TYPE` / `ATTR_TYPE_TO_DEFAULT` in the monorepo's
// `script-attrs/script-attr-utils.js`, including the types missing from either map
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

export type Part = { filename: string; type: string; bytes: ArrayBuffer };

export type Form = Record<string, string | Part>;

// the client-side connection type, which is what `Backend.connect()` hands back
type Conn = ReturnType<ShareDB['connect']>;

type Entry = { doc: ReturnType<Conn['get']>; created: string; part?: Part };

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

const wait = (fn: (cb: (err: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

const path = (parent: number | null): number[] =>
    parent ? [...((assets.get(parent)?.doc.data.path as number[]) ?? []), parent] : [];

const fileUrl = (id: number, filename: string) =>
    `/api/assets/${id}/file/${encodeURIComponent(filename)}?branchId=${BRANCH_ID}`;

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
 * Keeps a script in the loading order while it is preloaded, as the collab server does when a page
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

// the collab server stores documents with LF line endings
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
    const doc = conn.get('assets', `${id}`);
    await wait((cb) => doc.create(data, cb));
    await wait((cb) => doc.subscribe(cb));
    watchPreload(id, doc);

    assets.set(id, { doc, created: new Date().toISOString(), part: stored });
    next = Math.max(next, id + 1);
};

/**
 * Creates an asset from a `POST /api/assets` form, mirroring the field handling of the backend's
 * `Asset.create()` and the document shape of `pipeline.asset.create`.
 *
 * @param form - The multipart fields.
 * @returns The created asset JSON.
 */
export const assetCreate = async (form: Form): Promise<RestReply> => {
    const upload = part(form, 'file');
    const type = str(form, 'type');
    const name = str(form, 'name') ?? upload?.filename;
    const source = upload ? type !== 'binary' && !TARGET_EXTENSIONS.has(extension(upload.filename)) : type === 'folder';
    const parent = form.parent ? Number(form.parent) : null;
    const data = str(form, 'data');
    const meta = str(form, 'meta');
    const tags = str(form, 'tags');
    const sourceAssetId = str(form, 'source_asset_id');

    const id = next++;
    const created = new Date().toISOString();

    let stored: Part | undefined;
    if (upload) {
        const ext = extension(upload.filename);
        const filename = extension(name) === ext ? name : name + ext;
        stored = { filename, type: upload.type || MIME[ext] || 'application/octet-stream', bytes: upload.bytes };
    }

    const file = stored
        ? { filename: stored.filename, size: stored.bytes.byteLength, hash: await digest(stored.bytes) }
        : null;

    const doc = conn.get('assets', `${id}`);
    await wait((cb) =>
        doc.create(
            {
                branch_id: BRANCH_ID,
                checkpoint_id: 0,
                data: data ? JSON.parse(data) : type === 'script' ? { ...SCRIPT_DATA } : null,
                has_thumbnail: false,
                file,
                immutable_backup: null,
                item_id: `${id}`,
                license: null,
                i18n: {},
                meta: meta ? JSON.parse(meta) : null,
                name,
                path: path(parent),
                preload: !source && str(form, 'preload') === 'true',
                exclude: false,
                region: null,
                revision: 1,
                same_as_backup: 0,
                scope: { type: 'project', id: PROJECT_ID },
                source,
                source_asset_id: sourceAssetId ? Number(sourceAssetId) : null,
                tags: tags ? tags.split('\n').filter(Boolean) : [],
                task: null,
                taskInfo: null,
                type,
                user_id: USER_ID
            },
            cb
        )
    );
    await wait((cb) => doc.subscribe(cb));
    watchPreload(id, doc);

    assets.set(id, { doc, created, part: stored });

    if (type === 'script' && doc.data.preload) {
        await orderAdd(id);
    }

    broadcast('asset.new', {
        asset: {
            id: `${id}`,
            branchId: BRANCH_ID,
            type,
            source,
            status: 'complete',
            source_asset_id: sourceAssetId ?? null,
            createdAt: created
        }
    });

    return { status: 201, body: render(id) };
};

/**
 * @param id - The asset id.
 * @returns The asset JSON.
 */
export const assetGet = (id: number): RestReply => (assets.has(id) ? { status: 200, body: render(id) } : NOT_FOUND);

/**
 * @returns Every asset, in the shape the `designer` view of the project asset list returns.
 */
export const assetList = (): RestReply => ({
    status: 200,
    body: [...assets].map(([id, { created }]) => ({
        id,
        uniqueId: id,
        createdAt: created,
        modifiedAt: created
    }))
});

/**
 * Serves an asset's bytes. The filename in the url is ignored, since a rename moves it while the
 * engine and the editor may still be holding an older url.
 *
 * @param id - The asset id.
 * @returns The file bytes.
 */
export const assetFile = (id: number): RestReply => {
    const stored = assets.get(id)?.part;
    return stored ? { status: 200, body: stored.bytes, type: stored.type } : NOT_FOUND;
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
        ([, { doc, part }]) =>
            part?.filename === filename &&
            (doc.data.path as number[]).map((id) => assets.get(id)?.doc.data.name).join('/') === names.join('/')
    );
    return match ? assetFile(match[0]) : NOT_FOUND;
};

/**
 * Creates a text asset's `documents` doc from its file the first time a page fetches or subscribes
 * to it, as the collab server's `documents.getOrLoad` does. Other ids are left alone.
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
        ops.push({ p: ['name'], oi: name, od: d.name });

        if (entry.part) {
            const ext = extension(entry.part.filename);
            const filename = extension(name) === ext ? name : name + ext;
            if (filename !== entry.part.filename) {
                ops.push({ p: ['file', 'filename'], oi: filename, od: entry.part.filename });
                entry.part = { ...entry.part, filename };
            }
        }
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
        ops.push({ p: ['file', 'size'], oi: file.bytes.byteLength, od: d.file?.size ?? null });
        ops.push({ p: ['file', 'hash'], oi: await digest(file.bytes), od: d.file?.hash ?? null });
    }

    if (ops.length) {
        await submit(id, ops);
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

    return { status: 200, body: {} };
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

const submitDoc = (doc: Entry['doc'], ops: object[]) =>
    ops.length ? wait((cb) => doc.submitOp(ops, {}, cb)) : undefined;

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

    const scenes = await Promise.all(
        sceneIds().map(async (sceneId) => {
            const doc = conn.get('scenes', `${sceneId}`);
            await wait((cb) => doc.fetch(cb));
            return doc;
        })
    );
    const templates = [...assets.values()].filter(({ doc }) => doc.data.type === 'template');

    await Promise.all([
        ...scenes.map((doc) => submitDoc(doc, entityOps(doc.data?.entities))),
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

    const doc = conn.get('scenes', sceneId);
    await wait((cb) => doc.fetch(cb));

    const ops = entIds.flatMap((id) => scriptAttrOps(doc.data?.entities?.[id], name, script));

    if (ops.length) {
        await wait((cb) => doc.submitOp(ops, {}, cb));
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
    // the checks and messages of the hosted `asset-move` job, which the collab server only logs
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

        await submit(id, [{ p: ['path'], oi: base, od: assets.get(id).doc.data.path }]);

        for (const [child, { doc }] of descendants) {
            const p = doc.data.path as number[];
            await submit(child, [{ p: ['path'], oi: [...base, ...p.slice(p.indexOf(id))], od: p }]);
        }
    }
};
