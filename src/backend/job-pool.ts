type Reply = { id: number; result?: unknown; error?: string };

type Worker = { port: MessagePort; busy: number; replaced: boolean };

/**
 * Dispatches jobs over the job workers' ports, to whichever has the fewest jobs in flight. Every
 * page hands over the same pool, so new jobs go to the latest port per index: the same job worker,
 * or a new one if the first has died. An earlier port settles the jobs already sent to it, then closes.
 *
 * @returns The pool.
 */
export const createPool = () => {
    const ports = new Map<number, Worker>();
    const pending = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void; worker: Worker }>();
    let next = 0;

    return {
        add: (port: MessagePort, index: number) => {
            const old = ports.get(index);
            if (old) {
                old.replaced = true;
                if (!old.busy) {
                    old.port.close();
                }
            }
            const worker = { port, busy: 0, replaced: false };
            ports.set(index, worker);
            port.onmessage = ({ data: { id, result, error } }: MessageEvent<Reply>) => {
                const job = pending.get(id);
                pending.delete(id);
                if (!--job.worker.busy && job.worker.replaced) {
                    job.worker.port.close();
                }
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
