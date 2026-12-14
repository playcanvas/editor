import { JOBS } from './jobs';

type Request = { id: number; name: keyof typeof JOBS; args: unknown[] };

/**
 * Collects the buffers a result holds, so they move to the backend instead of being copied.
 *
 * @param value - The result.
 * @param out - The buffers found so far.
 * @returns The buffers.
 */
const buffers = (value: unknown, out = new Set<ArrayBuffer>()) => {
    if (ArrayBuffer.isView(value)) {
        out.add(value.buffer as ArrayBuffer);
    } else if (value instanceof ArrayBuffer) {
        out.add(value);
    } else if (value instanceof Map) {
        value.forEach((v) => buffers(v, out));
    } else if (value && typeof value === 'object') {
        Object.values(value).forEach((v) => buffers(v, out));
    }
    return out;
};

// one port per page, all from the backend; jobs run one at a time on this thread
(self as unknown as SharedWorkerGlobalScope).onconnect = (e) => {
    const [port] = e.ports;
    port.onmessage = ({ data: { id, name, args } }: MessageEvent<Request>) => {
        Promise.resolve()
            .then(() => (JOBS[name] as (...a: unknown[]) => unknown)(...args))
            .then(
                (result) => port.postMessage({ id, result }, [...buffers(result)]),
                (err: unknown) => port.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
            );
    };
};
