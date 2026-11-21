import type { Obj } from './tree-remap';

const DIGITS_AFTER_DOT = 5;

const LOCATION_FIELDS = ['position', 'rotation', 'scale'];

export const SINGLE_VECTOR_KEY = '___1';
export const TRIPLE_VECTOR_KEY = '___2';

// printable ascii minus ", \ bc they need to be escaped in json
const KEY_CHARS = " !#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~";

type Hit = { node: Obj; path: string[] };

// a plain object, as hosted's: a key like `constructor` reads as known
let knownGuids: Obj = {};
const state = { guidCount: 0 };

const keyCode = (i: number) => KEY_CHARS.charCodeAt(i);

/**
 * Resets the known guids and the guid key counter, as hosted does once per export.
 */
export const sceneCompressInit = () => {
    knownGuids = {};
    state.guidCount = KEY_CHARS.length ** 2;
};

export const isGuidStr = (s: unknown) => typeof s === 'string' && !!knownGuids[s];

export const addToCountMap = (h: Record<string, number>, k: string) => {
    h[k] = (h[k] || 0) + 1;
};

export const sortCountMap = (h: Record<string, number>, isDesc?: boolean) => {
    const sign = isDesc ? -1 : 1;
    return Object.keys(h).sort((a, b) => sign * (h[a] - h[b]));
};

const intToRemappedKey = (n: number) => {
    const base = KEY_CHARS.length;
    let res = '';

    while (!res || n) {
        res = KEY_CHARS[n % base] + res;
        n = Math.floor(n / base);
    }

    return res;
};

/**
 * The next short key from a counter field, which it advances.
 *
 * @param obj - The counter holder.
 * @param field - The counter field.
 * @returns The key.
 */
export const nextKeyFromCount = <K extends string>(obj: Record<K, number>, field: K) => intToRemappedKey(obj[field]++);

export const nextGuidKey = () => nextKeyFromCount(state, 'guidCount');

export const addGuidsToKnown = (ents: Obj) => {
    for (const k in ents) {
        knownGuids[k] = 1;
    }
};

export const truncateNumber = (n: number) => Number.parseFloat(n.toFixed(DIGITS_AFTER_DOT));

const getLocVectors = (h: Hit) =>
    h.path.length === 1 &&
    isGuidStr(h.path[0]) &&
    LOCATION_FIELDS.every((f) => h.node[f] !== undefined) &&
    LOCATION_FIELDS.map((f) => h.node[f]);

export const singleVStrs = (h: Hit) => {
    const a = getLocVectors(h);
    return a && a.map((v) => JSON.stringify(v));
};

export const tripleVStr = (h: Hit) => {
    const a = getLocVectors(h);
    return a && JSON.stringify(a);
};

export const rmLocationFields = (h: Obj) => LOCATION_FIELDS.forEach((f) => delete h[f]);

export const arrayToIndexMap = (a: string[], multiplier: number) => {
    const h: Record<string, number> = {};
    a.forEach((s, ind) => {
        h[s] = ind * multiplier;
    });
    return h;
};

export const flattenArs = (ars: unknown[][]) => {
    const res: unknown[] = [];
    ars.forEach((a) => res.push(...a));
    return res;
};

const keyToInd = (s: string, base: number, firstCode: number) => {
    let res = 0;
    for (let i = 0; i < s.length; i++) {
        res = res * base + (s.charCodeAt(i) - firstCode);
    }
    return res;
};

/**
 * The field-key table the client reads back: each original key at its short key's index.
 *
 * @param h - The original to short key map.
 * @returns The first code, the code base and the key array.
 */
export const prepFieldMapData = (h: Record<string, string>) => {
    const fieldFirstCode = keyCode(0);
    const fieldCodeBase = keyCode(KEY_CHARS.length - 1) + 1 - fieldFirstCode;

    const inverted: Record<string, string> = {};
    Object.keys(h).forEach((k) => {
        inverted[h[k]] = k;
    });

    const keys = Object.keys(inverted);
    const fieldArray: string[] | number[] = new Array(keys.length).fill(1);
    keys.forEach((k) => {
        (fieldArray as (string | number)[])[keyToInd(k, fieldCodeBase, fieldFirstCode)] = inverted[k];
    });

    return { fieldFirstCode, fieldCodeBase, fieldArray };
};
