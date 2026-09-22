import { MESSENGER_URL, REALTIME_URL } from './config-base';
import { connect } from './worker-client';

// tells the worker this port speaks the messenger protocol rather than the realtime one
const MESSENGER_TAG = { type: 'messenger' };

type Handler = ((e: any) => void) | null;

/**
 * A `WebSocket`-compatible socket over a MessagePort to the demo backend's SharedWorker. The wire
 * protocol is the realtime server's, so page code runs unchanged. `on*` are backed by real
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

    /**
     * @param url - The url the caller asked for, which picks the protocol the worker speaks.
     */
    constructor(url: string) {
        super();

        this.url = url;

        if (url === MESSENGER_URL) {
            this.#port.postMessage(MESSENGER_TAG);
        }

        this.#port.onmessage = (e: MessageEvent<string>) => {
            this.dispatchEvent(new MessageEvent('message', { data: e.data }));
        };

        // open on a microtask so the caller's listeners are attached first
        Promise.resolve().then(() => {
            if (this.readyState !== LocalSocket.CONNECTING) {
                return;
            }
            this.readyState = LocalSocket.OPEN;
            this.dispatchEvent(new Event('open'));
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
        this.#port.close();
        this.dispatchEvent(new CloseEvent('close', { code, reason }));
    }
}

/**
 * Makes `new WebSocket()` return a LocalSocket for the realtime and messenger urls. Every other url
 * still builds a real socket, and the statics (`WebSocket.OPEN`, ...) stay those of the native class.
 */
export const installLocalSocket = () => {
    globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
        construct: (Native, args) => {
            const url = String(args[0]);
            return url === REALTIME_URL || url === MESSENGER_URL ? new LocalSocket(url) : new Native(args[0], args[1]);
        }
    });
};
