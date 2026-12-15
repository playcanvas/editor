import { expect } from 'chai';
import { describe, it } from 'mocha';

import { createPool } from '../../../src/backend/job-pool';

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
    it('closes a replaced port once the jobs sent to it have settled', async () => {
        const pool = createPool();
        const { port1, port2 } = new MessageChannel();
        let reply: () => void;
        port2.onmessage = ({ data: { id } }) => (reply = () => port2.postMessage({ id, result: 1 }));
        const closed = new Promise((r) =>
            (port2 as unknown as { once: (e: string, f: () => void) => void }).once('close', () => r('closed'))
        );
        pool.add(port1, 0);
        const inFlight = pool.run('x', [1]);
        const fresh = worker(1);
        pool.add(fresh.port, 0);
        await new Promise((r) => setTimeout(r, 10));
        reply();
        expect(await inFlight).to.equal(1);
        expect(await Promise.race([closed, new Promise((r) => setTimeout(() => r('open'), 200))])).to.equal('closed');
        fresh.close();
    });

    it('runs inline when no worker is connected', () => {
        expect(createPool().run('x', [1])).to.equal(null);
    });

    it('spreads concurrent jobs across workers and resolves each by id', async () => {
        const pool = createPool();
        const a = worker(30);
        const b = worker(30);
        pool.add(a.port, 0);
        pool.add(b.port, 1);
        const results = await Promise.all([
            pool.run('x', [1]),
            pool.run('x', [2]),
            pool.run('x', [3]),
            pool.run('x', [4])
        ]);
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
        const [bad, good] = await Promise.all([
            pool.run('bad', [1]).then(
                () => 'ok',
                (e: Error) => e.message
            ),
            pool.run('x', [5])
        ]);
        expect(bad).to.equal('boom');
        expect(good).to.equal(10);
        a.close();
    });

    it('sends new jobs to the latest port for an index and still settles jobs sent to the earlier one', async () => {
        const pool = createPool();
        const old = worker(20);
        const fresh = worker(5);
        pool.add(old.port, 2);
        const inFlight = pool.run('x', [1]);

        // a later page brings a port for the same index, e.g. after the first job worker died
        pool.add(fresh.port, 2);
        expect(await pool.run('x', [7])).to.equal(14);
        expect(await inFlight).to.equal(2);
        expect(old.seen.length).to.equal(1);
        expect(fresh.seen.length).to.equal(1);
        old.close();
        fresh.close();
    });
});
