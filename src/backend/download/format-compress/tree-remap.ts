export type Obj = Record<string, unknown>;

/**
 * What treeRemap calls per node; a missing method leaves the value untouched.
 */
export type Handler = {
    handleTreeMap?: (h: { node: Obj; path: string[] }) => unknown;
    handleTreeKey?: (k: string) => string;
    handleTreeLeaf?: (v: unknown) => unknown;
};

const ARRAY_PATH_PREF = '__ar_';

/**
 * Copies a scene by traversal, calling the handler with each node.
 *
 * @param node - The node to copy.
 * @param handler - The node, key and leaf visitor.
 * @param path - The keys down to the node.
 * @returns The copy.
 */
export const treeRemap = (node: unknown, handler: Handler, path: string[] = []): unknown => {
    const recurse = (elt: unknown, part: string) => treeRemap(elt, handler, path.concat([part]));

    if (typeof node === 'object' && node !== null && !Array.isArray(node)) {
        const map = node as Obj;
        handler.handleTreeMap?.({ node: map, path });

        const result: Obj = {};
        Object.keys(map).forEach((key) => {
            result[handler.handleTreeKey ? handler.handleTreeKey(key) : key] = recurse(map[key], key);
        });
        return result;
    }

    if (Array.isArray(node)) {
        return node.map((elt, ind) => recurse(elt, ARRAY_PATH_PREF + ind));
    }

    return handler.handleTreeLeaf ? handler.handleTreeLeaf(node) : node;
};
