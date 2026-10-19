// tree-remap handler that swaps non-guid keys for their remapped ones
export const keyRemapper = (srcToDst: Record<string, string>) => ({
    // guids are remapped later
    handleTreeKey: (k: string) => srcToDst[k] || k,
    handleTreeLeaf: (v: unknown) => v
});
