import { addToCountMap, isGuidStr } from './format-utils';

// tree-remap handler that counts guid occurrences (keys and leaves) into keyToCount
export const guidFinder = () => {
    const keyToCount: Record<string, number> = {};

    const add = (s: unknown) => {
        if (isGuidStr(s)) addToCountMap(keyToCount, s as string);
        return s;
    };

    return { keyToCount, handleTreeKey: add as (k: string) => string, handleTreeLeaf: add };
};
