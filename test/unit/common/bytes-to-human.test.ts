import { expect } from 'chai';
import { describe, it } from 'mocha';

import { bytesToHuman } from '../../../src/common/utils';

describe('bytesToHuman', () => {
    it('shows zero and missing sizes as 0 B', () => {
        expect(bytesToHuman(0)).to.equal('0 B');
        expect(bytesToHuman(NaN)).to.equal('0 B');
    });

    it('keeps three significant digits in each unit', () => {
        expect(bytesToHuman(512)).to.equal('512 B');
        expect(bytesToHuman(1500)).to.equal('1.50 KB');
        expect(bytesToHuman(2_340_000)).to.equal('2.34 MB');
    });

    it('rounds up into the next unit instead of showing 1.00e+3', () => {
        expect(bytesToHuman(999_500)).to.equal('1.00 MB');
        expect(bytesToHuman(999_999_999)).to.equal('1.00 GB');
        expect(bytesToHuman(999.7)).to.equal('1.00 KB');
    });

    it('keeps sizes below one byte in bytes', () => {
        expect(bytesToHuman(0.5)).to.equal('0.500 B');
    });
});
