import { runBasisu } from './basisu';
import { downloadZip } from './download/npm-project';
import { ExportError } from './download/types';
import type { ExportInput } from './download/types';
import { decodeExr } from './exr';
import { runFact } from './fact';
import { decodeHdr } from './hdr';
import { createPool } from './job-pool';
import { rgbmPng } from './rgbm';
import { renderThumbnails } from './thumbnails';
import { decodeTif } from './tif';

// the project thumbnails an export writes, by `ExportInput.thumbs` key
const PROJECT_THUMBS = { '180.jpg': 180, '360.jpg': 360, '540.jpg': 540, '720.jpg': 720 };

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

    /**
     * Renders the project thumbnails from its image, if any, then zips the npm + vite download.
     * An export error comes back as `error`, since only a message crosses from the job worker.
     *
     * @param input - The export input.
     * @param image - The project image.
     * @returns The zip, or the export error's message.
     */
    download: async (input: ExportInput, image: Uint8Array | null) => {
        if (image) {
            const thumbs = await renderThumbnails(
                { bytes: image.slice().buffer, type: '' },
                false,
                undefined,
                PROJECT_THUMBS
            );
            input.thumbs = thumbs
                ? Object.fromEntries(Object.entries(thumbs).map(([k, v]) => [k, new Uint8Array(v)]))
                : null;
        }
        return downloadZip(input).then(
            (zip) => ({ zip }),
            (err: unknown) => (err instanceof ExportError ? { error: err.message } : Promise.reject(err))
        );
    }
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
