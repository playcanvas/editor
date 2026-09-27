/** An asset as `GET /api/assets/:id` renders it, reduced to what launch reads. */
export type LaunchAsset = {
    id: number;
    type: string;
    preload?: boolean;
    data?: Record<string, unknown> | null;
    file?: { filename: string; hash?: string } | null;
};

/**
 * The launch page's wasm modules, built from the project's `wasm` assets as the hosted launch
 * controller does. Files resolve by id, so the folder path hosted puts in the url is left out.
 *
 * @param assets - The project's assets.
 * @param branchId - The branch the file urls name.
 * @returns The modules, for `config.wasmModules`.
 */
export const wasmModules = (assets: LaunchAsset[], branchId: string) => {
    const byId = new Map(assets.map((a) => [a.id, a]));
    const url = (a?: LaunchAsset) =>
        a?.file
            ? `/api/assets/files/${encodeURIComponent(a.file.filename)}?id=${a.id}&branchId=${branchId}&t=${a.file.hash ?? ''}`
            : '';

    return assets.flatMap((a) => {
        const name = a.data?.moduleName as string | undefined;
        const glue = byId.get(Number(a.data?.glueScriptId));
        if (a.type !== 'wasm' || !a.file || !name || !glue?.file) {
            return [];
        }
        return [
            {
                moduleName: name,
                glueUrl: url(glue),
                wasmUrl: url(a),
                fallbackUrl: url(byId.get(Number(a.data?.fallbackScriptId))),
                preload: !!a.preload
            }
        ];
    });
};
