import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { register, registerHooks } from 'module';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

import { expect } from 'chai';
import { after, before, describe, it } from 'mocha';
import ShareDB from 'sharedb';

import type * as AssetsModule from '../../../src/backend/assets';
import type * as BasisuModule from '../../../src/backend/basisu';

const SRC = pathToFileURL(join(process.cwd(), 'src')).href;

// loads the json imports, named ones too, the bundler resolves, so the worker's modules load in node
const HOOKS = `
import { readFileSync } from 'node:fs';
export const load = (url, ctx, next) => {
    if (!url.endsWith('.json')) {
        return next(url, ctx);
    }
    const json = JSON.parse(readFileSync(new URL(url), 'utf8'));
    const keys = Array.isArray(json) ? [] : Object.keys(json);
    const source = 'const json = ' + JSON.stringify(json) + '; export default json;' +
        keys.map((k, i) => 'const k' + i + ' = json[' + JSON.stringify(k) + ']; export { k' + i + ' as ' + JSON.stringify(k) + ' };').join('');
    return { format: 'module', source, shortCircuit: true };
};
`;

// a basisu that writes the 's', 'B' magic then the input's first bytes, records its arguments and
// calls the test's hook mid-run
const FAKE_BASISU = `
export default async () => {
    const files = {};
    return {
        FS: {
            mkdir() {},
            chdir() {},
            writeFile: (p, d) => { files[p] = d; },
            readFile: (p) => files[p],
            readdir: () => Object.keys(files)
        },
        callMain: (args) => {
            globalThis.basisuArgs = args;
            globalThis.basisuHook?.();
            files[args[3]] = new Uint8Array([0x73, 0x42, ...files[args[1]].slice(0, 4)]);
            return 0;
        }
    };
};
`;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

const ID = 200;

const OPTIONS = { alpha: false, mipmaps: true, normals: false, noFlip: true, compressionMode: 'etc', quality: 128 };

const wait = (fn: (cb: (err?: unknown) => void) => void) =>
    new Promise<void>((resolve, reject) => {
        fn((err) => (err ? reject(err) : resolve()));
    });

describe('basisu', () => {
    let b: typeof BasisuModule;
    const g = globalThis as Record<string, unknown>;
    const dir = mkdtempSync(join(tmpdir(), 'basisu-'));
    const saved = { fetch: g.fetch, location: g.location, createImageBitmap: g.createImageBitmap };

    before(async () => {
        // maps the `@/` alias in a sync hook, which runs ahead of other tests' sync hooks that add `.ts`
        registerHooks({ resolve: (spec, ctx, next) => next(spec.startsWith('@/') ? SRC + spec.slice(1) : spec, ctx) });
        register(`data:text/javascript,${encodeURIComponent(HOOKS)}`);
        mkdirSync(join(dir, 'module'));
        writeFileSync(join(dir, 'module', 'basisu.mjs'), FAKE_BASISU);
        writeFileSync(join(dir, 'module', 'basisu.wasm'), '');
        g.location = { origin: pathToFileURL(dir).href };
        g.fetch = (url: string) => Promise.resolve({ arrayBuffer: () => readFileSync(new URL(url)).buffer });
        g.createImageBitmap = () => Promise.reject(new Error('no decoder'));
        b = await import('../../../src/backend/basisu');
    });

    after(() => {
        Object.assign(g, saved);
        rmSync(dir, { recursive: true });
    });

    it('maps the compress options to the hosted basisu arguments', () => {
        expect(b.basisArgs({ ...OPTIONS })).to.deep.equal(['-q', '128', '-mipmap']);
        expect(b.basisArgs({ quality: 300 })).to.deep.equal(['-q', '255']);
        expect(b.basisArgs({ quality: -4.5 })).to.deep.equal(['-q', '0']);
        expect(b.basisArgs({ compressionMode: 'astc', quality: 100, normals: true })).to.deep.equal([
            '-uastc',
            '-uastc_level',
            '1',
            '-normal_map',
            '-swizzle',
            'gggr',
            '-renorm'
        ]);
        expect(b.basisArgs({ compressionMode: 'astc', quality: 255 }).slice(0, 3)).to.deep.equal([
            '-uastc',
            '-uastc_level',
            '3'
        ]);
    });

    it('sets the hosted opt bits: 1 alpha, 4 no mipmaps, 8 normals', () => {
        expect(b.variantOpt({ mipmaps: true })).to.equal(0);
        expect(b.variantOpt({ alpha: true, mipmaps: false, normals: true })).to.equal(13);
        expect(b.variantOpt({ alpha: true, mipmaps: true })).to.equal(1);
    });

    describe('variants', () => {
        let a: typeof AssetsModule;
        let doc: ShareDB.Doc;
        const ops: { p: unknown[]; oi?: unknown; od?: unknown }[] = [];
        const data = () =>
            doc.data as {
                task: unknown;
                file: { filename: string; variants: Record<string, Record<string, unknown>> };
            };

        before(async () => {
            a = await import('../../../src/backend/assets');
            const conn = new ShareDB({ db: new ShareDB.MemoryDB() }).connect();
            a.initAssets(conn, () => undefined);
            await a.assetImport(
                ID,
                {
                    name: 'tex.png',
                    type: 'texture',
                    path: [],
                    source: false,
                    source_asset_id: null,
                    task: null,
                    revision: 1,
                    data: { mipmaps: true },
                    meta: { width: 2, height: 2, format: 'png' },
                    file: { filename: 'tex.png', size: PNG.length, hash: 'h' }
                },
                { filename: 'tex.png', type: 'image/png', bytes: PNG.slice().buffer }
            );
            doc = conn.get('assets', `${ID}`);
            doc.on('op', (op: typeof ops) => ops.push(...op));
        });

        const compress = async () => {
            ops.length = 0;
            await a.textureCompress({ asset: ID, options: { formats: ['basis'], ...OPTIONS } });
        };

        it('compresses to a basis variant with the hosted fields, the task running meanwhile', async () => {
            await compress();
            const args = g.basisuArgs as string[];
            expect(args.slice(0, 4)).to.deep.equal(['-file', 'in.png', '-output_file', 'out.basis']);
            expect(args.slice(4)).to.deep.equal(['-q', '128', '-mipmap', '-no_multithreading']);

            const v = data().file.variants.basis;
            expect(v).to.include({
                filename: 'tex.basis',
                size: 6,
                opt: 0,
                quality: 128,
                compressionMode: 'etc',
                noFlip: true
            });
            expect(v.sizeGzip).to.be.greaterThan(0);
            expect(v.hash).to.be.a('string');
            expect(ops.filter((o) => o.p[0] === 'task').map((o) => o.oi)).to.deep.equal(['running', null]);
        });

        it('serves the variant by its filename, and the file for any other', () => {
            const bytes = (r: { body: unknown }) => [...new Uint8Array(r.body as ArrayBuffer)];
            expect(bytes(a.assetFile(ID, 'tex.basis')).slice(0, 2)).to.deep.equal([0x73, 0x42]);
            expect(a.assetFile(ID, 'tex.basis').type).to.equal('image/basis');
            expect(bytes(a.assetFile(ID, 'tex.png'))).to.deep.equal([...PNG]);
            expect(bytes(a.assetFile(ID))).to.deep.equal([...PNG]);
            expect(bytes(a.assetFileByPath('tex.basis')).slice(0, 2)).to.deep.equal([0x73, 0x42]);
        });

        it('lists each asset with its name, which the launch page builds folder paths from', () => {
            const list = a.assetList().body as { id: number; name: string }[];
            expect(list.find((e) => e.id === ID)?.name).to.equal('tex.png');
        });

        it('renames the variant with its asset', async () => {
            ops.length = 0;
            await a.assetUpdate(ID, { name: 'wall.png' });
            expect(data().file.filename).to.equal('wall.png');
            expect(data().file.variants.basis.filename).to.equal('wall.basis');
            expect(a.assetFileByPath('wall.basis').status).to.equal(200);

            // hosted replaces the whole file, then the name, so observers see `file:set`
            expect(ops.map((op) => op.p)).to.deep.equal([['file'], ['name']]);
        });

        it('deletes variants without touching the task', async () => {
            ops.length = 0;
            await a.deleteVariant({ asset: ID, options: { formats: ['basis', 'dxt'] } });
            expect(data().file.variants).to.deep.equal({});
            expect(ops).to.deep.equal([{ p: ['file', 'variants', 'basis'], od: ops[0].od }]);
            expect(a.assetFile(ID, 'wall.basis').type).to.equal('image/png');
        });

        it('starts the variants over when the file is replaced', async () => {
            await compress();
            expect(data().file.variants.basis).to.not.equal(undefined);

            const bytes = new Uint8Array([9, 9]).buffer;
            await a.assetUpdate(ID, { file: { filename: 'x.png', type: 'image/png', bytes }, noConvert: 'true' });
            expect(data().file.variants).to.deep.equal({});
            expect(a.assetFile(ID, 'wall.basis').body).to.equal(bytes);
        });

        it('drops a variant of the file replaced while it compressed', async () => {
            const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 7, 7, 7]).buffer;
            let replaced: Promise<unknown>;
            g.basisuHook = () => {
                replaced = a.assetUpdate(ID, {
                    file: { filename: 'x.png', type: 'image/png', bytes },
                    noConvert: 'true'
                });
            };
            await compress();
            await replaced;
            delete g.basisuHook;
            expect(data().file.variants).to.deep.equal({});
        });

        it('ends a legacy format like a failed hosted job: task cleared, no variant', async () => {
            ops.length = 0;
            await a.textureCompress({ asset: ID, options: { formats: ['dxt', 'etc2'], ...OPTIONS } });
            expect(ops.map((o) => [o.p.join('.'), o.oi])).to.deep.equal([
                ['task', 'running'],
                ['task', null]
            ]);
            expect(data().task).to.equal(null);
            expect(data().file.variants).to.deep.equal({});
        });

        it('leaves a texture over 4096 or an unknown format alone, as hosted rejects them', async () => {
            ops.length = 0;
            await a.textureCompress({ asset: ID, options: { formats: ['astc'], ...OPTIONS } });
            await wait((cb) => doc.submitOp([{ p: ['meta', 'width'], oi: 8192, od: 2 }], {}, cb));
            ops.length = 0;
            await a.textureCompress({ asset: ID, options: { formats: ['basis'], ...OPTIONS } });
            expect(ops).to.deep.equal([]);
        });
    });
});
