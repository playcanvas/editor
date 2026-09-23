/**
 * Stands in for `src/sw/url-map.sw.ts` in lite mode. Native loads under `/api/` (module imports
 * and `<script src>`) never reach the page's fetch shim, so they are relayed to the page, which
 * answers them from the lite backend. Nothing needs mapping, since the backend resolves asset files
 * by path.
 */
const worker = self as unknown as ServiceWorkerGlobalScope;

type Reply = { status: number; body: ArrayBuffer; type: string | null };

/**
 * Asks the page a request came from, or any open page, to fetch it through its shim.
 *
 * @param event - The intercepted fetch.
 * @returns The page's reply.
 */
const relay = async (event: FetchEvent) => {
    const client =
        (await worker.clients.get(event.clientId)) ?? (await worker.clients.matchAll({ type: 'window' }))[0];
    if (!client) {
        return new Response(null, { status: 404 });
    }

    const { port1, port2 } = new MessageChannel();
    const reply = new Promise<Reply>((resolve) => {
        port1.onmessage = (e: MessageEvent<Reply>) => resolve(e.data);
    });
    client.postMessage({ type: 'lite-fetch', url: event.request.url }, [port2]);

    const { status, body, type } = await reply;
    return new Response(body, { status, headers: type ? { 'Content-Type': type } : {} });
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
    if (url.origin === worker.location.origin && url.pathname.startsWith('/api/')) {
        event.respondWith(relay(event));
    }
});

worker.addEventListener('install', (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()));

export {};
