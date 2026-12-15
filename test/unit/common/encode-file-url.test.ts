import { expect } from 'chai';
import { describe, it } from 'mocha';

import { encodeFileUrl } from '../../../src/common/utils';

const PAGE = 'https://playcanvas.com/editor/scene/1';
const FILE = 'https://playcanvas.com/api/assets/1/file/Shirt01.glb?branchId=b';

describe('encodeFileUrl', () => {
    it('keeps an absolute url without adding the host again', () => {
        expect(decodeURIComponent(encodeFileUrl(FILE, PAGE))).to.equal(FILE);
    });

    it('resolves a relative url against the page', () => {
        expect(decodeURIComponent(encodeFileUrl('/api/assets/1/file/Shirt01.glb?branchId=b', PAGE))).to.equal(FILE);
    });

    it('keeps a different api host', () => {
        const url = 'https://api.example.com/assets/1/file/a.glb';
        expect(decodeURIComponent(encodeFileUrl(url, PAGE))).to.equal(url);
    });

    it('encodes the result for use as a query value', () => {
        expect(encodeFileUrl(FILE, PAGE)).to.not.match(/[/?&=:]/);
    });
});
