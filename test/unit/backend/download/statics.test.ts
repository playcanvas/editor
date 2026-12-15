import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { STATIC_FILES, loadStatics } from '../../../../src/backend/download/statics';

const EXPORT = resolve('static/export');

// a copy of hosted's export templates to compare the vendored files with, when one is given
const HOSTED = process.env.HOSTED_TEMPLATES;
const TEXT = /\.(m?js|css)$/;

// the vite config imports its plugins, so read the local build's copy list from its source
const LOCAL_ASSETS = readFileSync('vite.config.mjs', 'utf8').match(/const LOCAL_ASSETS = \[(.*?)\n\];/s)![1];
const VENDORED = (f: string) =>
    TEXT.test(f) && !f.startsWith('..') && !f.startsWith('webgpu') && f !== 'pc-bootstrap.mjs';

describe('local backend export statics', () => {
    it('loads every static file with bytes', async () => {
        const out = await loadStatics(async (p) => new Uint8Array(await readFile(resolve(EXPORT, p))));
        expect(Object.keys(out)).to.have.members([...STATIC_FILES]);
        for (const [p, b] of Object.entries(out)) {
            expect(b.length, p).to.be.greaterThan(0);
        }
    });

    it('ships in the local build at the paths the backend fetches them from', () => {
        expect(LOCAL_ASSETS).to.include("{ src: 'static/export', dest: 'static/export' }");
        expect(LOCAL_ASSETS).to.include("{ src: 'static/js/pc-bootstrap.js', dest: 'static/js/pc-bootstrap.js' }");
    });

    (HOSTED && existsSync(HOSTED) ? it : it.skip)('matches hosted templates', async () => {
        for (const p of STATIC_FILES.filter(VENDORED)) {
            const [a, b] = await Promise.all([
                readFile(resolve(EXPORT, p), 'utf8'),
                readFile(resolve(HOSTED!, p), 'utf8')
            ]);
            expect(a, p).to.equal(b);
        }
    });
});
