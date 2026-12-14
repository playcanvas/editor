import { replaceGuidKeyVals, replaceNonGuidKeys, truncateAllNumbers } from './format-actions';
import { addGuidsToKnown, prepFieldMapData } from './format-utils';
import { locationHandler } from './location-handler';
import type { Obj } from './tree-remap';

const COMPRESSED_DATA_FIELD = 'compressedFormat';

/**
 * Compresses a scene by truncating numbers, simplifying location representations and replacing
 * guids and field names with much shorter ones. Call `sceneCompressInit` once per export first.
 *
 * @param orig - The scene, which gets the compressed entities and a `compressedFormat` block.
 * @returns The same scene.
 */
export const formatCompress = (orig: Obj) => {
    addGuidsToKnown(orig.entities as Obj);

    const locs = locationHandler(truncateAllNumbers(orig.entities as Obj));
    const fields = replaceNonGuidKeys(locs.remapped);

    orig[COMPRESSED_DATA_FIELD] = { ...prepFieldMapData(fields.srcToDst), ...locs.locationData };
    orig.entities = replaceGuidKeyVals(fields.remapped).remapped;

    return orig;
};
