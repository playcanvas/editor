import { runBasisu } from './basisu';
import { downloadJob } from './download/job';
import { decodeExr } from './exr';
import { runFact } from './fact';
import { decodeHdr } from './hdr';
import { createPool } from './job-pool';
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
    thumbnails: renderThumbnails,
    download: downloadJob
};

type Jobs = typeof JOBS;

const pool = createPool();

/**
 * Adds a job worker a page handed over.
 *
 * @param p - Its port.
 * @param index - Its place in the pool.
 */
export const useJobPort = (p: MessagePort, index: number) => pool.add(p, index);

/**
 * Runs a heavy step on the least busy job worker, or in place before any page has handed one over.
 *
 * @param name - The step.
 * @param args - Its arguments, copied to the job worker.
 * @returns Its result.
 */
export const job = <K extends keyof Jobs>(name: K, ...args: Parameters<Jobs[K]>) =>
    (pool.run(name, args) ??
        Promise.resolve().then(() => (JOBS[name] as (...a: unknown[]) => unknown)(...args))) as Promise<
        Awaited<ReturnType<Jobs[K]>>
    >;
