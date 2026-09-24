import { readFileSync } from 'fs';

import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';

import { online } from '../../src/backend/online';
import type { BackendAdapter, BackendClients, BackendServices } from '../../src/common/backend';
import { backend, initBackend, resetBackend, selectBackend } from '../../src/common/backend';
import { RelayServer } from '../../src/editor/relay/relay-server';
import { Ajax } from '../../src/editor-api/ajax';
import { globals } from '../../src/editor-api/globals';
import { Rest } from '../../src/editor-api/rest';
import type { Transport } from '../../src/editor-api/transport';
import { nativeTransport } from '../../src/editor-api/transport';

// every optional service the online adapter supplies; `tips` is the local adapter's alone
const ONLINE_SERVICES: (keyof BackendServices)[] = [
    'sceneManagement',
    'assetReimport',
    'assetDuplication',
    'assetPaste',
    'projectList',
    'projectManagement',
    'projectTransfer',
    'teamList',
    'teamManagement',
    'accountManagement',
    'projectExport',
    'projectImport',
    'jobs',
    'builds',
    'publishing',
    'downloads',
    'storeCatalog',
    'storeImport',
    'storePublishing',
    'userAssets',
    'branchList',
    'branches',
    'checkpointHistory',
    'checkpoints',
    'diffs',
    'merges',
    'onboarding',
    'pages'
];

class FakeSocket extends EventTarget {
    readyState = 0;

    sent: string[] = [];

    closed = false;

    onopen: (() => void) | null = null;

    onmessage: ((e: { data: string }) => void) | null = null;

    onerror: (() => void) | null = null;

    onclose: (() => void) | null = null;

    url: string;

    constructor(url: string) {
        super();
        this.url = url;
    }

    send(data: string) {
        this.sent.push(data);
    }

    close() {
        this.closed = true;
        this.onclose?.();
    }

    open() {
        this.readyState = 1;
        this.onopen?.();
    }

    receive(data: string) {
        this.onmessage?.({ data });
    }
}

// records what a client asked the transport for
const recorder = () => {
    const sockets: FakeSocket[] = [];
    const requests: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
    const transport: Transport = {
        fetch: () => Promise.reject(new Error('unused')),
        socket: (url) => {
            const socket = new FakeSocket(String(url));
            sockets.push(socket);
            return socket as unknown as WebSocket;
        },
        xhr: () => {
            const listeners: Record<string, (() => void)[]> = {};
            const req = { method: '', url: '', headers: {} as Record<string, string>, body: undefined as unknown };
            const xhr = {
                status: 0,
                responseText: '',
                withCredentials: false,
                upload: { addEventListener: () => undefined },
                addEventListener: (name: string, fn: () => void) => (listeners[name] ??= []).push(fn),
                open: (method: string, url: string) => Object.assign(req, { method, url }),
                setRequestHeader: (name: string, value: string) => {
                    req.headers[name] = value;
                },
                send: (body: unknown) => {
                    req.body = body;
                    requests.push(req);
                },
                reply: (status: number, body: unknown) => {
                    xhr.status = status;
                    xhr.responseText = JSON.stringify(body);
                    listeners.load?.forEach((fn) => fn());
                }
            };
            xhrs.push(xhr);
            return xhr as unknown as XMLHttpRequest;
        }
    };
    const xhrs: { reply: (status: number, body: unknown) => void }[] = [];
    return { transport, sockets, requests, xhrs };
};

const clients = (): BackendClients & { made: string[] } => {
    const made: string[] = [];
    return {
        made,
        realtime: () => {
            made.push('realtime');
            return {} as never;
        },
        // any socket client stands in, since this checks lifecycle and transport, not protocol
        messenger: (transport) => {
            made.push('messenger');
            return new RelayServer(transport) as never;
        },
        relay: (transport) => {
            made.push('relay');
            return new RelayServer(transport);
        }
    };
};

const adapter = (transport: Transport, services = {}): BackendAdapter => ({
    name: 'local',
    transport,
    services: () => services
});

describe('backend selection', () => {
    beforeEach(() => {
        (globalThis as { window?: unknown }).window = { addEventListener: () => undefined };
    });

    afterEach(() => {
        resetBackend();
        delete (globalThis as { window?: unknown }).window;
    });

    it('routes editor-api through the selected transport, and native without one', () => {
        expect(globals.transport).to.equal(nativeTransport);
        const { transport } = recorder();
        selectBackend(adapter(transport));
        expect(globals.transport).to.equal(transport);
    });

    it('never falls back: using the backend before selecting or initializing one fails', () => {
        expect(() => initBackend(new Rest(), clients())).to.throw(/no backend selected/);
        selectBackend(online);
        expect(() => backend()).to.throw(/before Editor._registerApi/);
        expect(() => selectBackend(online)).to.throw(/already selected: online/);
    });

    it('creates each core client once, on first use, on the adapter transport', () => {
        const { transport, sockets } = recorder();
        selectBackend(adapter(transport));
        const made = clients();
        initBackend(new Rest(), made);
        expect(made.made).to.deep.equal([]);
        expect(() => initBackend(new Rest(), made)).to.throw(/already initialized/);

        const b = backend();
        expect(b.relay).to.equal(b.relay);
        expect(b.messenger).to.equal(b.messenger);
        expect(made.made).to.deep.equal(['relay', 'messenger']);

        b.messenger.connect('local:messenger');
        b.relay.connect('local:relay');
        expect(sockets.map((s) => s.url)).to.deep.equal(['local:messenger', 'local:relay']);
    });

    it('treats an absent service as unsupported', () => {
        const { transport } = recorder();
        selectBackend(adapter(transport));
        initBackend(new Rest(), clients());
        expect(backend().publishing).to.equal(undefined);
        expect(backend().sceneManagement).to.equal(undefined);
    });
});

describe('online adapter', () => {
    afterEach(() => resetBackend());

    it('uses the native transport and nothing from the local backend', () => {
        expect(online.name).to.equal('online');
        expect(online.transport).to.equal(nativeTransport);
        for (const file of ['src/backend/online.ts', 'src/backend/use-online.ts']) {
            expect(readFileSync(file, 'utf8')).to.not.match(/[@.]\/local\/|backend\/local/);
        }
    });

    it('supplies every existing feature as the REST client operations themselves', () => {
        const rest = new Rest();
        const { pages, ...services } = online.services(rest);
        expect([...Object.keys(services), 'pages'].sort()).to.deep.equal([...ONLINE_SERVICES].sort());
        expect(pages.project(5)).to.equal('/project/5');
        expect(pages.user('ada')).to.equal('/user/ada');

        const ops = new Map<unknown, string>();
        for (const group of Object.keys(rest) as (keyof Rest)[]) {
            for (const [name, fn] of Object.entries(rest[group])) {
                ops.set(fn, `${group}.${name}`);
            }
        }
        for (const [service, value] of Object.entries(services)) {
            for (const [name, fn] of Object.entries(value)) {
                expect(ops.get(fn), `${service}.${name}`).to.match(new RegExp(`\\.${name}$`));
            }
        }
    });
});

describe('transport routing', () => {
    afterEach(() => resetBackend());

    it('sends Ajax through the transport with the same arguments, and surfaces denials as errors', async () => {
        const { transport, requests, xhrs } = recorder();
        selectBackend(adapter(transport));
        globals.accessToken = 'token';

        const denied = Ajax.post<unknown>({ url: '/api/scenes', data: { name: 'a' }, auth: true }).promisify();
        expect(requests[0].method).to.equal('POST');
        expect(requests[0].url).to.equal('/api/scenes');
        expect(requests[0].headers).to.deep.equal({
            'Content-Type': 'application/json',
            Authorization: 'Bearer token'
        });
        expect(requests[0].body).to.equal('{"name":"a"}');

        xhrs[0].reply(403, { error: 'Forbidden' });
        const err = await denied.catch((e: unknown) => e);
        expect(err).to.equal('Forbidden');
        globals.accessToken = undefined;
    });

    it('keeps relay reconnects and cleanup on the injected transport', () => {
        (globalThis as { window?: unknown }).window = { addEventListener: () => undefined };
        const timers: (() => void)[] = [];
        const setTimeout = globalThis.setTimeout;
        globalThis.setTimeout = ((fn: () => void) => timers.push(fn)) as unknown as typeof globalThis.setTimeout;

        const { transport, sockets } = recorder();
        const relay = new RelayServer(transport);
        const events: string[] = [];
        relay.on('connect', () => events.push('connect'));
        relay.on('disconnect', () => events.push('disconnect'));
        relay.on('room:leave', (msg: { userId: number }) => events.push(`leave ${msg.userId}`));

        relay.connect('wss://relay');
        sockets[0].open();
        sockets[0].receive(JSON.stringify({ t: 'welcome', userId: 1 }));
        sockets[0].receive(JSON.stringify({ t: 'room:join', name: 'project-1', users: [1, 2] }));
        sockets[0].close();

        // the reconnect waits for its delay, then opens a new socket on the same transport
        timers.splice(0).forEach((fn) => fn());
        globalThis.setTimeout = setTimeout;
        delete (globalThis as { window?: unknown }).window;

        expect(events).to.deep.equal(['connect', 'leave 1', 'leave 2', 'disconnect']);
        expect(sockets.map((s) => s.url)).to.deep.equal(['wss://relay', 'wss://relay']);
        expect(relay.isConnected).to.equal(false);
    });
});
