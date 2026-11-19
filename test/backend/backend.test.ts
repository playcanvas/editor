import { readFileSync } from 'fs';
import { deflateRawSync } from 'zlib';

import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import ShareDB from 'sharedb';

import {
    animationMeta,
    gsplatMeta,
    isNormalMap,
    modelMeta,
    pngInfo,
    textureMetaOps
} from '../../src/backend/asset-meta';
import type { BackendClients, BackendServices } from '../../src/common/backend';
import { backend, initBackend, resetBackend, services } from '../../src/common/backend';
import { RelayServer } from '../../src/editor/relay/relay-server';
import { Ajax } from '../../src/editor-api/ajax';
import { globals } from '../../src/editor-api/globals';
import { Rest } from '../../src/editor-api/rest';
import type { Transport } from '../../src/editor-api/transport';
import { nativeTransport } from '../../src/editor-api/transport';

// every optional service
const SERVICES: (keyof BackendServices)[] = [
    'sceneManagement',
    'assetReimport',
    'assetDuplication',
    'assetPaste',
    'projectList',
    'projectCreation',
    'multipleProjects',
    'projectManagement',
    'projectUnlock',
    'projectFollowing',
    'projectTransfer',
    'teamList',
    'teamManagement',
    'accountManagement',
    'devLog',
    'projectExport',
    'projectImport',
    'jobs',
    'entityJobs',
    'builds',
    'publishing',
    'downloads',
    'staticDownloads',
    'buildDeletion',
    'storeCatalog',
    'sketchfabCatalog',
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
    'maintenanceNotices',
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

describe('backend', () => {
    beforeEach(() => {
        (globalThis as { window?: unknown }).window = { addEventListener: () => undefined };
    });

    afterEach(() => {
        resetBackend();
        delete (globalThis as { window?: unknown }).window;
    });

    it('routes editor-api through the native transport', () => {
        expect(globals.transport).to.equal(nativeTransport);
    });

    it('fails when used before it is initialized', () => {
        expect(() => backend()).to.throw(/before Editor._registerApi/);
    });

    it('creates each core client once, on first use, on the editor-api transport', () => {
        const { transport, sockets } = recorder();
        globals.transport = transport;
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

    it('leaves out the services the config lists as unsupported', () => {
        initBackend(new Rest(), clients(), ['publishing', 'sceneManagement']);
        expect(backend().publishing).to.equal(undefined);
        expect(backend().sceneManagement).to.equal(undefined);
        expect(backend().builds).to.not.equal(undefined);
    });

    it('supplies every service when the config lists none', () => {
        initBackend(new Rest(), clients());
        expect(SERVICES.filter((name) => !backend()[name])).to.deep.equal([]);
    });
});

describe('local pages', () => {
    // a renamed bundle otherwise leaves the projects page blank, as only a browser shows
    it('load the projects page from the bundle vite builds for it', () => {
        const outfile = readFileSync('vite.config.mjs', 'utf8').match(
            /entryPoints: \['src\/projects\/index\.ts'\],\s*outfile: '([^']+)'/
        )?.[1];

        expect(outfile).to.be.a('string');
        expect(readFileSync('static/editor-blank.html', 'utf8')).to.include(`__BASE_HREF__${outfile}`);
    });
});

describe('services', () => {
    it('never reach the local backend: the page entries and the contract import nothing from it', () => {
        for (const file of [
            'src/common/backend.ts',
            'src/editor/index.ts',
            'src/projects/index.ts',
            'src/launch/index.ts',
            'src/code-editor/index.ts'
        ]) {
            expect(readFileSync(file, 'utf8')).to.not.match(/@\/backend\/|\.\/backend\//);
        }
    });

    it('supply every existing feature as the REST client operations themselves', () => {
        const rest = new Rest();
        const { pages, entityJobs, maintenanceNotices, sketchfabCatalog, ...rests } = services(rest);
        expect(
            [...Object.keys(rests), 'pages', 'entityJobs', 'maintenanceNotices', 'sketchfabCatalog'].sort()
        ).to.deep.equal([...SERVICES].sort());
        expect(entityJobs).to.equal(true);
        expect(maintenanceNotices).to.equal(true);
        expect(sketchfabCatalog).to.equal(true);
        expect(pages.project(5)).to.equal('/project/5');
        expect(pages.user('ada')).to.equal('/user/ada');
        expect(pages.account()).to.equal('/account');
        expect(pages.explore()).to.equal('/explore/featured');

        const ops = new Map<unknown, string>();
        for (const group of Object.keys(rest) as (keyof Rest)[]) {
            for (const [name, fn] of Object.entries(rest[group])) {
                ops.set(fn, `${group}.${name}`);
            }
        }
        for (const [service, value] of Object.entries(rests)) {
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
        globals.transport = transport;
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

// a glb holding just a json chunk
const glb = (json: object) => {
    const text = JSON.stringify(json);
    const chunk = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4, ' '));
    const out = new Uint8Array(20 + chunk.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, out.length, true);
    view.setUint32(12, chunk.length, true);
    view.setUint32(16, 0x4e4f534a, true);
    out.set(chunk, 20);
    return out;
};

// a zip of one deflated file
const zip = (name: string, text: string) => {
    const path = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(text.length, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(text.length, 24);
    central.writeUInt16LE(path.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + path.length, 12);
    eocd.writeUInt32LE(30 + path.length + data.length, 16);
    return new Uint8Array(Buffer.concat([local, path, data, central, path, eocd]));
};

const ply = (header: string[]) =>
    new Uint8Array(Buffer.concat([Buffer.from(['ply', ...header, 'end_header', ''].join('\n')), Buffer.alloc(64)]));

const png = (depth: number, color: number, chunks: string[] = []) => {
    const out = Buffer.alloc(33 + chunks.length * 12);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out);
    out.writeUInt32BE(13, 8);
    out.write('IHDR', 12);
    out[24] = depth;
    out[25] = color;
    chunks.forEach((type, i) => out.write(type, 37 + i * 12));
    return new Uint8Array(out);
};

const TEX_META = {
    format: 'png',
    type: 'TrueColor',
    width: 4,
    height: 4,
    alpha: false,
    depth: 8,
    srgb: true,
    interlaced: false
};

describe('local asset meta', () => {
    // a texture doc after the ops `texture-meta` writes
    const applied = async (data: Record<string, unknown>, normals: boolean) => {
        const doc = new ShareDB({ db: new ShareDB.MemoryDB() }).connect().get('assets', '1');
        await new Promise((resolve) => {
            doc.create(data, resolve);
        });
        await new Promise((resolve) => {
            doc.submitOp(textureMetaOps(doc.data, TEX_META, normals), {}, resolve);
        });
        return doc.data;
    };

    it('writes texture meta under an existing compress, with the normal map flag', async () => {
        const data = await applied(
            { task: 'running', meta: { compress: { alpha: false, normals: false, basis: true } } },
            true
        );
        expect(data).to.deep.equal({
            task: null,
            meta: { ...TEX_META, compress: { alpha: false, normals: true, basis: true } }
        });
    });

    it('replaces texture meta that has no compress', async () => {
        const data = await applied({ task: null, meta: { stale: 1 } }, true);
        expect(data).to.deep.equal({ task: null, meta: TEX_META });
    });

    it('reads png depth, grayscale and alpha from its header and tRNS chunk', () => {
        expect(pngInfo(png(8, 6))).to.deep.equal({ depth: 8, grey: false, alpha: true });
        expect(pngInfo(png(16, 0))).to.deep.equal({ depth: 16, grey: true, alpha: false });
        expect(pngInfo(png(8, 3, ['PLTE', 'tRNS', 'IDAT']))).to.deep.equal({ depth: 8, grey: false, alpha: true });
        expect(pngInfo(png(8, 2, ['IDAT', 'tRNS']))).to.deep.equal({ depth: 8, grey: false, alpha: false });
    });

    it('detects normal maps as the hosted fuzzy test does', () => {
        expect(isNormalMap([128, 128, 255, 255, 128, 128, 255, 255])).to.equal(true);
        expect(isNormalMap([255, 255, 255, 255, 0, 0, 0, 255])).to.equal(false);
        expect(isNormalMap([0, 0, 0, 0])).to.equal(false);
    });

    it('counts a glb model as model-meta does', () => {
        const meta = modelMeta(
            'box.glb',
            glb({
                accessors: [{ count: 24 }, { count: 36 }, { count: 24 }],
                meshes: [
                    {
                        primitives: [
                            { attributes: { POSITION: 0, NORMAL: 2 }, indices: 1, mode: 4 },
                            { attributes: { POSITION: 0 }, mode: 4, extensions: { KHR_draco_mesh_compression: {} } }
                        ]
                    }
                ],
                nodes: [{ name: 'root' }, { name: 'box', mesh: 0 }, { name: 'skinned', mesh: 0, skin: 0 }]
            })
        );
        expect(meta).to.deep.equal({
            meshes: 2,
            meshInstances: 4,
            meshInstancesNames: ['box', 'box', 'skinned', 'skinned'],
            nodes: 3,
            skins: 1,
            vertices: 24,
            triangles: 20,
            attributes: { POSITION: 2, NORMAL: 1 },
            meshCompression: 'draco'
        });
    });

    it('reads an animation glb as animation-meta does', () => {
        const json = {
            accessors: [
                { count: 2, type: 'SCALAR', min: [0.5], max: [2] },
                { count: 2, type: 'SCALAR', min: [0], max: [1.5] },
                { count: 2, type: 'VEC3' }
            ],
            animations: [{ name: 'walk', samplers: [{ input: 0 }, { input: 1 }, { input: 2 }] }]
        };
        expect(animationMeta(json)).to.deep.equal({ name: 'walk', duration: 2 });
        expect(() => animationMeta({})).to.throw('no animations found');
    });

    it('reads a ply header as gsplat-meta does, with the schema defaults', async () => {
        const rest = Array.from({ length: 45 }, (_, i) => `property float f_rest_${i}`);
        const meta = await gsplatMeta(
            'splat.ply',
            ply(['format binary_little_endian 1.0', 'comment made', 'element vertex 3', 'property float x', ...rest])
        );
        expect(meta).to.deep.equal({
            format: 'PLY',
            count: 3,
            bands: 3,
            bounds: { min: [0, 0, 0], max: [0, 0, 0] },
            comments: [],
            elements: {}
        });

        const compressed = await gsplatMeta(
            'splat.compressed.ply',
            ply([
                'element chunk 1',
                'property float min_x',
                'element vertex 256',
                'property uint packed_position',
                'element sh 256',
                ...rest.slice(0, 9)
            ])
        );
        expect(compressed).to.include({ format: 'COMPRESSED.PLY', count: 256, bands: 1 });

        const err = await gsplatMeta('bad.ply', new Uint8Array(Buffer.from('nope'))).catch((e: Error) => e.message);
        expect(err).to.equal('Invalid ply header');
    });

    it('reads a sog meta.json from its zip', async () => {
        const json = { count: 10, shN: { bands: 2 }, means: { mins: [-1, -2, -3], maxs: [1, 2, 3] } };
        expect(await gsplatMeta('scene.sog', zip('meta.json', JSON.stringify(json)))).to.deep.equal({
            format: 'SOG',
            count: 10,
            bands: 2,
            bounds: { min: [-1, -2, -3], max: [1, 2, 3] },
            comments: [],
            elements: {}
        });
        expect(await gsplatMeta('scene.sog', zip('meta.json', '{'))).to.include({ format: '?', count: -1 });
    });
});
