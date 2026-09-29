import { runBasisu } from './basisu';
import { decodeExr } from './exr';
import { runFact } from './fact';
import { decodeHdr } from './hdr';
import { rgbmPng } from './rgbm';
import { renderThumbnails } from './thumbnails';
import { decodeTif } from './tif';

/**
 * The cpu-heavy steps of the asset jobs. The backend hands them to the job worker, a second
 * SharedWorker, so its own thread keeps answering requests while one runs; a SharedWorker can't
 * start a worker itself, so each page starts the job worker and passes its port over.
 */
export const JOBS = {
    basisu: runBasisu,
    fact: runFact,
    tif: decodeTif,
    hdr: decodeHdr,
    exr: decodeExr,
    rgbm: rgbmPng,
    thumbnails: renderThumbnails
};

type Jobs = typeof JOBS;

type Reply = { id: number; result?: unknown; error?: string };

let port: MessagePort | null = null;

let next = 0;

const pending = new Map<number, [(result: unknown) => void, (err: Error) => void]>();

/**
 * Sends jobs to the job worker behind a page's port. The first port is kept: every page's port
 * leads to the same job worker, which lives as long as any page does.
 *
 * @param p - The job worker port a page handed over.
 */
export const useJobPort = (p: MessagePort) => {
    if (port) {
        p.close();
        return;
    }
    port = p;
    port.onmessage = ({ data: { id, result, error } }: MessageEvent<Reply>) => {
        const [resolve, reject] = pending.get(id);
        pending.delete(id);
        if (error === undefined) {
            resolve(result);
        } else {
            reject(new Error(error));
        }
    };
};

/**
 * Runs a heavy step on the job worker, or in place before any page has handed one over.
 *
 * @param name - The step.
 * @param args - Its arguments, copied to the job worker.
 * @returns Its result.
 */
export const job = <K extends keyof Jobs>(name: K, ...args: Parameters<Jobs[K]>) =>
    new Promise<Awaited<ReturnType<Jobs[K]>>>((resolve, reject) => {
        if (!port) {
            Promise.resolve()
                .then(() => (JOBS[name] as (...a: unknown[]) => unknown)(...args))
                .then(resolve as (r: unknown) => void, reject);
            return;
        }
        const id = ++next;
        pending.set(id, [resolve as (r: unknown) => void, reject]);
        port.postMessage({ id, name, args });
    });
