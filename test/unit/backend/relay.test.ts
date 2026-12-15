import { expect } from 'chai';
import { describe, it } from 'mocha';

import { Relay } from '../../../src/backend/relay';

const client = (relay: Relay, user: number) => {
    const messages: unknown[] = [];
    const port = { postMessage: (data: string) => messages.push(data === 'pong' ? data : JSON.parse(data)) };
    relay.connect(port, user);
    return { port, messages };
};

const join = (name = 'project-1', id = 1) => ({ t: 'room:join', name, authentication: { type: 'project', id } });

describe('standalone relay contract', () => {
    it('welcomes clients and answers the hosted keepalive', () => {
        const relay = new Relay(1);
        const a = client(relay, 1);
        relay.receive(a.port, 'ping');
        expect(a.messages).to.deep.equal([{ t: 'welcome', userId: 1 }, 'pong']);
    });

    it('echoes a broadcast once per joined connection with the backend identity', () => {
        const relay = new Relay(1);
        const a = client(relay, 1);
        const b = client(relay, 1);
        const c = client(relay, 2);
        for (const peer of [a, b, c]) {
            relay.receive(peer.port, join());
            peer.messages.length = 0;
        }
        a.messages.length = b.messages.length = 0;
        const msg = { chat: 'msg', d: '<script>hello</script>' };
        relay.receive(a.port, { t: 'room:msg', name: 'project-1', msg, from: 99 });
        for (const peer of [a, b, c]) {
            expect(peer.messages).to.deep.equal([{ t: 'room:msg', name: 'project-1', msg, from: 1 }]);
        }
    });

    it('isolates rooms and delivers direct messages to the sender and recipient tabs', () => {
        const relay = new Relay(1);
        const peers = [client(relay, 1), client(relay, 1), client(relay, 2), client(relay, 2), client(relay, 3)];
        for (const peer of peers) relay.receive(peer.port, join());
        const outsider = client(relay, 4);
        relay.receive(outsider.port, join('scene-1'));
        for (const peer of [...peers, outsider]) peer.messages.length = 0;
        relay.receive(peers[0].port, { t: 'room:msg', name: 'project-1', msg: { value: 1 }, to: 2 });
        expect(peers.map((peer) => peer.messages.length)).to.deep.equal([1, 0, 1, 1, 0]);
        expect(outsider.messages).to.deep.equal([]);
        expect(peers[2].messages[0]).to.deep.equal({ t: 'room:dm', name: 'project-1', msg: { value: 1 }, from: 1 });
    });

    it('announces a user leaving only after their last connection leaves', () => {
        const relay = new Relay(1);
        const a = client(relay, 1);
        const b = client(relay, 1);
        const c = client(relay, 2);
        for (const peer of [a, b, c]) relay.receive(peer.port, join());
        c.messages.length = 0;
        relay.receive(a.port, { t: 'room:leave', name: 'project-1' });
        expect(c.messages).to.deep.equal([]);
        relay.disconnect(b.port);
        expect(c.messages).to.deep.equal([{ t: 'room:leave', name: 'project-1', userId: 1 }]);
        relay.receive(b.port, { t: 'room:msg', name: 'project-1', msg: 'closed' });
        expect(c.messages).to.have.length(1);
    });

    it('rejects unauthorized projects, non-members and duplicate joins', () => {
        const relay = new Relay(1);
        const a = client(relay, 1);
        relay.receive(a.port, join('project-2', 2));
        relay.receive(a.port, { t: 'room:msg', name: 'project-1', msg: 'denied' });
        relay.receive(a.port, { t: 'room:leave', name: 'project-1' });
        expect(a.messages.slice(1)).to.deep.equal(Array(3).fill({ error: 'Invalid room' }));
        relay.receive(a.port, join());
        relay.receive(a.port, join());
        expect(a.messages.at(-1)).to.deep.equal({ error: 'Client already joined room project-1' });
    });

    it('rejects malformed messages and keeps the connection usable', () => {
        const relay = new Relay(1);
        const a = client(relay, 1);
        for (const data of [null, false, 'bad', {}, { t: 'room:join' }, { t: 'room:join', name: 'project-1' }]) {
            relay.receive(a.port, data);
            expect(a.messages.at(-1)).to.have.property('error');
        }
        relay.receive(a.port, join());
        for (const msg of [null, undefined, '']) {
            relay.receive(a.port, { t: 'room:msg', name: 'project-1', msg });
            expect(a.messages.at(-1)).to.deep.equal({ error: 'Missing msg' });
        }
        relay.receive(a.port, 'ping');
        expect(a.messages.at(-1)).to.equal('pong');
    });

    it('removes empty rooms and supports a fresh connection', () => {
        const relay = new Relay(1);
        const a = client(relay, 1);
        relay.receive(a.port, join());
        relay.disconnect(a.port);
        const b = client(relay, 2);
        relay.receive(b.port, join());
        expect(b.messages.at(-1)).to.deep.equal({ t: 'room:join', name: 'project-1', userId: 2, users: [2] });
    });
});
