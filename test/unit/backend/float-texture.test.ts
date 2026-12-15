import { readFileSync } from 'fs';
import { inflateSync } from 'zlib';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { decodeHdr } from '../../../src/backend/hdr';
import { encodeRgbm, rgbmPng } from '../../../src/backend/rgbm';

const HEADER = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n';

const hdr = (res: string, body: number[]) =>
    new Uint8Array([...new TextEncoder().encode(`${HEADER}${res}\n`), ...body]);

// the hosted `texture-convert` job's `encodeRGBM` and `encodePixels`, verbatim
const hostedRgbm = (data: number[]) => {
    const encode = (r: number, g: number, b: number) => {
        const rf = Math.pow(r, 0.5) / 8;
        const gf = Math.pow(g, 0.5) / 8;
        const bf = Math.pow(b, 0.5) / 8;
        const af = Math.ceil(Math.min(1, Math.max(rf, gf, bf, 1 / 255)) * 255) / 255;
        return [Math.min(rf / af, 1), Math.min(gf / af, 1), Math.min(bf / af, 1), af];
    };
    const out = Buffer.alloc((data.length / 3) * 4);
    for (let i = 0; i < data.length / 3; i++) {
        const e = encode(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
        for (let c = 0; c < 4; c++) {
            out[i * 4 + c] = Math.min(255, 256 * e[c]);
        }
    }
    return [...out];
};

describe('decodeHdr', () => {
    it('decodes flat rgbe scanlines as m * 2^(e - 136)', () => {
        const img = decodeHdr(hdr('-Y 2 +X 1', [128, 64, 32, 129, 1, 2, 3, 0]));
        expect(img.width).to.equal(1);
        expect(img.height).to.equal(2);
        expect([...img.data]).to.deep.equal([1, 0.5, 0.25, 0, 0, 0]);
    });

    it('decodes adaptive rle scanlines', () => {
        // r: a run of 8, g: 8 literals, b: a run of 4 then 4 literals, e: a run of 8
        const body = [2, 2, 0, 8, 136, 128, 8, 0, 16, 32, 48, 64, 80, 96, 112, 132, 64, 4, 1, 2, 3, 4, 136, 128];
        const img = decodeHdr(hdr('-Y 1 +X 8', body));
        expect(img.width).to.equal(8);
        const px = (i: number) => [...img.data.subarray(i * 3, i * 3 + 3)];
        expect(px(0)).to.deep.equal([0.5, 0, 0.25]);
        expect(px(7)).to.deep.equal([0.5, 112 / 256, 4 / 256]);
    });

    it('flips +Y images to top to bottom', () => {
        const img = decodeHdr(hdr('+Y 2 +X 1', [128, 0, 0, 129, 0, 128, 0, 129]));
        expect([...img.data]).to.deep.equal([0, 1, 0, 1, 0, 0]);
    });

    it('transposes x first images', () => {
        const img = decodeHdr(hdr('+X 2 -Y 1', [128, 0, 0, 129, 0, 128, 0, 129]));
        expect(img.width).to.equal(2);
        expect(img.height).to.equal(1);
        expect([...img.data]).to.deep.equal([1, 0, 0, 0, 1, 0]);
    });
});

describe('rgbm', () => {
    const values = [0, 1e-4, 0.01, 0.2, 0.5, 1, 2, 7.5, 10, 63.9, 64, 100, 1000];
    const data = values.flatMap((v, i) => [v, values[(i + 3) % values.length], values[(i + 7) % values.length]]);
    const img = { width: values.length, height: 1, data: new Float32Array(data) };

    it('encodes as the hosted job does', () => {
        // float32 input, as hosted's decoders hand it
        expect([...encodeRgbm(img)]).to.deep.equal(hostedRgbm([...img.data]));
    });

    it('writes an unpremultiplied rgba png', async () => {
        const png = await rgbmPng(img);
        const view = new DataView(png.buffer);
        expect(new TextDecoder().decode(png.subarray(12, 16))).to.equal('IHDR');
        expect([view.getUint32(16), view.getUint32(20), png[24], png[25]]).to.deep.equal([values.length, 1, 8, 6]);

        const idat = png.subarray(8 + 25 + 8, 8 + 25 + 8 + view.getUint32(33));
        const raw = inflateSync(idat);
        expect(raw[0]).to.equal(0);
        expect([...raw.subarray(1)]).to.deep.equal([...encodeRgbm(img)]);
    });
});

describe('vendored exrs', () => {
    it('decodes rgb the way exr.ts calls it', async () => {
        // a computed specifier keeps tsc out of the vendored glue
        const glue = '../../../static/module/exrs.mjs';
        const exrs = await import(glue);
        await exrs.default({ module_or_path: readFileSync('static/module/exrs.wasm') });
        const pixels = new Float32Array([0, 0.5, 1, 2, 4, 100]);
        const file = exrs.writeExrRgb(2, 1, null, pixels, exrs.SamplePrecision.F32, exrs.CompressionMethod.Rle);
        const img = exrs.readExrRgb(file);
        expect([img.width, img.height]).to.deep.equal([2, 1]);
        expect([...img.data]).to.deep.equal([...pixels]);
        img.free();
    });
});
