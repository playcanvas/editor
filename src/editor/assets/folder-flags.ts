/**
 * The per-asset flags a folder can set on everything it contains.
 */
export type FolderFlag = 'exclude' | 'preload';

export const FOLDER_FLAGS: readonly FolderFlag[] = ['exclude', 'preload'];

type AssetLike = {
    get(path: string): unknown;
};

/**
 * Collects every asset nested anywhere under the given folders, subfolders included, that
 * `accepts` lets through. An asset's `path` lists all of its ancestor folders, so one pass over
 * the asset list is enough, and an asset under two selected folders is only collected once.
 *
 * @param folders - The folders whose contents to collect.
 * @param assets - Every asset in the project.
 * @param accepts - Whether an asset under the folders takes the flag.
 * @returns The accepted assets, in the order of `assets`.
 */
export const collectFolderTargets = <T extends AssetLike>(
    folders: readonly T[],
    assets: Iterable<T>,
    accepts: (asset: T) => boolean
): T[] => {
    const ids = new Set(folders.map((folder) => String(folder.get('id'))));
    const targets: T[] = [];
    if (!ids.size) {
        return targets;
    }

    for (const asset of assets) {
        const path = asset.get('path');
        if (!Array.isArray(path) || !path.some((id) => ids.has(String(id)))) {
            continue;
        }
        if (accepts(asset)) {
            targets.push(asset);
        }
    }
    return targets;
};

/**
 * Plans a bulk write of a flag: the assets whose value differs from `value`, with the value each
 * had before, so an undo puts back exactly what was there (including an unset flag).
 *
 * @param targets - The assets the flag is written to.
 * @param flag - The flag to write.
 * @param value - The value to write.
 * @returns The id and previous value of each asset that changes.
 */
export const planFlagChanges = <T extends AssetLike>(
    targets: readonly T[],
    flag: FolderFlag,
    value: boolean
): { id: number; previous: unknown }[] => {
    return targets
        .filter((asset) => !!asset.get(flag) !== value)
        .map((asset) => ({ id: asset.get('id') as number, previous: asset.get(flag) }));
};
