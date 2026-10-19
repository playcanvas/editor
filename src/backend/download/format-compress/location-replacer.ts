import { rmLocationFields, singleVStrs, SINGLE_VECTOR_KEY, TRIPLE_VECTOR_KEY, tripleVStr } from './format-utils';
import type { Obj } from './tree-remap';

// tree-remap handler that replaces a node's location fields with indices into the
// shared single/triple vector tables, preferring a triple match over singles
export const locationReplacer = (tripleToIndex: Record<string, number>, singleToIndex: Record<string, number>) => ({
    handleTreeMap: (h: { node: Obj; path: string[] }) => {
        let hasLocs = false;

        const triple = tripleVStr(h);
        if (triple && tripleToIndex[triple] !== undefined) {
            h.node[TRIPLE_VECTOR_KEY] = tripleToIndex[triple];
            hasLocs = true;
        } else {
            const singles = singleVStrs(h);
            if (singles) {
                h.node[SINGLE_VECTOR_KEY] = singles.map((s) => singleToIndex[s]);
                hasLocs = true;
            }
        }

        if (hasLocs) rmLocationFields(h.node);
    }
});
