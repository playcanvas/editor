import UTIF from 'utif';

const MAX_PIXELS = 16_777_216;

// the photometric interpretations read: white is zero, black is zero, rgb, palette
const PHOTOMETRIC = ['white-is-zero', 'black-is-zero', 'rgb', 'palette'];

// libvips takes float scRGB to 8-bit sRGB by interpolating this rounded table of the sRGB transfer
const SRGB = Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
});

/**
 * Decodes a TIFF's first page as sharp loads it for the hosted texture jobs: 8 and 16-bit integer
 * and 32-bit float grey, grey-alpha, rgb and rgba, and 8-bit palette images, one plane per pixel.
 *
 * @param bytes - The TIFF.
 * @returns The image's meta and its 8-bit rgba pixels, plus a deeper image's rgb as
 * `readFloatImage` reads it: quantised to those 8 bits (float scRGB through the sRGB transfer,
 * clipped), alpha dropped, and scaled to 0..1.
 */
export const decodeTif = (bytes: Uint8Array) => {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const [ifd] = UTIF.decode(buf);
    const tag = (id: number, fallback: number) => (ifd?.[`t${id}`] as number[] | undefined)?.[0] ?? fallback;

    const width = tag(256, 0);
    const height = tag(257, 0);
    const depth = tag(258, 1);
    const spp = tag(277, 1);
    const photometric = tag(262, spp < 3 ? 1 : 2);
    const float = tag(339, 1) === 3;
    const predictor = tag(317, 1);
    const tiled = !!ifd?.t322;
    const le = bytes[0] === 0x49;
    const base = photometric < 2 || photometric === 3 ? 1 : 3;

    if (!PHOTOMETRIC[photometric]) {
        throw new Error(`unsupported tiff image: photometric interpretation ${photometric}`);
    }
    if (float ? depth !== 32 : depth !== 8 && depth !== 16) {
        throw new Error(`unsupported tiff image: ${depth}-bit ${float ? 'float' : 'integer'} samples`);
    }
    if ((spp !== base && (spp !== base + 1 || photometric === 3)) || (photometric === 3 && depth !== 8)) {
        throw new Error(`unsupported tiff image: ${spp} channel ${PHOTOMETRIC[photometric]}`);
    }
    if (tag(284, 1) !== 1 || (predictor > 1 && predictor !== 2 && !(float && predictor === 3))) {
        throw new Error('unsupported tiff image: planar or predicted samples');
    }

    // utif misplaces uncompressed tiles and swaps 16-bit big endian tiles across the image's width
    if (tiled && (tag(259, 1) === 1 || (depth === 16 && !le) || predictor === 3)) {
        throw new Error('unsupported tiff image: uncompressed, big endian or float predicted tiles');
    }
    if (!width || !height || width * height > MAX_PIXELS) {
        throw new Error('unsupported tiff image size');
    }

    // utif undoes a predictor bytewise over the image's width, which misreads tiles and floats
    ifd.t317 = [1];
    UTIF.decodeImage(buf, ifd);
    const total = width * height;
    const data = ifd.data;
    if (data.length < (total * spp * depth) / 8) {
        throw new Error('incomplete tiff image');
    }

    // utif swaps 16-bit samples to little endian, and leaves floats as the file stores them
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const size = depth / 8;
    const stride = width * spp;
    const tw = tiled ? tag(322, width) : width;
    const read = (i: number) =>
        size === 1 ? data[i] : size === 2 ? view.getUint16(i * 2, true) : view.getUint32(i * 4, le);
    const write = (i: number, v: number) =>
        size === 1 ? (data[i] = v) : size === 2 ? view.setUint16(i * 2, v, true) : view.setUint32(i * 4, v, le);

    for (let y = 0; predictor > 1 && y < height; y++) {
        const at = y * stride;
        if (predictor === 2) {
            // each tile's rows difference from their own first pixel
            for (let i = spp; i < stride; i++) {
                if (Math.floor(i / spp) % tw) {
                    write(at + i, read(at + i) + read(at + i - spp));
                }
            }
            continue;
        }

        // the float predictor differences bytes, then stores each sample's bytes as planes, msb first
        const row = data.subarray(at * 4, (at + stride) * 4);
        for (let i = spp; i < row.length; i++) {
            row[i] += row[i - spp];
        }
        const planes = row.slice();
        for (let k = 0; k < stride; k++) {
            for (let b = 0; b < 4; b++) {
                row[k * 4 + (le ? 3 - b : b)] = planes[b * stride + k];
            }
        }
    }

    const sample = (i: number) => {
        if (!float) {
            return size === 1 ? data[i] : read(i) >> 8;
        }

        // in single precision, as libvips computes it
        const f = Math.fround(Math.min(1, Math.max(0, view.getFloat32(i * 4, le) || 0)) * 255);
        const at = Math.floor(f);
        return at === 255 ? 255 : Math.round(SRGB[at] + (f - at) * (SRGB[at + 1] - SRGB[at]));
    };

    const map = ifd.t320 as number[] | undefined;
    const alpha = spp > base;
    const rgba = new Uint8ClampedArray(total * 4);
    for (let p = 0; p < total; p++) {
        const at = p * spp;
        for (let c = 0; c < 3; c++) {
            const v = sample(at + (base === 1 ? 0 : c));
            rgba[p * 4 + c] = photometric === 3 ? map[c * 256 + v] >> 8 : photometric === 0 ? 255 - v : v;
        }

        // a deeper image's alpha is dropped, as `readFloatImage` removes it
        rgba[p * 4 + 3] = alpha && size === 1 ? data[at + base] : 255;
    }

    return {
        width,
        height,
        depth,
        channels: photometric === 3 ? 3 : spp,
        alpha,
        srgb: depth === 8 && photometric > 1,
        rgba,
        float:
            depth > 8
                ? Float32Array.from({ length: total * 3 }, (_, i) => rgba[Math.floor(i / 3) * 4 + (i % 3)] / 255)
                : undefined
    };
};
