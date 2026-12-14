import type { FloatImage } from './hdr';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return c >>> 0;
});

/**
 * Tonemaps float rgb to opaque rgba bytes, reinhard then gamma 2.2, as the hosted `texture-thumbnails`
 * job's `readImageHDR` does.
 *
 * @param img - The float image.
 * @returns The rgba bytes.
 */
export const tonemap = ({ width, height, data }: FloatImage) => {
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        for (let c = 0; c < 3; c++) {
            const v = Math.max(0, data[i * 3 + c]);
            out[i * 4 + c] = Math.pow(v / (1 + v), 1 / 2.2) * 255;
        }
        out[i * 4 + 3] = 255;
    }
    return out;
};

/**
 * Encodes float rgb as rgbm bytes, as the hosted `texture-convert` job's `encodeRGBM` and
 * `encodePixels` do: sqrt, / 8, the multiplier rounded up to a byte, then `min(255, 256 * v)`
 * truncated.
 *
 * @param img - The float image.
 * @returns Unpremultiplied rgba bytes.
 */
export const encodeRgbm = ({ width, height, data }: FloatImage) => {
    const out = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const r = Math.pow(data[i * 3], 0.5) / 8;
        const g = Math.pow(data[i * 3 + 1], 0.5) / 8;
        const b = Math.pow(data[i * 3 + 2], 0.5) / 8;
        const a = Math.ceil(Math.min(1, Math.max(r, g, b, 1 / 255)) * 255) / 255;
        out[i * 4] = Math.min(255, 256 * Math.min(r / a, 1));
        out[i * 4 + 1] = Math.min(255, 256 * Math.min(g / a, 1));
        out[i * 4 + 2] = Math.min(255, 256 * Math.min(b / a, 1));
        out[i * 4 + 3] = Math.min(255, 256 * a);
    }
    return out;
};

/**
 * Converts a float image to the rgbm png the hosted `texture-convert` job makes for hdr, exr and
 * high bit depth tiff sources. Written directly rather than through a canvas, which would
 * premultiply the multiplier into the colour.
 *
 * @param img - The float image.
 * @returns The png file.
 */
export const rgbmPng = async (img: FloatImage) => {
    const { width, height } = img;
    const px = encodeRgbm(img);

    // filter type 0 in front of every row
    const raw = new Uint8Array((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) {
        raw.set(px.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
    }
    const idat = new Uint8Array(
        await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()
    );

    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    ihdr.set([8, 6, 0, 0, 0], 8);

    const chunks = [
        ['IHDR', ihdr],
        ['IDAT', idat],
        ['IEND', new Uint8Array(0)]
    ] as const;
    const out = new Uint8Array(8 + chunks.reduce((n, [, d]) => n + d.length + 12, 0));
    out.set(PNG_SIGNATURE);
    const dv = new DataView(out.buffer);
    let at = 8;
    for (const [type, d] of chunks) {
        dv.setUint32(at, d.length);
        for (let i = 0; i < 4; i++) {
            out[at + 4 + i] = type.charCodeAt(i);
        }
        out.set(d, at + 8);
        let crc = 0xffffffff;
        for (const b of out.subarray(at + 4, at + 8 + d.length)) {
            crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
        }
        dv.setUint32(at + 8 + d.length, (crc ^ 0xffffffff) >>> 0);
        at += d.length + 12;
    }
    return out;
};
