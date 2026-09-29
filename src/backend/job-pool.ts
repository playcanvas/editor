type Reply = { id: number; result?: unknown; error?: string };

/**
 * Dispatches jobs over the job workers' ports, to whichever has the fewest jobs in flight. Every
 * page hands over the same pool, so the first port per index is kept.
 *
 * @returns The pool.
 */
export const createPool = () => {
    const ports = new Map<number, { port: MessagePort; busy: number }>();
    const pending = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void; worker: { busy: number } }>();
    let next = 0;

    return {
        add: (port: MessagePort, index: number) => {
            if (ports.has(index)) {
                port.close();
                return;
            }
            const worker = { port, busy: 0 };
            ports.set(index, worker);
            port.onmessage = ({ data: { id, result, error } }: MessageEvent<Reply>) => {
                const job = pending.get(id);
                pending.delete(id);
                job.worker.busy--;
                if (error === undefined) {
                    job.resolve(result);
                } else {
                    job.reject(new Error(error));
                }
            };
        },
        run: (name: string, args: unknown[]) => {
            if (!ports.size) {
                return null;
            }
            const worker = [...ports.values()].reduce((a, b) => (b.busy < a.busy ? b : a));
            const id = ++next;
            worker.busy++;
            return new Promise<unknown>((resolve, reject) => {
                pending.set(id, { resolve, reject, worker });
                worker.port.postMessage({ id, name, args });
            });
        }
    };
};
