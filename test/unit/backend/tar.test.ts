import { expect } from 'chai';
import { describe, it } from 'mocha';

import { Untar } from '../../../node_modules/playcanvas/build/playcanvas/src/framework/handlers/untar.js';
import { ExportError } from '../../../src/backend/download/types';
import { ustar } from '../../../src/backend/tar';

const enc = new TextEncoder();

// the engine decodes headers as windows-1252, so map its names back to their bytes
const CP1252 = new Map(
    [...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i))].map((c, i) => [c, i])
);

const BYTES = enc.encode('hello');

// reads an archive with the engine's own untar, as a loaded bundle does
const untar = (tar: Uint8Array<ArrayBuffer>) =>
    new Promise<{ name: string; data: string }[]>((resolve, reject) => {
        const files: { name: string; data: string }[] = [];
        // the engine documents a fetch promise, but reads the response's body
        const u = new Untar(new Response(tar) as unknown as Promise<Response>);
        u.on('file', (f: { name: string; data: DataView }) =>
            files.push({
                name: new TextDecoder().decode(Uint8Array.from(f.name, (c) => CP1252.get(c)!)),
                data: new TextDecoder().decode(f.data)
            })
        );
        u.on('done', () => resolve(files));
        u.on('error', reject);
    });

const field = (tar: Uint8Array, at: number, len: number) =>
    new TextDecoder().decode(tar.subarray(at, at + len)).replace(/\0+$/, '');

const checksum = (tar: Uint8Array) => {
    const header = tar.slice(0, 512);
    header.fill(0x20, 148, 156);
    return [parseInt(field(tar, 148, 6), 8), header.reduce((s, b) => s + b, 0)];
};

describe('local backend ustar', () => {
    it('keeps a name that fits in the name field, with no prefix', async () => {
        const name = `files/assets/1/1/${'a'.repeat(83)}`;
        const tar = ustar([[name, BYTES]]);
        expect(enc.encode(name).length).to.equal(100);
        expect(field(tar, 0, 100)).to.equal(name);
        expect(field(tar, 345, 155)).to.equal('');
        expect(await untar(tar)).to.deep.equal([{ name, data: 'hello' }]);
    });

    it('splits a long ascii name into the prefix at its last slash', async () => {
        const name = `files/assets/123456/7/${'a'.repeat(90)}.png`;
        const tar = ustar([[name, BYTES]]);
        expect(field(tar, 345, 155)).to.equal('files/assets/123456/7/');
        expect(field(tar, 0, 100)).to.equal(`${'a'.repeat(90)}.png`);
        expect(field(tar, 100, 8)).to.equal('0000644');
        const [stored, sum] = checksum(tar);
        expect(stored).to.equal(sum);
        expect(await untar(tar)).to.deep.equal([{ name, data: 'hello' }]);
    });

    it('splits a long multibyte name by bytes', async () => {
        const name = `files/assets/123/1/${'漢'.repeat(30)}.png`;
        const tar = ustar([[name, BYTES]]);
        expect(enc.encode(name).length).to.be.greaterThan(100);
        expect(field(tar, 0, 100)).to.equal(`${'漢'.repeat(30)}.png`);
        const [stored, sum] = checksum(tar);
        expect(stored).to.equal(sum);
        expect(await untar(tar)).to.deep.equal([{ name, data: 'hello' }]);
    });

    it('splits at an earlier slash when the last one leaves too long a prefix', async () => {
        const name = `${'d'.repeat(120)}/${'e'.repeat(60)}/f.png`;
        const tar = ustar([[name, BYTES]]);
        expect(field(tar, 345, 155)).to.equal(`${'d'.repeat(120)}/`);
        expect(field(tar, 0, 100)).to.equal(`${'e'.repeat(60)}/f.png`);
        expect(await untar(tar)).to.deep.equal([{ name, data: 'hello' }]);
    });

    it('reads every member of a mixed archive back', async () => {
        const names = ['a.txt', `files/assets/9/1/${'b'.repeat(95)}.txt`, `files/assets/9/1/${'é'.repeat(45)}.txt`];
        expect(await untar(ustar(names.map((n) => [n, BYTES])))).to.deep.equal(
            names.map((name) => ({ name, data: 'hello' }))
        );
    });

    it('fails, naming the file, for a name that cannot be stored', () => {
        const names = [
            `files/assets/1/1/${'a'.repeat(101)}`,
            `files/assets/123/1/${'漢'.repeat(40)}.png`,
            `${'d'.repeat(600)}/a.png`,
            'x'.repeat(600)
        ];
        for (const name of names) {
            expect(() => ustar([[name, BYTES]]), name)
                .to.throw(ExportError)
                .with.property('message', `File name too long: ${name}`);
        }
    });
});
