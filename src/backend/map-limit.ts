/**
 * Maps items through an async function with at most `n` calls in flight, so starting thousands of
 * them (each a blob, an image decode or a message) doesn't freeze the worker in one task.
 *
 * @param items - The items.
 * @param n - The most calls in flight at once.
 * @param fn - The async function.
 * @returns The results, in item order.
 */
export const mapLimit = <T, R>(items: T[], n: number, fn: (item: T, index: number) => Promise<R>) =>
    new Promise<R[]>((resolve, reject) => {
        const out: R[] = new Array(items.length);
        let next = 0;
        let done = 0;
        let failed = false;
        if (!items.length) {
            resolve(out);
            return;
        }
        const start = () => {
            const i = next++;
            fn(items[i], i).then(
                (r) => {
                    out[i] = r;
                    if (++done === items.length) {
                        resolve(out);
                    } else if (next < items.length && !failed) {
                        start();
                    }
                },
                (err: unknown) => {
                    failed = true;
                    reject(err);
                }
            );
        };
        for (let k = 0; k < Math.min(n, items.length); k++) {
            start();
        }
    });
