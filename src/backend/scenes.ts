import type ShareDB from 'sharedb';

import type { Schema } from '../editor-api/schema';

import { duplicateEntities, starterEntities, starterSettings, userData } from './scene-data';
import type { RestReply } from './worker-client';

// the most characters a hosted scene name may have
const MAX_NAME = 1000;

const NOT_FOUND: RestReply = { status: 404, body: { error: 'Scene not found' } };

type Conn = ReturnType<ShareDB['connect']>;

type Entry = { doc: ReturnType<Conn['get']>; modified: string };

/** What the store needs from the seeded project, passed in so node tests can build one. */
export type SceneContext = { schema: Schema; projectId: number; branchId: string; userId: number };

const scenes = new Map<number, Entry>();

// settles once a `user_data` doc exists
const users = new Map<string, Promise<void>>();

let next = 1;
let conn: Conn;
let broadcast: (name: string, data: unknown) => void;
let ctx: SceneContext;

const wait = (fn: (cb: (err: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

/**
 * Renders a scene the way hosted `Scene.render(true)` does for the list and get routes, from the
 * live document so renames made by any page show up.
 *
 * @param id - The scene id.
 * @returns The scene JSON.
 */
const render = (id: number) => {
    const { doc, modified } = scenes.get(id);
    return {
        id,
        uniqueId: id,
        projectId: ctx.projectId,
        name: doc.data.name as string,
        created: doc.data.created as string,
        modified
    };
};

const announce = (name: string, id: number) => broadcast(name, { scene: { id, uniqueId: id, branchId: ctx.branchId } });

/**
 * Registers a created doc and subscribes to it. It is registered first, because the worker's
 * receive middleware rejects subscriptions to scenes it does not know.
 *
 * @param id - The scene id.
 * @param doc - The created document.
 */
const track = async (id: number, doc: Entry['doc']) => {
    const entry = { doc, modified: (doc.data.created as string) ?? new Date().toISOString() };
    scenes.set(id, entry);
    next = Math.max(next, id + 1);
    await wait((cb) => doc.subscribe(cb));
    doc.on('op', () => {
        entry.modified = new Date().toISOString();
    });
};

/**
 * Gives the store its connection, its messenger channel and the seeded project's ids. Runs once,
 * from the worker's own scope.
 *
 * @param connection - A backend connection, independent of the pages'.
 * @param send - Broadcasts a messenger message to every connected page.
 * @param context - The project, branch, user and schema.
 */
export const initScenes = (connection: Conn, send: typeof broadcast, context: SceneContext) => {
    conn = connection;
    broadcast = send;
    ctx = context;
};

/**
 * Creates a scene the seeded project already has, before any page connects, so nothing is
 * announced. Later ids start above it.
 *
 * @param id - The scene id.
 * @param data - The scene document.
 */
export const sceneImport = async (id: number, data: Record<string, unknown>) => {
    const doc = conn.get('scenes', `${id}`);
    await wait((cb) => doc.create(data, cb));
    await track(id, doc);
};

/**
 * @param id - The scene id.
 * @returns Whether the scene exists.
 */
export const sceneExists = (id: number) => scenes.has(id);

/**
 * @returns Every scene id.
 */
export const sceneIds = () => [...scenes.keys()];

/**
 * @returns Every scene, in hosted `listByProjectAndBranch` order: by name ignoring case, then id.
 */
export const sceneList = (): RestReply => ({
    status: 200,
    body: {
        result: [...scenes.keys()]
            .map(render)
            .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id - b.id)
    }
});

/**
 * @param id - The scene id.
 * @returns The scene JSON.
 */
export const sceneGet = (id: number): RestReply => (scenes.has(id) ? { status: 200, body: render(id) } : NOT_FOUND);

/**
 * Creates a scene from a `POST /api/scenes` body, mirroring hosted `controllers/scenes/create.ts`: a
 * starter scene, or a copy of `duplicateFrom` with new entity ids, then `scene.new`.
 *
 * @param body - The JSON body.
 * @returns The created scene JSON.
 */
export const sceneCreate = async (body: unknown): Promise<RestReply> => {
    const { name, duplicateFrom } = JSON.parse(body as string) as { name?: string; duplicateFrom?: number };

    if ((name ?? '').length > MAX_NAME || (name && !name.trim())) {
        return { status: 400, body: { error: 'name: must have non-whitespace content and at most 1000 characters' } };
    }

    const src = duplicateFrom ? scenes.get(Number(duplicateFrom))?.doc.data : null;
    if (duplicateFrom && !src) {
        return NOT_FOUND;
    }

    const id = next++;
    const doc = conn.get('scenes', `${id}`);
    await wait((cb) =>
        doc.create(
            {
                name: name?.trim() || src?.name || 'Untitled',
                created: new Date().toISOString(),
                item_id: `${id}`,
                branch_id: ctx.branchId,
                checkpoint_id: 0,
                scene: id,
                project_id: ctx.projectId,
                settings: src ? structuredClone(src.settings) : starterSettings(ctx.schema),
                entities: src ? duplicateEntities(src.entities, ctx.schema) : starterEntities(ctx.schema)
            },
            cb
        )
    );
    await track(id, doc);

    announce('scene.new', id);
    return { status: 201, body: render(id) };
};

/**
 * Deletes a scene, then tells every page, as hosted `Scene.delete()` does.
 *
 * @param id - The scene id.
 * @returns The deleted scene JSON.
 */
export const sceneDelete = async (id: number): Promise<RestReply> => {
    const entry = scenes.get(id);
    if (!entry) {
        return NOT_FOUND;
    }

    // dropped before the await, so an overlapping delete from another tab 404s
    const body = render(id);
    scenes.delete(id);

    await wait((cb) => entry.doc.del({}, cb));
    entry.doc.destroy();

    announce('scene.delete', id);
    return { status: 200, body };
};

/**
 * Creates a scene's `user_data` doc the first time a page fetches or subscribes to it, as hosted's
 * realtime server does. Other ids are left alone.
 *
 * @param id - The doc id, `<scene>_<user>`.
 * @returns Settles once the document exists.
 */
export const userDataLoad = (id: string) => {
    const [scene, user] = id.split('_').map(Number);
    if (!users.has(id) && scenes.has(scene) && user === ctx.userId) {
        const doc = conn.get('user_data', id);
        const created = wait((cb) => doc.create(userData(ctx.schema, scene, user), cb));

        // let a later request retry
        created.catch(() => users.delete(id));
        users.set(id, created);
    }
    return users.get(id);
};
