import { arrayToIndexMap, flattenArs, sortCountMap } from './format-utils';
import { locationReplacer } from './location-replacer';
import { singleVectorFinder } from './single-vector-finder';
import { treeRemap } from './tree-remap';
import type { Obj } from './tree-remap';
import { tripleVectorFinder } from './triple-vector-finder';

const FLAT_VECTOR_MULTIPLIER = 3;
const MIN_COUNT_FOR_TRIPLES = 5;

// build the shared single/triple location-vector tables for a scene and rewrite
// each entity's location fields to indices into them. returns the remapped
// entities plus the flattened vector tables (locationData).
export const locationHandler = (orig: Obj) => {
    // singles: every location vector, indexed by frequency
    const singleFinder = singleVectorFinder();
    treeRemap(orig, singleFinder);
    const vStrs = sortCountMap(singleFinder.keyToCount, true);
    const singleToIndex = arrayToIndexMap(vStrs, FLAT_VECTOR_MULTIPLIER);
    const singleVecs = flattenArs(vStrs.map((s) => JSON.parse(s)));

    // triples: only position/rotation/scale triples seen often enough to be worth a table entry
    const tripleFinder = tripleVectorFinder();
    treeRemap(orig, tripleFinder);
    const frequentTriples = sortCountMap(tripleFinder.keyToCount, true).filter(
        (k) => tripleFinder.keyToCount[k] >= MIN_COUNT_FOR_TRIPLES
    );

    const tripleSingles: number[][] = [];
    const tripleToIndex: Record<string, number> = {};
    frequentTriples.forEach((v3Str) => {
        tripleSingles.push(JSON.parse(v3Str).map((v: unknown) => singleToIndex[JSON.stringify(v)]));
        tripleToIndex[v3Str] = (tripleSingles.length - 1) * FLAT_VECTOR_MULTIPLIER;
    });
    const tripleVecs = flattenArs(tripleSingles);

    const remapped = treeRemap(orig, locationReplacer(tripleToIndex, singleToIndex)) as Obj;

    return { remapped, locationData: { singleVecs, tripleVecs } };
};
