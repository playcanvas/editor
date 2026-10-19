import { addToCountMap, singleVStrs } from './format-utils';
import type { Obj } from './tree-remap';

// tree-remap handler that counts single location vectors into keyToCount
export const singleVectorFinder = () => {
    const keyToCount: Record<string, number> = {};

    return {
        keyToCount,
        handleTreeMap: (h: { node: Obj; path: string[] }) => {
            (singleVStrs(h) || []).forEach((s) => addToCountMap(keyToCount, s));
        }
    };
};
