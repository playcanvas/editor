import { truncateNumber } from './format-utils';

// tree-remap handler that truncates numeric leaves
export const numberRemapper = () => ({
    handleTreeKey: (k: string) => k,
    handleTreeLeaf: (v: unknown) => (typeof v === 'number' ? truncateNumber(v) : v)
});
