import { BASE_HREF } from '@/common/base-href';
import { registerSW } from '@/common/service-worker';

import { MESSENGER_URL, REALTIME_URL, RELAY_URL } from './config-base';
import { connect } from './worker-client';

// tells the worker this port speaks the messenger protocol rather than the realtime one
const MESSENGER_TAG = { type: 'messenger' };

// tells the worker the page is done with this port
const CLOSE_TAG = { type: 'close' };

type Handler = ((e: any) => void) | null;

// the frame prefix `broadcast()` gives a new asset announcement
const ASSET_NEW = '{"name":"asset.new"';

// a create reply stops waiting for its `asset.new` after this long, e.g. when a reconnect missed it
const ASSET_WAIT = 10000;

// the service worker that answers native `/api/` loads, see `vite.config.mjs` LOCAL_SW_ROUTE. it
// claims only the base, so a build under /try/ never controls the hosted pages beside it
const SW_URL = `${BASE_HREF}editor/scene/js/url-map.sw.js`;

// open messenger sockets; without one no `asset.new` ever arrives
let messengers = 0;

// asset subscriptions sent while an `asset.new` is dispatched, or null outside one
let started: Promise<void>[] | null = null;

// resolvers of those subscriptions, keyed by asset doc id, until their reply is dispatched
const subscribing = new Map<string, () => void>();

// the subscriptions each `asset.new` started, keyed by asset id
const announced = new Map<string, Promise<unknown>>();

// `assetLoaded` callers still waiting for an `asset.new`
const awaiting = new Map<string, () => void>();

/**
 * Tracks the asset subscriptions a realtime frame starts or finishes, so `assetLoaded` knows when
 * the page has loaded an announced asset.
 *
 * @param data - A realtime frame.
 * @param sent - Whether the page sent it.
 */
const track = (data: string, sent: boolean) => {
    if (!(sent ? started : subscribing.size) || !data.includes('"c":"assets"')) {
        return;
    }
    const { a, d } = JSON.parse(data) as { a: string; d: string };
    if (a !== 's') {
        return;
    }
    if (sent) {
        started.push(new Promise((resolve) => subscribing.set(d, resolve)));
    } else {
        subscribing.get(d)?.();
        subscribing.delete(d);
    }
};

/**
 * Dispatches a messenger frame, recording the asset subscriptions an `asset.new` starts.
 *
 * @param data - The messenger frame.
 * @param dispatch - Delivers it to the page.
 */
const announce = (data: string, dispatch: () => void) => {
    if (!data.startsWith(ASSET_NEW)) {
        dispatch();
        return;
    }
    const id = String((JSON.parse(data) as { data: { asset: { id: string } } }).data.asset.id);
    started = [];
    dispatch();
    announced.set(id, Promise.all(started));
    started = null;
    awaiting.get(id)?.();
};

/**
 * Settles once this page has handled the `asset.new` for an asset and loaded every subscription it
 * started. Hosted, the create reply trails that message by the file upload, so a page's own asset
 * list is ready by the time the creator's callback reads it.
 *
 * @param id - The asset id.
 * @returns Settles when the asset is loaded, at once on a page without a messenger.
 */
export const assetLoaded = async (id: string) => {
    if (!messengers) {
        return;
    }
    if (!announced.has(id)) {
        await new Promise<void>((resolve) => {
            awaiting.set(id, resolve);
            setTimeout(resolve, ASSET_WAIT);
        });
        awaiting.delete(id);
    }
    await announced.get(id);
    announced.delete(id);
};

// this page's service worker control, taken once
let sw: Promise<string | undefined> | null = null;

/**
 * Settles once the local service worker controls this page. Native `/api/` loads (thumbnails,
 * avatars, module imports) only reach the backend through it, so nothing that can start one is
 * answered before; on a first visit they would otherwise reach the server and 404.
 *
 * @returns The registration error, if the page can't have a service worker.
 */
export const controlled = () => {
    sw ??= registerSW(SW_URL, BASE_HREF)
        .then(async ({ error, swc, worker }) => {
            if (error) {
                return error;
            }
            if (!swc.controller) {
                const claimed = new Promise<void>((resolve) =>
                    swc.addEventListener('controllerchange', () => resolve(), { once: true })
                );

                // a hard reload leaves the page uncontrolled, and only `activate` claims on its own
                worker.postMessage({ message: 'importmap:claim' });
                await claimed;
            }
        })
        .catch((err: unknown) => String(err));
    return sw;
};

/**
 * A `WebSocket`-compatible socket over a MessagePort to the local backend's SharedWorker. The wire
 * protocol is the realtime server's, so the existing clients run unchanged. Each socket owns its
 * port, so every realtime client keeps an independent ShareDB agent. `on*` are backed by real
 * listeners, because editor-api uses `addEventListener` while the sharedb client and the launch
 * page assign `onmessage`, and both must see every event.
 */
class LocalSocket extends EventTarget {
    static readonly CONNECTING = 0;

    static readonly OPEN = 1;

    static readonly CLOSING = 2;

    static readonly CLOSED = 3;

    readonly url: string;

    readyState = LocalSocket.CONNECTING;

    #port = connect();

    #on: Record<string, Handler> = {};

    #leave = () => this.close();

    /**
     * @param url - The url the caller asked for, which picks the protocol the worker speaks.
     */
    constructor(url: string) {
        super();

        this.url = url;

        const messenger = url === MESSENGER_URL;
        if (messenger) {
            messengers++;
            this.#port.postMessage(MESSENGER_TAG);
        }
        window.addEventListener('pagehide', this.#leave);

        this.#port.onmessage = (e: MessageEvent<string>) => {
            const dispatch = () => this.dispatchEvent(new MessageEvent('message', { data: e.data }));
            if (messenger) {
                announce(e.data, dispatch);
                return;
            }
            dispatch();
            track(e.data, false);
        };

        // presence and chat load avatars through native img requests, so only the relay needs one
        const ready = controlled().then((error) => {
            if (error && url === RELAY_URL) {
                throw new Error(error);
            }
        });

        // open asynchronously so the caller's listeners are attached first
        ready
            .then(() => {
                if (this.readyState !== LocalSocket.CONNECTING) {
                    return;
                }
                if (url === RELAY_URL) {
                    this.#port.postMessage({ type: 'relay' });
                }
                this.readyState = LocalSocket.OPEN;
                this.dispatchEvent(new Event('open'));
            })
            .catch((error: unknown) => {
                this.dispatchEvent(new ErrorEvent('error', { error }));
                this.close(1006, 'error');
            });
    }

    #set(name: string, fn: Handler) {
        const prev = this.#on[name];
        if (prev) {
            this.removeEventListener(name, prev);
        }
        this.#on[name] = fn;
        if (fn) {
            this.addEventListener(name, fn);
        }
    }

    get onopen() {
        return this.#on.open;
    }

    set onopen(fn: Handler) {
        this.#set('open', fn);
    }

    get onmessage() {
        return this.#on.message;
    }

    set onmessage(fn: Handler) {
        this.#set('message', fn);
    }

    get onclose() {
        return this.#on.close;
    }

    set onclose(fn: Handler) {
        this.#set('close', fn);
    }

    get onerror() {
        return this.#on.error;
    }

    set onerror(fn: Handler) {
        this.#set('error', fn);
    }

    /**
     * @param data - The message to send.
     */
    send(data: string) {
        if (this.readyState === LocalSocket.OPEN) {
            if (this.url === REALTIME_URL) {
                track(data, true);
            }
            this.#port.postMessage(data);
        }
    }

    /**
     * @param code - The close code.
     * @param reason - The close reason.
     */
    close(code = 1000, reason = 'closed') {
        if (this.readyState === LocalSocket.CLOSED) {
            return;
        }
        this.readyState = LocalSocket.CLOSED;
        if (this.url === MESSENGER_URL) {
            messengers--;
        }
        window.removeEventListener('pagehide', this.#leave);
        this.#port.postMessage(CLOSE_TAG);
        this.#port.close();
        this.dispatchEvent(new CloseEvent('close', { code, reason }));
    }
}

/**
 * Answers the page's sockets like its fetch and XMLHttpRequest: `new WebSocket()` opens a
 * LocalSocket for the local service urls, and a real socket for anything else, such as the MCP
 * bridge. A service worker cannot intercept sockets, so the page constructor is replaced. The
 * native statics (`WebSocket.OPEN`, ...) stay, since the clients compare `readyState` with them.
 */
export const installSocketShim = () => {
    globalThis.WebSocket = new Proxy(WebSocket, {
        construct: (native, [url, protocols]: [string | URL, (string | string[])?]) => {
            const target = String(url);
            return target === REALTIME_URL || target === MESSENGER_URL || target === RELAY_URL
                ? new LocalSocket(target)
                : new native(url, protocols);
        }
    });
};
