import { API_PATH } from '../common/base-href';
import { LOAD_SCRIPT_AFTER_ENGINE, LOAD_SCRIPT_BEFORE_ENGINE } from '../core/constants';
import type { LaunchConfig } from '../editor-api';

/**
 * An asset as `GET /api/assets/:id` renders it, reduced to what launch reads.
 */
export type LaunchAsset = {
    id: number;
    type: string;
    preload?: boolean;
    exclude?: boolean;
    data?: Record<string, unknown> | null;
    file?: { filename: string; hash?: string } | null;
};

type ScriptSettings = Partial<
    Pick<LaunchConfig['project']['settings'], 'useLegacyScripts' | 'externalScripts' | 'scripts'>
>;

/**
 * An asset file's launch url. Files resolve by id, so the folder path hosted puts in the url is
 * left out.
 *
 * @param a - The asset.
 * @param branchId - The branch the url names.
 * @returns The url, or an empty string for an asset without a file.
 */
export const fileUrl = (a: LaunchAsset | undefined, branchId: string) =>
    a?.file
        ? `${API_PATH}assets/files/${encodeURIComponent(a.file.filename)}?id=${a.id}&branchId=${branchId}&t=${a.file.hash ?? ''}`
        : '';

/**
 * The launch page's wasm modules, built from the project's `wasm` assets as the hosted launch
 * controller does.
 *
 * @param assets - The project's assets.
 * @param branchId - The branch the file urls name.
 * @returns The modules, for `config.wasmModules`.
 */
export const wasmModules = (assets: LaunchAsset[], branchId: string) => {
    const byId = new Map(assets.map((a) => [a.id, a]));

    return assets.flatMap((a) => {
        const name = a.data?.moduleName as string | undefined;
        const glue = byId.get(Number(a.data?.glueScriptId));
        if (a.type !== 'wasm' || !a.file || !name || !glue?.file) {
            return [];
        }
        return [
            {
                moduleName: name,
                glueUrl: fileUrl(glue, branchId),
                wasmUrl: fileUrl(a, branchId),
                fallbackUrl: fileUrl(byId.get(Number(a.data?.fallbackScriptId)), branchId),
                preload: !!a.preload
            }
        ];
    });
};

/**
 * The scripts the launch page loads around the engine, listed as the hosted launch controller
 * does: the project's external scripts, then its before and after engine script assets in the
 * project's script order.
 *
 * @param assets - The project's assets.
 * @param settings - The project settings.
 * @param branchId - The branch the file urls name.
 * @returns The scripts, for `config.url.scriptsBeforeEngine` and `config.url.scriptsAfterEngine`.
 */
export const engineScripts = (assets: LaunchAsset[], settings: ScriptSettings, branchId: string) => {
    const before: { url: string }[] = [];
    const after: { url: string }[] = [];
    if (settings.useLegacyScripts) {
        return { before, after };
    }

    before.push(...(settings.externalScripts ?? []).filter(Boolean).map((url) => ({ url })));

    const order = (a: LaunchAsset) => settings.scripts?.indexOf(a.id) ?? -1;
    assets
        .filter((a) => a.type === 'script' && a.data && a.file?.filename && !a.exclude)
        .sort((a, b) => order(a) - order(b))
        .forEach((a) => {
            if (a.data?.loadingType === LOAD_SCRIPT_BEFORE_ENGINE) {
                before.push({ url: fileUrl(a, branchId) });
            } else if (a.data?.loadingType === LOAD_SCRIPT_AFTER_ENGINE) {
                after.push({ url: fileUrl(a, branchId) });
            }
        });

    return { before, after };
};
