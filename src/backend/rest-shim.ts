import { API_PATH, BASE_HREF } from '@/common/base-href';

import { assetLoaded, controlled } from './socket';
import type { RestReply } from './worker-client';
import { restRequest } from './worker-client';

const JSON_TYPE = 'application/json';
const CONTENT_TYPE = 'content-type';

// the largest asset file hosted's upload parser takes, and its error past that
const MAX_FILE_SIZE = 512 * 1024 * 1024;
const SIZE_ERROR = 'file: size limit exceeded';

// captured before `installRestShim` replaces the global
const nativeFetch = globalThis.fetch.bind(globalThis);

// the url without the origin, when it is the page's own
const own = (url: string) => (url.startsWith(location.origin) ? url.slice(location.origin.length) : url);

// a same-origin url as the backend routes it: without the origin, and the local api as `/api/`
const path = (url: string) => {
    const local = own(url);
    return local.startsWith(API_PATH) ? `/api/${local.slice(API_PATH.length)}` : local;
};

// only editor-api's own REST calls are intercepted; asset files, the engine and the cdn are not
const isApi = (url: string, method: string) => {
    const local = path(url);
    if (
        local.startsWith('/api/') ||
        /^\/editor\/scene\/\d+\/tips\/[^/?]+(?:\?|$)/.test(local) ||
        /^\/editor\/project\/\d+\/branch(?:\?|$)/.test(local)
    ) {
        return true;
    }

    // under a base, hosted's own services share the origin and the page's urls, so a write outside the
    // base is answered here too rather than reaching them as the signed-in user
    const site = own(url);
    return (
        BASE_HREF !== '/' &&
        site.startsWith('/') &&
        !site.startsWith('//') &&
        !site.startsWith(BASE_HREF) &&
        !['GET', 'HEAD'].includes(method.toUpperCase())
    );
};

/**
 * Routes a REST call to the local backend once the page's service worker can answer the native loads
 * its reply leads to. A created asset is only handed back once this page has loaded it, as hosted,
 * where the reply trails the `asset.new` message.
 *
 * @param method - The HTTP method.
 * @param url - The request path.
 * @param body - The serialized body.
 * @returns The reply.
 */
const request = async (method: string, url: string, body: unknown) => {
    await controlled();
    const reply = await restRequest(method, url, body);
    if (method === 'POST' && /^\/api\/assets(\?|$)/.test(url) && reply.status === 201) {
        await assetLoaded(String((reply.body as { id: number }).id));
    }
    return reply;
};

/**
 * Turns a request body into something structured-cloneable. `FormData` becomes a plain field map
 * whose file parts carry their bytes, which is what the worker's asset routes read.
 *
 * @param body - The body handed to `fetch` or `XMLHttpRequest.send`.
 * @returns The serialized body.
 */
const serialize = async (body: unknown) => {
    // an upload part, as the one file of a form
    if (body instanceof Blob) {
        return { form: { file: { filename: '', type: body.type, bytes: await body.arrayBuffer() } } };
    }
    if (!(body instanceof FormData)) {
        return typeof body === 'string' ? body : undefined;
    }

    const entries: [string, File | string][] = [];
    body.forEach((value, key) => entries.push([key, value as File | string]));

    const form: Record<string, unknown> = {};
    for (const [key, value] of entries) {
        if (typeof value !== 'string' && value.size > MAX_FILE_SIZE) {
            throw new Error(SIZE_ERROR);
        }
        form[key] =
            typeof value === 'string'
                ? value
                : {
                      filename: value.name,
                      type: value.type,
                      bytes: await value.arrayBuffer().catch((err: unknown) => {
                          throw new Error(`file: ${value.name} could not be read (${err})`);
                      })
                  };
    }
    return { form };
};

/**
 * Serializes a request and routes it. A body that can't be sent, a file too big or unreadable,
 * answers as hosted's upload parser does, a 400 whose error the editor shows.
 *
 * @param method - The HTTP method.
 * @param url - The request path.
 * @param body - The body handed to `fetch` or `XMLHttpRequest.send`.
 * @returns The reply.
 */
const answer = (method: string, url: string, body: unknown) =>
    serialize(body).then(
        (data) => request(method, url, data),
        (err: unknown): RestReply => ({
            status: 400,
            body: { error: err instanceof Error ? err.message : String(err) }
        })
    );

const text = (reply: RestReply | null) => {
    const body = reply?.body;
    return body instanceof ArrayBuffer ? new TextDecoder().decode(body) : JSON.stringify(body ?? null);
};

/**
 * The local transport's XHR: answers `/api/*` from the local backend and passes everything else to
 * the real implementation. `status`, `responseText` and friends are accessors on XMLHttpRequest.prototype,
 * so shadowing them here is enough for `src/editor-api/ajax.ts` and the engine's `Http` to read
 * our reply.
 */
export class ApiXhr extends XMLHttpRequest {
    #api = false;

    #method = 'GET';

    #url = '';

    #state: number = XMLHttpRequest.UNSENT;

    #reply: RestReply | null = null;

    #type: XMLHttpRequestResponseType = '';

    #aborted = false;

    /**
     * Settles the request once with a reply, or with an error when there is none.
     *
     * @param reply - The reply, or null on failure.
     * @param type - The event the request ends with.
     */
    #finish(reply: RestReply | null, type: 'load' | 'error') {
        if (this.#aborted) {
            return;
        }
        this.#reply = reply;
        this.#state = XMLHttpRequest.DONE;
        this.dispatchEvent(new Event('readystatechange'));
        this.dispatchEvent(new ProgressEvent(type));
        this.dispatchEvent(new ProgressEvent('loadend'));
    }

    /**
     * @param method - The HTTP method.
     * @param url - The request url.
     * @param args - The remaining native arguments (async, user, password).
     */
    override open(method: string, url: string | URL, ...args: any[]) {
        this.#api = isApi(String(url), method);
        if (!this.#api) {
            super.open(method, url, ...(args as []));
            return;
        }
        this.#method = method;
        this.#url = path(String(url));
        this.#state = XMLHttpRequest.OPENED;
    }

    /**
     * @param name - The header name.
     * @param value - The header value.
     */
    override setRequestHeader(name: string, value: string) {
        if (!this.#api) {
            super.setRequestHeader(name, value);
        }
    }

    /**
     * @param name - The header name.
     * @returns The header value, if any.
     */
    override getResponseHeader(name: string) {
        if (!this.#api) {
            return super.getResponseHeader(name);
        }
        const key = name.toLowerCase();

        // the import upload reads each part's etag, as it does from s3
        return key === CONTENT_TYPE
            ? (this.#reply?.type ?? JSON_TYPE)
            : key === 'etag'
              ? (this.#reply?.etag ?? null)
              : null;
    }

    /**
     * @returns The response headers.
     */
    override getAllResponseHeaders() {
        if (!this.#api) {
            return super.getAllResponseHeaders();
        }
        const etag = this.#reply?.etag;
        return `${CONTENT_TYPE}: ${this.#reply?.type ?? JSON_TYPE}\r\n${etag ? `etag: ${etag}\r\n` : ''}`;
    }

    /**
     * @param body - The request body.
     */
    override send(body?: Document | XMLHttpRequestBodyInit | null) {
        if (!this.#api) {
            super.send(body);
            return;
        }
        answer(this.#method, this.#url, body).then(
            (reply) => this.#finish(reply, 'load'),
            (err: unknown) => {
                console.error('local request failed', this.#url, err);
                this.#finish(null, 'error');
            }
        );
    }

    override abort() {
        if (!this.#api) {
            super.abort();
            return;
        }
        if (this.#aborted || this.#state === XMLHttpRequest.DONE) {
            return;
        }
        this.#aborted = true;
        this.#state = XMLHttpRequest.UNSENT;
        this.dispatchEvent(new ProgressEvent('abort'));
        this.dispatchEvent(new ProgressEvent('loadend'));
    }

    override get readyState() {
        return this.#api ? this.#state : super.readyState;
    }

    override get status() {
        return this.#api ? (this.#reply?.status ?? 0) : super.status;
    }

    override get statusText() {
        if (!this.#api) {
            return super.statusText;
        }
        const status = this.#reply?.status ?? 0;
        return status >= 200 && status < 300 ? 'OK' : 'Not Found';
    }

    override get responseType() {
        return this.#api ? this.#type : super.responseType;
    }

    override set responseType(value: XMLHttpRequestResponseType) {
        this.#type = value;
        if (!this.#api) {
            super.responseType = value;
        }
    }

    override get responseText() {
        return this.#api ? text(this.#reply) : super.responseText;
    }

    override get response() {
        if (!this.#api) {
            return super.response;
        }

        const body = this.#reply?.body ?? null;
        const type = this.#reply?.type ?? JSON_TYPE;

        switch (this.#type) {
            case 'arraybuffer':
                return body instanceof ArrayBuffer ? body : new TextEncoder().encode(text(this.#reply)).buffer;
            case 'blob':
                return new Blob([body instanceof ArrayBuffer ? body : text(this.#reply)], { type });
            case 'json':
                return body instanceof ArrayBuffer ? JSON.parse(text(this.#reply)) : body;
            default:
                return text(this.#reply);
        }
    }
}

/**
 * The local transport's fetch: answers `/api/*` from the local backend and passes everything else
 * to the native fetch captured at load, so it never dispatches through itself.
 *
 * @param input - The request.
 * @param init - The request options.
 * @returns The response.
 */
export const localFetch: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : null;
    const url = req ? req.url : String(input);
    const method = init?.method ?? req?.method ?? 'GET';
    if (!isApi(url, method)) {
        return nativeFetch(input, init);
    }
    const {
        status,
        body: data,
        type,
        disposition,
        etag
    } = await answer(method, path(url), init?.body ?? (req ? await req.text() : null));
    return new Response(data instanceof ArrayBuffer ? data : JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': type ?? JSON_TYPE,
            ...(disposition && { 'Content-Disposition': disposition }),
            ...(etag && { ETag: etag })
        }
    });
};

/**
 * Answers the loads that cannot take the local transport. Native loads under `/api` (module
 * imports, `<script src>`, `<img src>`) reach `api.sw.ts`, which relays them here. The engine's
 * own loaders call the global `fetch` and `XMLHttpRequest`, so those are routed too until they can
 * be given the transport; nothing under `/api` may reach the network, since the static server
 * answers it with a 404.
 */
export const installRestShim = () => {
    globalThis.fetch = localFetch;
    globalThis.XMLHttpRequest = ApiXhr;

    navigator.serviceWorker?.addEventListener('message', async (e: MessageEvent) => {
        if (e.data?.type !== 'local-fetch') {
            return;
        }
        const res = await localFetch(e.data.url).catch(() => new Response(null, { status: 500 }));
        const body = await res.arrayBuffer();
        e.ports[0].postMessage(
            {
                status: res.status,
                body,
                type: res.headers.get(CONTENT_TYPE),
                disposition: res.headers.get('content-disposition')
            },
            [body]
        );
    });
    navigator.serviceWorker?.startMessages();
};
