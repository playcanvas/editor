import { API_PATH } from '@/common/base-href';

/**
 * Stands in for `src/sw/url-map.sw.ts` in local mode. Native loads under `/api/` (module imports
 * and `<script src>`) never reach the page's fetch shim, so they are relayed to the page, which
 * answers them from the local backend. Nothing needs mapping, since the backend resolves asset files
 * by path.
 */
const worker = self as unknown as ServiceWorkerGlobalScope;

// a relayed load gives up after this long rather than hanging the page's import or image
const RELAY_TIMEOUT = 30000;

type Reply = { status: number; body: ArrayBuffer; type: string | null; disposition?: string | null };

/**
 * Asks the page a request came from, or any open page, to fetch it through its shim.
 *
 * @param event - The intercepted fetch.
 * @returns The page's reply.
 */
const relay = async (event: FetchEvent) => {
    const own = await worker.clients.get(event.clientId);

    // only windows run the shim, so a worker's own request goes to an open page
    const client = own?.type === 'window' ? own : (await worker.clients.matchAll({ type: 'window' }))[0];
    if (!client) {
        return new Response(null, { status: 404 });
    }

    const { port1, port2 } = new MessageChannel();
    const reply = new Promise<Reply | null>((resolve) => {
        port1.onmessage = (e: MessageEvent<Reply>) => resolve(e.data);
        setTimeout(() => resolve(null), RELAY_TIMEOUT);
    });
    client.postMessage({ type: 'local-fetch', url: event.request.url }, [port2]);

    const res = await reply;
    if (!res) {
        return new Response(null, { status: 504 });
    }
    return new Response(res.body, {
        status: res.status,
        headers: {
            ...(res.type && { 'Content-Type': res.type }),
            ...(res.disposition && { 'Content-Disposition': res.disposition })
        }
    });
};

// launch's `sw:initialize` waits on an ack for each mapping it registers
worker.addEventListener('message', (event) => {
    const message = event.data?.message;
    if (message === 'importmap:claim') {
        worker.clients.claim();
    } else if (message) {
        event.source?.postMessage({ message: `${message}:success` });
    }
});

worker.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    // only the local api's own path: a hosted page this worker ends up controlling, e.g. after sign-in,
    // keeps every request it makes
    if (url.origin === worker.location.origin && url.pathname.startsWith(API_PATH)) {
        event.respondWith(relay(event));
    }
});

worker.addEventListener('install', (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()));

export {};
