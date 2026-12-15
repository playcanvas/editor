import { readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { decodeTif } from '../../../src/backend/tif';

const DIR = 'test/unit/backend/fixtures/tif';

// what hosted's sharp reads from each fixture: `texture-meta`'s fields, `readFloatImage`'s 8-bit rgb
// and, for an 8-bit image, its rgba
const SHARP: Record<
    string,
    {
        meta: {
            format: string;
            type: string;
            width: number;
            height: number;
            alpha: boolean;
            depth: number;
            srgb: boolean;
        };
        rgb: number[];
        rgba?: number[];
    }
> = JSON.parse(readFileSync(`${DIR}/sharp.json`, 'utf8'));

describe('decodeTif', () => {
    for (const [file, { meta, rgb, rgba }] of Object.entries(SHARP)) {
        it(`reads ${file} as sharp does`, () => {
            const tif = decodeTif(readFileSync(`${DIR}/${file}`));
            expect({
                format: 'tiff',
                type: `${tif.channels <= 2 ? 'Grayscale' : 'TrueColor'}${tif.alpha ? 'Alpha' : ''}`,
                width: tif.width,
                height: tif.height,
                alpha: tif.alpha,
                depth: tif.depth,
                srgb: tif.srgb
            }).to.deep.equal(meta);

            // libvips interpolates its float to sRGB table in single precision, so floats may round the other way
            const read = tif.float
                ? [...tif.float].map((v) => Math.round(v * 255))
                : rgb.map((_, i) => tif.rgba[Math.floor(i / 3) * 4 + (i % 3)]);
            expect(Math.max(...read.map((v, i) => Math.abs(v - rgb[i])))).to.be.at.most(tif.float ? 1 : 0);
            if (rgba) {
                expect([...tif.rgba]).to.deep.equal(rgba);
            }
        });
    }

    it('gives floats only for an image deeper than 8 bits', () => {
        expect(decodeTif(readFileSync(`${DIR}/rgb8.tif`)).float).to.equal(undefined);
        expect(decodeTif(readFileSync(`${DIR}/rgb16.tif`)).float).to.have.length(8 * 4 * 3);
    });

    it('rejects a cmyk image', () => {
        expect(() => decodeTif(readFileSync(`${DIR}/cmyk.tif`))).to.throw(/photometric interpretation 5/);
    });

    it('rejects bytes that are not a tiff', () => {
        expect(() => decodeTif(new Uint8Array(16))).to.throw();
    });
});
