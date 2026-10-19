import { isGuidStr } from './format-utils';

// tree-remap handler that swaps guids (keys and leaves) for their remapped keys
export const guidRemapper = (srcToDst: Record<string, string>) => ({
    handleTreeKey: (k: string) => (isGuidStr(k) ? srcToDst[k] : k),
    handleTreeLeaf: (v: unknown) => (isGuidStr(v) ? srcToDst[v as string] : v)
});
