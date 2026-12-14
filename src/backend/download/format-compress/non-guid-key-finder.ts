import { addToCountMap, isGuidStr, SINGLE_VECTOR_KEY, TRIPLE_VECTOR_KEY } from './format-utils';

// tree-remap handler that counts non-guid, non-special keys into keyToCount
export const nonGuidKeyFinder = () => {
    const keyToCount: Record<string, number> = {};

    return {
        keyToCount,
        handleTreeKey: (k: string) => {
            if (!isGuidStr(k) && k !== SINGLE_VECTOR_KEY && k !== TRIPLE_VECTOR_KEY) addToCountMap(keyToCount, k);
            return k;
        }
    };
};
