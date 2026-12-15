import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { exportProject } from '../../../../src/backend/download/export-project';
import { exportable } from '../../../../src/backend/download/types';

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

// the engine copies and index.html, which the npm step deletes
const UNWRITTEN = new Set([
    'index.html',
    'playcanvas-stable.min.js',
    'playcanvas.d.ts',
    'js/playcanvas-stable.min.mjs'
]);
const SIDECAR = '.sha256';

// hosted's `config.url.ammo`
const AMMO_URL = 'https://code.playcanvas.com/ammo.dcab07b.js';

const dec = new TextDecoder();

const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

describe('local backend project export, static step', () => {
    for (const name of PASSING) {
        it(`matches hosted for ${name}`, async () => {
            const out = await exportProject(await loadFixture(name));
            const expected = readTree(join(FIXTURES, name, 'expected/static'));
            const paths = Object.keys(expected)
                .filter((p) => !UNWRITTEN.has(p))
                .map((p) => (p.endsWith(SIDECAR) ? p.slice(0, -SIDECAR.length) : p));
            expect(Object.keys(out).sort()).to.deep.equal(paths.sort());

            for (const p of paths) {
                const [got, want] = [out[p], expected[p]];
                if (expected[p + SIDECAR]) {
                    expect(createHash('sha256').update(got).digest('hex'), p).to.equal(
                        dec.decode(expected[p + SIDECAR])
                    );
                } else if (p === 'logo.png' || p.startsWith('js/')) {
                    // esm modules are the raw sources and templates, where hosted has rollup's output
                    continue;
                } else if (p.endsWith('.json')) {
                    expect(JSON.parse(dec.decode(got)), p).to.deep.equal(JSON.parse(dec.decode(want)));
                } else if (p.endsWith('.tar')) {
                    const [a, b] = [members(got), members(want)];
                    expect(Object.keys(a).sort(), p).to.deep.equal(Object.keys(b).sort());
                    for (const m in b) {
                        expect(same(a[m], b[m]), `${p}: ${m}`).to.equal(true);
                    }
                } else if (/\.(m?js|css)$/.test(p)) {
                    expect(dec.decode(got), p).to.equal(dec.decode(want));
                } else {
                    expect(same(got, want), p).to.equal(true);
                }
            }
        });
    }

    it('links the ammo library for use3dPhysics instead of downloading it', async () => {
        const input = await loadFixture('classic-basic');
        const plain = await exportProject(input);
        input.project.settings = { ...input.project.settings, use3dPhysics: true };
        const out = await exportProject(input);

        // getProperties lists `config.url.ammo`; offline keeps the url and writes no ammo file
        const config = JSON.parse(dec.decode(out['config.json']));
        expect(config.application_properties.libraries).to.deep.equal([AMMO_URL]);
        expect(config.application_properties.use3dPhysics).to.equal(true);
        expect(Object.keys(out).sort()).to.deep.equal(Object.keys(plain).sort());
        expect(Object.keys(out).filter((p) => /ammo/i.test(p))).to.deep.equal([]);
        const was = JSON.parse(dec.decode(plain['config.json']));
        expect({
            ...config,
            application_properties: { ...config.application_properties, libraries: [], use3dPhysics: false }
        }).to.deep.equal(was);
        for (const p in plain) {
            if (p !== 'config.json') {
                expect(same(out[p], plain[p]), p).to.equal(true);
            }
        }
    });

    it('reads no file of an asset it drops, bar the loading screen script', async () => {
        const input = await loadFixture('classic-basic');
        const ls = `${input.project.settings.loadingScreenScript}`;
        input.assets[ls].exclude = true;
        const full = await exportProject(input);

        // what the backend's gather sends
        const kept = Object.values(input.assets)
            .filter((a) => exportable(a) || a.item_id === ls)
            .map((a) => `files/assets/${a.item_id}/`);
        const files = Object.fromEntries(
            Object.entries(input.files).filter(([p]) => kept.some((k) => p.startsWith(k)))
        );
        expect(Object.keys(files).length).to.be.lessThan(Object.keys(input.files).length);
        expect(await exportProject({ ...input, files })).to.deep.equal(full);
    });
});
