import { addToCountMap, tripleVStr } from './format-utils';
import type { Obj } from './tree-remap';

// tree-remap handler that counts triple location vectors into keyToCount
export const tripleVectorFinder = () => {
    const keyToCount: Record<string, number> = {};

    return {
        keyToCount,
        handleTreeMap: (h: { node: Obj; path: string[] }) => {
            const s = tripleVStr(h);
            if (s) addToCountMap(keyToCount, s);
        }
    };
};
