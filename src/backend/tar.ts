import { ExportError } from './download/types';

const enc = new TextEncoder();

const SLASH = 0x2f;

/**
 * Builds a plain ustar archive, which the engine's `Untar` reads.
 *
 * @param entries - Each member's path and bytes, in archive order.
 * @returns The archive.
 */
export const ustar = (entries: [string, Uint8Array][]) => {
    const blocks: Uint8Array[] = [];

    for (const [name, bytes] of entries) {
        // a long name splits at a slash into the 155-byte ustar prefix, which the engine joins back
        // without a separator. it skips pax headers, so a longer name can't be stored
        const path = enc.encode(name);
        const cut = path.length > 100 ? path.lastIndexOf(SLASH, 154) + 1 : 0;
        if (path.length - cut > 100) {
            throw new ExportError(`File name too long: ${name}`);
        }
        const header = new Uint8Array(512);
        const put = (value: string, at: number) => header.set(enc.encode(value), at);
        header.set(path.subarray(cut), 0);
        put('0000644\0', 100);
        put('0000000\0', 108);
        put('0000000\0', 116);
        put(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124);
        put('00000000000\0', 136);
        put('        ', 148);
        put('0', 156);
        put('ustar\0', 257);
        put('00', 263);
        header.set(path.subarray(0, cut), 345);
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
