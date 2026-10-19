import { assignNewKeys } from './assign-new-keys';
import { sortCountMap } from './format-utils';
import { guidFinder } from './guid-finder';
import { guidRemapper } from './guid-remapper';
import { keyRemapper } from './key-remapper';
import { nonGuidKeyFinder } from './non-guid-key-finder';
import { numberRemapper } from './number-remapper';
import { treeRemap } from './tree-remap';
import type { Handler, Obj } from './tree-remap';

const remapWithCount = (
    orig: Obj,
    finder: Handler & { keyToCount: Record<string, number> },
    remapper: (srcToDst: Record<string, string>) => Handler
) => {
    treeRemap(orig, finder);

    const srcToDst = assignNewKeys(sortCountMap(finder.keyToCount, true));

    return { remapped: treeRemap(orig, remapper(srcToDst)) as Obj, srcToDst };
};

/**
 * In a scene, replaces all non-guid object fields (keys) with much shorter ones. Do this before
 * replacing guids.
 *
 * @param orig - The original scene.
 * @returns The scene with all keys replaced, and the key map.
 */
export const replaceNonGuidKeys = (orig: Obj) => remapWithCount(orig, nonGuidKeyFinder(), keyRemapper);

/**
 * In a scene, replaces all guid object fields (keys) and leaves with much shorter ones.
 *
 * @param orig - The original scene.
 * @returns The scene with all guids replaced, and the key map.
 */
export const replaceGuidKeyVals = (orig: Obj) => remapWithCount(orig, guidFinder(), guidRemapper);

export const truncateAllNumbers = (orig: Obj) => treeRemap(orig, numberRemapper()) as Obj;
