import { expect } from 'chai';
import { describe, it } from 'mocha';

import { mapLimit } from '../../../src/backend/map-limit';

describe('local backend mapLimit', () => {
    it('keeps at most n calls in flight and returns results in order', async () => {
        let running = 0;
        let peak = 0;
        const out = await mapLimit([5, 1, 4, 2, 3, 0, 6], 3, async (v) => {
            running++;
            peak = Math.max(peak, running);
            await new Promise((r) => setTimeout(r, v));
            running--;
            return v * 10;
        });
        expect(out).to.deep.equal([50, 10, 40, 20, 30, 0, 60]);
        expect(peak).to.equal(3);
    });

    it('starts no more than n calls in the same task', () => {
        let started = 0;
        mapLimit([1, 2, 3, 4, 5], 2, () => {
            started++;
            return new Promise<never>(() => undefined);
        });
        expect(started).to.equal(2);
    });

    it('rejects with the first failure', async () => {
        const err = await mapLimit([1, 2, 3], 2, async (v) => {
            if (v === 2) {
                throw new Error('two');
            }
            return v;
        }).then(
            () => null,
            (e: Error) => e.message
        );
        expect(err).to.equal('two');
    });

    it('handles an empty list', async () => {
        expect(await mapLimit([], 4, async (v) => v)).to.deep.equal([]);
    });
});
