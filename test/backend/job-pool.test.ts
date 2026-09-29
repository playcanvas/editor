import { expect } from 'chai';
import { describe, it } from 'mocha';

import { createPool } from '../../src/backend/job-pool';

// a fake job worker: answers each job after `ms`, doubling its first argument, or failing on 'bad'
const worker = (ms: number) => {
    const { port1, port2 } = new MessageChannel();
    const seen: number[] = [];
    port2.onmessage = ({ data: { id, name, args } }) => {
        seen.push(id);
        setTimeout(() => port2.postMessage(name === 'bad' ? { id, error: 'boom' } : { id, result: args[0] * 2 }), ms);
    };
    return { port: port1, seen, close: () => port2.close() };
};

describe('local backend job pool', () => {
    it('runs inline when no worker is connected', () => {
        expect(createPool().run('x', [1])).to.equal(null);
    });

    it('spreads concurrent jobs across workers and resolves each by id', async () => {
        const pool = createPool();
        const a = worker(30);
        const b = worker(30);
        pool.add(a.port, 0);
        pool.add(b.port, 1);
        const results = await Promise.all([pool.run('x', [1]), pool.run('x', [2]), pool.run('x', [3]), pool.run('x', [4])]);
        expect(results).to.deep.equal([2, 4, 6, 8]);
        expect(a.seen.length).to.equal(2);
        expect(b.seen.length).to.equal(2);
        a.close();
        b.close();
    });

    it('rejects a failed job without affecting the others', async () => {
        const pool = createPool();
        const a = worker(5);
        pool.add(a.port, 0);
        const [bad, good] = await Promise.all([pool.run('bad', [1]).then(() => 'ok', (e: Error) => e.message), pool.run('x', [5])]);
        expect(bad).to.equal('boom');
        expect(good).to.equal(10);
        a.close();
    });

    it('keeps the first port for an index and works with only some indexes connected', async () => {
        const pool = createPool();
        const a = worker(5);
        const dup = worker(5);
        pool.add(a.port, 2);
        pool.add(dup.port, 2);
        expect(await pool.run('x', [7])).to.equal(14);
        expect(dup.seen.length).to.equal(0);
        a.close();
        dup.close();
    });
});
