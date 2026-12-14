import { isGuidStr, nextGuidKey, nextKeyFromCount } from './format-utils';

// for each provided key generate a new, much shorter key using key counts: a
// local one ('fieldCount') for non-guid fields, a global one (in format-utils)
// for guids. returns a map from the original to new keys.
export const assignNewKeys = (keyAr: string[]) => {
    const keyToNew: Record<string, string> = {};
    const counter = { fieldCount: 0 };

    keyAr.forEach((oldKey) => {
        keyToNew[oldKey] = isGuidStr(oldKey) ? nextGuidKey() : nextKeyFromCount(counter, 'fieldCount');
    });

    return keyToNew;
};
