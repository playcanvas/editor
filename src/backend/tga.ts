const MAX_PIXELS = 16_777_216;

export const decodeTga = (bytes: Uint8Array) => {
    if (bytes.length < 18 || bytes[1] !== 0 || (bytes[2] !== 2 && bytes[2] !== 10)) {
        throw new Error('unsupported tga image');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(12, true);
    const height = view.getUint16(14, true);
    const depth = bytes[16];
    if (!width || !height || width * height > MAX_PIXELS || (depth !== 24 && depth !== 32)) {
        throw new Error('unsupported tga image');
    }

    const image = new ImageData(width, height);
    const size = depth / 8;
    const total = width * height;
    let at = 18 + bytes[0];
    let pixel = 0;
    let alpha = false;

    const copy = (from: number) => {
        if (from + size > bytes.length) {
            throw new Error('incomplete tga image');
        }
        const row = Math.floor(pixel / width);
        const col = pixel % width;
        const x = bytes[17] & 0x10 ? width - col - 1 : col;
        const y = bytes[17] & 0x20 ? row : height - row - 1;
        const to = (y * width + x) * 4;
        image.data[to] = bytes[from + 2];
        image.data[to + 1] = bytes[from + 1];
        image.data[to + 2] = bytes[from];
        image.data[to + 3] = size === 4 && (bytes[17] & 0x0f) ? bytes[from + 3] : 255;
        alpha ||= image.data[to + 3] < 255;
        pixel++;
    };

    while (pixel < total) {
        if (bytes[2] === 2) {
            copy(at);
            at += size;
            continue;
        }

        if (at >= bytes.length) {
            throw new Error('incomplete tga image');
        }
        const header = bytes[at++];
        const count = (header & 0x7f) + 1;
        if (pixel + count > total) {
            throw new Error('invalid tga image');
        }
        for (let i = 0; i < count; i++) {
            copy(at);
            if (!(header & 0x80)) {
                at += size;
            }
        }
        if (header & 0x80) {
            at += size;
        }
    }

    return { image, alpha };
};
