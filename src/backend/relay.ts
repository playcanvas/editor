import type { RelayRequest, RelayResponse } from '../common/relay-protocol';

type Port = { postMessage: (data: string) => void };
type Client = { port: Port; user: number };

/**
 * In-memory implementation of the hosted relay room protocol.
 */
export class Relay {
    #project: number;

    #clients = new Map<Port, Client>();

    #rooms = new Map<string, Set<Client>>();

    /** @param project - The project available in this standalone session. */
    constructor(project: number) {
        this.#project = project;
    }

    /**
     * @param port - The client's transport.
     * @param user - The identity assigned by the backend.
     */
    connect(port: Port, user: number) {
        if (this.#clients.has(port)) {
            return;
        }
        this.#clients.set(port, { port, user });
        this.#send(port, { t: 'welcome', userId: user });
    }

    /**
     * @param port - The sender's transport.
     * @param data - The decoded client message.
     */
    receive(port: Port, data: unknown) {
        const client = this.#clients.get(port);
        if (!client) {
            return;
        }
        if (data === 'ping') {
            port.postMessage('pong');
            return;
        }
        if (!data || typeof data !== 'object') {
            this.#send(port, { error: 'Invalid message' });
            return;
        }

        const msg = data as Exclude<RelayRequest, string>;
        if (!['room:join', 'room:leave', 'room:msg'].includes(msg.t)) {
            this.#send(port, { error: 'Invalid message' });
            return;
        }
        if (typeof msg.name !== 'string' || !msg.name) {
            this.#send(port, { error: 'Missing room name' });
            return;
        }

        let room = this.#rooms.get(msg.name);
        if (msg.t === 'room:join') {
            if (
                msg.authentication?.type !== 'project' ||
                !['number', 'string'].includes(typeof msg.authentication.id) ||
                Number(msg.authentication.id) !== this.#project
            ) {
                this.#send(port, { error: 'Invalid room' });
                return;
            }
            if (room?.has(client)) {
                this.#send(port, { error: `Client already joined room ${msg.name}` });
                return;
            }

            if (!room) {
                room = new Set();
                this.#rooms.set(msg.name, room);
            }
            const joined = [...room].some((other) => other.user === client.user);
            room.add(client);
            this.#send(port, {
                t: 'room:join',
                name: msg.name,
                userId: client.user,
                users: [...room].map((other) => other.user)
            });
            if (!joined) {
                for (const other of room) {
                    if (other.user !== client.user) {
                        this.#send(other.port, { t: 'room:join', name: msg.name, userId: client.user });
                    }
                }
            }
            return;
        }

        if (!room?.has(client)) {
            this.#send(port, { error: 'Invalid room' });
            return;
        }
        if (msg.t === 'room:leave') {
            this.#leave(client, msg.name, room);
            return;
        }
        if (msg.msg === null || msg.msg === undefined || msg.msg === '') {
            this.#send(port, { error: 'Missing msg' });
            return;
        }
        for (const other of room) {
            if (!msg.to || other === client || other.user === msg.to) {
                this.#send(other.port, {
                    t: msg.to ? 'room:dm' : 'room:msg',
                    name: msg.name,
                    msg: msg.msg,
                    from: client.user
                });
            }
        }
    }

    /** @param port - The transport being closed. */
    disconnect(port: Port) {
        const client = this.#clients.get(port);
        if (!client) {
            return;
        }
        for (const [name, room] of this.#rooms) {
            if (room.has(client)) {
                this.#leave(client, name, room);
            }
        }
        this.#clients.delete(port);
    }

    #leave(client: Client, name: string, room: Set<Client>) {
        room.delete(client);
        const msg = { t: 'room:leave', name, userId: client.user } as const;
        this.#send(client.port, msg);
        if (![...room].some((other) => other.user === client.user)) {
            for (const other of room) {
                this.#send(other.port, msg);
            }
        }
        if (!room.size) {
            this.#rooms.delete(name);
        }
    }

    #send(port: Port, msg: RelayResponse) {
        port.postMessage(JSON.stringify(msg));
    }
}
