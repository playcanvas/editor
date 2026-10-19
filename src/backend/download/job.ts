import { renderThumbnails } from '../thumbnails';

import { downloadZip } from './npm-project';
import { ExportError } from './types';
import type { ExportInput } from './types';

// the project thumbnails an export writes, by `ExportInput.thumbs` key
const PROJECT_THUMBS = { '180.jpg': 180, '360.jpg': 360, '540.jpg': 540, '720.jpg': 720 };

/**
 * The download job: renders the project thumbnails from its image, if any, then zips the npm + vite
 * download. An export error comes back as `error`, since only a message crosses from the job
 * worker; any other error still rejects. Runs on the job worker.
 *
 * @param input - The export input.
 * @param image - The project image.
 * @returns The zip, or the export error's message.
 */
export const downloadJob = async (input: ExportInput, image: Uint8Array | null) => {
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
};
