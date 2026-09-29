// the local backend runs in a SharedWorker so the editor, launch and code editor tabs all talk to
// one ShareDB instance. name + url identify it, so every page joins the same worker
const WORKER_URL = '/js/backend/worker.js';
const WORKER_NAME = 'local-backend';

// the job workers the backend hands its cpu-heavy steps to, since a SharedWorker can't start a worker
const JOBS_URL = '/js/backend/jobs.js';
const JOBS_NAME = 'local-backend-jobs';

// job workers per machine: half the cores, 1 to 4, the same on every page so they share the pool
const POOL = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));

// `body` is an ArrayBuffer for file replies, in which case `type` carries its mime type and
// `disposition` the `Content-Disposition` of a download
export type RestReply = { status: number; body: unknown; type?: string; disposition?: string };

type RestMessage = RestReply & { id: number };

let rest: MessagePort;
let nextId = 0;
const pending = new Map<number, (reply: RestReply) => void>();

/**
 * Opens a port to the local backend. Each port gets its own ShareDB agent, so callers that need an
 * independent realtime session must not share one. The port only starts once `onmessage` is set,
 * which the caller is expected to do synchronously.
 *
 * @returns The message port.
 */
export const connect = () => new SharedWorker(WORKER_URL, { name: WORKER_NAME }).port;

/**
 * Routes a REST call through the local backend's router.
 *
 * @param method - The HTTP method.
 * @param url - The request url, e.g. `/api/projects/1/scenes`.
 * @param body - The request body, if any.
 * @returns The status and parsed body.
 */
export const restRequest = (method: string, url: string, body?: unknown) => {
    if (!rest) {
        rest = connect();
        rest.onmessage = (e: MessageEvent<RestMessage>) => {
            const { id, ...reply } = e.data;
            pending.get(id)?.(reply);
            pending.delete(id);
        };
        for (let index = 0; index < POOL; index++) {
            rest.postMessage({ type: 'jobs', index }, [
                new SharedWorker(JOBS_URL, { name: `${JOBS_NAME}-${index}` }).port
            ]);
        }
    }

    const id = ++nextId;
    return new Promise<RestReply>((resolve) => {
        pending.set(id, resolve);
        // a form's file bytes were read just for this request, so they move instead of being copied
        const form = (body as { form?: Record<string, { bytes?: unknown }> } | undefined)?.form ?? {};
        const files = Object.values(form).flatMap((v) => (v?.bytes instanceof ArrayBuffer ? [v.bytes] : []));
        rest.postMessage({ type: 'rest', id, method, url, body }, files);
    });
};
