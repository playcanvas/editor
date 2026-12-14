/**
 * A decoded float image: rgb triples, top to bottom, left to right.
 */
export type FloatImage = { width: number; height: number; data: Float32Array };

const findDoubleNewline = (buf: Uint8Array) => {
    for (let i = 0; i < buf.length - 1; i++) {
        if (buf[i] === 0x0a && buf[i + 1] === 0x0a) {
            return i + 2;
        }
        if (buf[i] === 0x0d && buf[i + 1] === 0x0a && buf[i + 2] === 0x0d && buf[i + 3] === 0x0a) {
            return i + 4;
        }
    }
    throw new Error('HDR header end not found');
};

const readLine = (buf: Uint8Array, offset: number) => {
    let end = offset;
    while (end < buf.length && buf[end] !== 0x0a) {
        end++;
    }
    return String.fromCharCode(...buf.subarray(offset, end));
};

const readScanline = (buf: Uint8Array, offset: number, width: number) => {
    const data = new Uint8Array(width * 4);

    // new-style adaptive rle: 0x02 0x02 then the width, then each channel run-length coded
    if (
        width >= 8 &&
        width <= 0x7fff &&
        buf[offset] === 2 &&
        buf[offset + 1] === 2 &&
        buf[offset + 2] === ((width >> 8) & 0xff) &&
        buf[offset + 3] === (width & 0xff)
    ) {
        offset += 4;
        for (let ch = 0; ch < 4; ch++) {
            let x = 0;
            while (x < width) {
                const code = buf[offset++];
                if (code > 128) {
                    const count = code - 128;
                    const val = buf[offset++];
                    for (let j = 0; j < count; j++) {
                        data[(x + j) * 4 + ch] = val;
                    }
                    x += count;
                } else {
                    for (let j = 0; j < code; j++) {
                        data[(x + j) * 4 + ch] = buf[offset++];
                    }
                    x += code;
                }
            }
        }
        return { data, offset };
    }

    data.set(buf.subarray(offset, offset + width * 4));
    return { data, offset: offset + width * 4 };
};

/**
 * Decodes a Radiance HDR file as the hosted image loader's `decodeHdr` does: old-style RGBE and
 * adaptive RLE scanlines, any orientation, each value `m * 2^(e - 136)`.
 *
 * @param buf - The file.
 * @returns The float image.
 */
export const decodeHdr = (buf: Uint8Array): FloatImage => {
    let offset = findDoubleNewline(buf);
    const res = readLine(buf, offset);
    offset += res.length + 1;

    const match = res.match(/([+-])([XY])\s+(\d+)\s+([+-])([XY])\s+(\d+)/);
    if (!match) {
        throw new Error(`Invalid HDR resolution line: ${res}`);
    }
    const [, firstSign, firstAx, firstDim, secondSign, , secondDim] = match;
    const lines = parseInt(firstDim, 10);
    const len = parseInt(secondDim, 10);

    // an x first axis stores columns; standard is -Y +X
    const transpose = firstAx === 'X';
    const width = transpose ? lines : len;
    const height = transpose ? len : lines;
    const flipY = (transpose ? secondSign : firstSign) === '+';
    const flipX = (transpose ? firstSign : secondSign) === '-';

    const decoded = new Float32Array(lines * len * 3);
    for (let s = 0; s < lines; s++) {
        const line = readScanline(buf, offset, len);
        offset = line.offset;
        for (let p = 0; p < len; p++) {
            const e = line.data[p * 4 + 3];
            if (e > 0) {
                const scale = Math.pow(2, e - 136);
                const out = (s * len + p) * 3;
                decoded[out] = line.data[p * 4] * scale;
                decoded[out + 1] = line.data[p * 4 + 1] * scale;
                decoded[out + 2] = line.data[p * 4 + 2] * scale;
            }
        }
    }

    if (!transpose && !flipY && !flipX) {
        return { width, height, data: decoded };
    }

    const data = new Float32Array(width * height * 3);
    for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
            const x = flipX ? width - 1 - col : col;
            const y = flipY ? height - 1 - row : row;
            const src = (transpose ? x * len + y : y * len + x) * 3;
            const dst = (row * width + col) * 3;
            data[dst] = decoded[src];
            data[dst + 1] = decoded[src + 1];
            data[dst + 2] = decoded[src + 2];
        }
    }
    return { width, height, data };
};
