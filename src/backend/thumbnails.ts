import type { FloatImage } from './hdr';
import { tonemap } from './rgbm';

// the thumbnail sizes the hosted `texture-thumbnails` job renders, named as the editor requests them
const THUMB_SIZES = { xlarge: 512, large: 256, medium: 128, small: 64 };

/**
 * Renders a texture's thumbnails the way the hosted `texture-thumbnails` job does: squashed to each
 * square size, rgbm decoded, as quality 75 jpegs, whose encoder flattens alpha onto black as the
 * job does. Runs on the job worker.
 *
 * @param stored - The texture file.
 * @param rgbm - Whether the file is rgbm encoded.
 * @param float - The float source an rgbm target was made from, which the job tonemaps instead.
 * @param sizes - The square sizes, by name.
 * @returns The jpeg bytes by size name, or undefined for a file the browser can't decode.
 */
export const renderThumbnails = async (
    stored: { bytes: ArrayBuffer; type: string },
    rgbm: boolean,
    float?: FloatImage,
    sizes: Record<string, number> = THUMB_SIZES
) => {
    let bmp: ImageBitmap | OffscreenCanvas;
    if (float) {
        const { width, height } = float;
        bmp = new OffscreenCanvas(width, height);
        bmp.getContext('2d').putImageData(new ImageData(tonemap(float), width, height), 0, 0);
    } else {
        bmp = await createImageBitmap(new Blob([stored.bytes], { type: stored.type })).catch(() => undefined);
        if (!bmp) {
            return undefined;
        }
    }

    const out: Record<string, ArrayBuffer> = {};
    for (const [name, size] of Object.entries(sizes)) {
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bmp, 0, 0, size, size);

        if (!float && rgbm) {
            const img = ctx.getImageData(0, 0, size, size);
            const px = img.data;
            for (let i = 0; i < px.length; i += 4) {
                const a = px[i + 3] / 255;
                for (let c = i; c < i + 3; c++) {
                    px[c] = Math.min(1, Math.pow(Math.pow((px[c] / 255) * 8 * a, 2), 1 / 2.2)) * 255;
                }
                px[i + 3] = 255;
            }
            ctx.putImageData(img, 0, 0);
        }

        out[name] = await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer();
    }
    if (bmp instanceof ImageBitmap) {
        bmp.close();
    }
    return out;
};
