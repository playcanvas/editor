const enc = new TextEncoder();

/**
 * Builds a plain ustar archive, which the engine's `Untar` reads.
 *
 * @param entries - Each member's path and bytes, in archive order.
 * @returns The archive.
 */
export const ustar = (entries: [string, Uint8Array][]) => {
    const blocks: Uint8Array[] = [];

    for (const [name, bytes] of entries) {
        // a long name splits into the ustar prefix, which the engine joins back without a separator
        const cut = enc.encode(name).length > 100 ? name.lastIndexOf('/') + 1 : 0;
        const header = new Uint8Array(512);
        const put = (value: string, at: number) => header.set(enc.encode(value), at);
        put(name.slice(cut), 0);
        put('0000644\0', 100);
        put('0000000\0', 108);
        put('0000000\0', 116);
        put(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124);
        put('00000000000\0', 136);
        put('        ', 148);
        put('0', 156);
        put('ustar\0', 257);
        put('00', 263);
        put(name.slice(0, cut), 345);
        const sum = header.reduce((s, b) => s + b, 0);
        put(`${sum.toString(8).padStart(6, '0')}\0 `, 148);

        blocks.push(header, bytes, new Uint8Array((512 - (bytes.length % 512)) % 512));
    }
    blocks.push(new Uint8Array(1024));

    const out = new Uint8Array(blocks.reduce((sum, b) => sum + b.length, 0));
    let at = 0;
    for (const b of blocks) {
        out.set(b, at);
        at += b.length;
    }
    return out;
};
