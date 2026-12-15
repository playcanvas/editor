import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { expect } from 'chai';
import { unzipSync } from 'fflate';
import { describe, it } from 'mocha';

import { exportProject } from '../../../../src/backend/download/export-project';
import { downloadZip, prepareNpmProject } from '../../../../src/backend/download/npm-project';
import { ExportError } from '../../../../src/backend/download/types';
import type { AssetDoc, ExportInput, Files } from '../../../../src/backend/download/types';

import { FIXTURES, loadFixture, members, readTree } from './load-fixture';

const PASSING = [
    'classic-basic',
    'classic-optimized',
    'classic-optimized-multi',
    'classic-features',
    'collision',
    'unicode-name',
    'esm-basic'
];
const FAILING = ['esm-parse-error', 'esm-missing-import'];
const SIDECAR = '.sha256';

// hosted's `COMPRESSED_EXTENSIONS`, which the zip stores
const STORED = /\.(m4a|mp3|mp4|ogg|opus|webm|jpg|jpeg|png|tif|tga|gif|tar)$/;

// specifiers the raw bootstrap differs in: rollup's `inject` adds `playcanvas` for the `pc` global, and
// rewriteEsmSettings only matches the raw template, which then imports `../main.mjs`
const BOOTSTRAP_EXTRA = new Set(['playcanvas', '../main.mjs']);

// esm-basic's import map as vite aliases, which hosted's vite.config.js leaves out
const ESM_BASIC_VITE = `import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    publicDir: 'public',
    resolve: {
        alias: {
            "helpers": fileURLToPath(new URL("./src/scripts/scripts/util/helpers.mjs", import.meta.url)),
            "lib": fileURLToPath(new URL("./src/scripts/scripts/lib", import.meta.url))
        }
    }
});
`;

const HEAD = "import { Script } from 'playcanvas';\n";
const TAIL = "\nexport class Broken extends Script {\n    static scriptName = 'broken';\n}\n";

const enc = new TextEncoder();
const dec = new TextDecoder();

const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

// the static/import specifiers and string-literal dynamic imports of a module
const specifiers = (code: string) =>
    new Set([...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"]+)\1/g)].map((m) => m[2]).filter(Boolean));

/**
 * An esm-missing-import copy with `broken.mjs` replaced, and optional extra scripts and import map.
 *
 * @param body - The code between broken.mjs's import of `Script` and its class.
 * @param extra - More scripts in broken.mjs's folder: [item id, filename, source, folder path].
 * @param importMap - The import map asset's bytes.
 * @returns The input.
 */
const esmCase = async (body: string, extra: [string, string, string, number[]][] = [], importMap?: string) => {
    const input = await loadFixture('esm-missing-import');
    input.files['files/assets/121/1/broken.mjs'] = enc.encode(HEAD + body + TAIL);
    const add = (id: string, filename: string, bytes: string, fields: Partial<AssetDoc>) => {
        input.assets[id] = {
            ...structuredClone(input.assets['121']),
            id: Number(id),
            item_id: id,
            name: filename,
            file: { filename, size: bytes.length, hash: 'x' },
            ...fields
        };
        input.files[`files/assets/${id}/1/${filename}`] = enc.encode(bytes);
    };
    extra.forEach(([id, filename, source, path]) => add(id, filename, source, { path }));
    if (importMap !== undefined) {
        add('130', 'importmap.json', importMap, { type: 'json', path: [], data: null });
        input.project.settings = { ...input.project.settings, importMap: '130' };
    }
    return input;
};

const rejection = (p: Promise<unknown>) =>
    p.then(
        () => expect.fail('the export should fail'),
        (err: unknown) => {
            expect(err).to.be.instanceOf(ExportError);
            return (err as Error).message;
        }
    );

const npm = async (input: ExportInput) => prepareNpmProject(await exportProject(input), input);

describe('local backend project download, npm + vite', () => {
    for (const name of PASSING) {
        it(`matches hosted for ${name}`, async () => {
            const input = await loadFixture(name);
            const out = await npm(input);
            const expected = readTree(join(FIXTURES, name, 'expected/npm'));
            const paths = Object.keys(expected).map((p) => (p.endsWith(SIDECAR) ? p.slice(0, -SIDECAR.length) : p));
            expect(Object.keys(out).sort()).to.deep.equal(paths.sort());

            for (const p of paths) {
                const [got, want] = [out[p], expected[p]];
                if (expected[p + SIDECAR]) {
                    expect(createHash('sha256').update(got).digest('hex'), p).to.equal(
                        dec.decode(expected[p + SIDECAR])
                    );
                } else if (p === 'public/logo.png' || p.startsWith('public/thumbs/')) {
                    continue;
                } else if (p.startsWith('src/bootstrap/') && name.startsWith('esm')) {
                    // raw templates, not rollup's output
                    const [a, b] = [specifiers(dec.decode(got)), specifiers(dec.decode(want))];
                    expect(dec.decode(got), p).to.not.match(/__(settings|modules|start|loading)__|playcanvas-stable/);
                    expect([...a].filter((s) => !BOOTSTRAP_EXTRA.has(s)).sort(), p).to.deep.equal(
                        [...b].filter((s) => !BOOTSTRAP_EXTRA.has(s)).sort()
                    );
                } else if (p === 'vite.config.js' && name === 'esm-basic') {
                    expect(dec.decode(got)).to.equal(ESM_BASIC_VITE);
                } else if (p.endsWith('.tar')) {
                    const [a, b] = [members(got), members(want)];
                    expect(Object.keys(a).sort(), p).to.deep.equal(Object.keys(b).sort());
                    for (const m in b) {
                        expect(same(a[m], b[m]), `${p}: ${m}`).to.equal(true);
                    }
                } else if (/\.(m?js|css|json|html|md)$/.test(p)) {
                    expect(dec.decode(got), p).to.equal(dec.decode(want));
                } else {
                    expect(same(got, want), p).to.equal(true);
                }
            }
        });
    }

    it('rewrites the esm settings to the vite-managed config and scene urls', async () => {
        const out = await npm(await loadFixture('esm-basic'));
        const settings = dec.decode(out['src/bootstrap/settings.mjs']);
        expect(settings.startsWith("import { configUrl, getSceneUrl } from '../main.mjs';\n")).to.equal(true);
        expect(settings).to.include('export const CONFIG_FILENAME = configUrl;');
        expect(settings).to.include('export const SCENE_PATH = getSceneUrl("scenes/main.json");');
    });

    for (const name of FAILING) {
        it(`fails as hosted does for ${name}`, async () => {
            const want = dec.decode(readTree(join(FIXTURES, name, 'expected'))['error.txt']).split('\n')[0];
            const message = await rejection(exportProject(await loadFixture(name)));

            // the harness writes hosted's job directory as <dir>; offline names paths from the export root
            expect(message.split('\n')[0]).to.equal(want.split('<dir>/').join(''));
        });
    }

    describe('esm script failures, as hosted reports them', () => {
        const cases: [string, () => Promise<ExportInput>, string][] = [
            [
                'an unresolved bare import',
                () => esmCase("import { nope } from 'nope';\nnope();\n"),
                'Script Error. Missing dependency: nope'
            ],
            [
                'an import map path that does not exist',
                () =>
                    esmCase(
                        "import { nope } from 'lib/nope.mjs';\nnope();\n",
                        [],
                        '{"imports":{"lib/":"./scripts/lib/"}}'
                    ),
                'Script Error. Could not load esm-scripts/scripts/lib/nope.mjs (imported by ' +
                    "esm-scripts/scripts/broken.mjs): ENOENT: no such file or directory, open 'esm-scripts/scripts/lib/nope.mjs'"
            ],
            [
                'an import map value outside the scripts',
                () => esmCase("import { x } from 'x';\n", [], '{"imports":{"x":"scripts/x.mjs"}}'),
                'Script Error. Invalid import mapping: x -> scripts/x.mjs. Paths must start with ./'
            ],
            [
                'a missing dynamic import',
                () => esmCase("const m = () => import('./nope.mjs');\n"),
                'Script Error. Could not resolve "./nope.mjs" from "esm-scripts/scripts/broken.mjs"'
            ],
            [
                'a missing re-export',
                () => esmCase("export * from './gone.mjs';\n"),
                'Script Error. Could not resolve "./gone.mjs" from "esm-scripts/scripts/broken.mjs"'
            ],
            [
                'syntax errors in two scripts',
                () =>
                    esmCase('', [
                        ['122', 'b.mjs', 'export const = 1;\n', [120]],
                        ['119', 'c.mjs', 'let x = ;\n', [120]]
                    ]),
                "Script Error. In script '/scripts/b.mjs' 1:14. Variable declaration expected."
            ],
            [
                'two scripts at one path',
                () => esmCase('', [['122', 'broken.mjs', 'export const a = 1;\n', [120]]]),
                'Cannot create path for Asset (122). Asset (121) already exists with path /scripts/broken.mjs.'
            ],
            [
                // validateImportMap leaves `three` undefined, which hosted's bundle step trips on
                'a trailing-slash http import mapping',
                async () => {
                    const input = await loadFixture('esm-basic');
                    input.files['files/assets/108/1/importmap.json'] = enc.encode(
                        JSON.stringify({
                            imports: {
                                helpers: './scripts/util/helpers.mjs',
                                'lib/': './scripts/lib/',
                                'three/': 'https://cdn.example.com/three/'
                            }
                        })
                    );
                    return input;
                },
                "Script Error. Cannot read properties of undefined (reading 'startsWith')"
            ]
        ];
        for (const [title, input, want] of cases) {
            it(`fails on ${title}`, async () => {
                expect(await rejection(input().then(exportProject))).to.equal(want);
            });
        }

        it('passes the imports hosted leaves external or resolves', async () => {
            const input = await esmCase(
                [
                    "import { a } from './a';",
                    "import fs from 'fs';",
                    "import p from 'node:path';",
                    "import x from 'https://example.com/x.mjs';",
                    "const r = require('nope');",
                    "/** @type {import('nope').X} */",
                    'const z = a + fs(p) + x() + r;',
                    ''
                ].join('\n'),
                [['122', 'a.mjs', 'export const a = 1;\n', [120]]]
            );
            const out = await exportProject(input);
            expect(Object.keys(out)).to.include.members([
                'js/esm-scripts/scripts/a.mjs',
                'js/esm-scripts/scripts/broken.mjs'
            ]);
        });
    });

    describe('import map failures, for every project', () => {
        const withMap = async (bytes?: string) => {
            const input = await loadFixture('classic-basic');
            input.assets['130'] = {
                ...structuredClone(input.assets['29']),
                id: 130,
                item_id: '130',
                name: 'importmap.json',
                path: [],
                file: { filename: 'importmap.json', size: 1, hash: 'x' }
            };
            if (bytes !== undefined) {
                input.files['files/assets/130/1/importmap.json'] = enc.encode(bytes);
            }
            input.project.settings = { ...input.project.settings, importMap: '130' };
            return input;
        };

        it('fails when the import map file is missing', async () => {
            expect(await rejection(exportProject(await withMap()))).to.equal('Import Map does not exist');
        });

        it('fails on an import map that is not json', async () => {
            expect(await rejection(exportProject(await withMap('{not json')))).to.equal(
                "Import Map Error. Expected property name or '}' in JSON at position 1 (line 1 column 2)"
            );
        });

        it('fails on an import map that is not an object', async () => {
            expect(await rejection(exportProject(await withMap('"str"')))).to.equal(
                'Import Map Error. importMap must be an object'
            );
        });

        it('leaves a valid import map out of the export', async () => {
            const input = await withMap('{"imports":{}}');
            const out = await exportProject(input);
            expect(Object.keys(out).filter((p) => p.includes('/130/'))).to.deep.equal([]);
            expect(JSON.parse(dec.decode(out['config.json'])).assets['130']).to.equal(undefined);
        });
    });

    it('zips the npm project, storing already-compressed files', async () => {
        const input = await loadFixture('classic-features');
        const tree = await npm(await loadFixture('classic-features'));
        const zip = await downloadZip(input);
        const files: Files = unzipSync(zip);
        expect(Object.keys(files).sort()).to.deep.equal(Object.keys(tree).sort());
        for (const p in tree) {
            expect(same(files[p], tree[p]), p).to.equal(true);
        }

        // each local header's compression method: 0 stored, 8 deflated
        const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
        const methods: Record<string, number> = {};
        for (let at = 0; view.getUint32(at, true) === 0x04034b50;) {
            const [size, nameLen, extraLen] = [
                view.getUint32(at + 18, true),
                view.getUint16(at + 26, true),
                view.getUint16(at + 28, true)
            ];
            methods[dec.decode(zip.subarray(at + 30, at + 30 + nameLen))] = view.getUint16(at + 8, true);
            at += 30 + nameLen + extraLen + size;
        }
        expect(Object.keys(methods).sort()).to.deep.equal(Object.keys(tree).sort());
        for (const [p, m] of Object.entries(methods)) {
            expect(m, p).to.equal(STORED.test(p) ? 0 : 8);
        }
    });
});
