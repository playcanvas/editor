import { AnimStateGraph } from 'playcanvas';
import type { AnimComponent, Asset, Entity } from 'playcanvas';

type PreviousGraphValue = number | { stateGraphAsset?: number } | null | undefined;

// Engine 2.24 rebuilds live components on data changes but leaves the cached
// graph stale. Replace the resource without emitting a second change event.
export function refreshAnimStateGraph(asset: Asset, field: string) {
    if (asset.type === 'animstategraph' && field === 'data' && asset.resource) {
        // The constructor normalizes transition IDs in place.
        asset.resources[0] = new AnimStateGraph(structuredClone(asset.data));
    }
}

// The engine setter registers an anonymous load callback. Only pass it loaded
// assets so a late completion cannot overwrite a more recent assignment.
const pendingGraphs = new WeakMap<AnimComponent, () => void>();

// Editing clears the engine ID, so track the actual asset until it is detached.
const activeGraphs = new WeakMap<AnimComponent, () => void>();

function clearGraphKeepingAssignments(anim: AnimComponent) {
    const assignments = anim.animationAssets;
    anim.stateGraphAsset = null;
    anim.animationAssets = assignments;
}

export function assignAnimGraph(anim: AnimComponent, id: number | null, render: () => void, masks?: unknown) {
    pendingGraphs.get(anim)?.();
    const assets = anim.system.app.assets;
    const asset = id ? assets.get(id) : undefined;
    if (asset?.resource && anim.stateGraphAsset === id) return;
    activeGraphs.get(anim)?.();
    if (!id) {
        anim.stateGraphAsset = null;
        return;
    }
    function attach(graph: Asset) {
        anim.stateGraphAsset = graph.id;
        const detach = () => {
            graph.off('change', anim._onStateGraphAssetChangeEvent, anim);
            remove.off();
            destroy.off();
            activeGraphs.delete(anim);
        };
        const destroy = anim.entity.once('destroy', detach);
        const remove = graph.once('remove', () => {
            detach();
            // The engine looks up the old asset by ID during component removal.
            clearGraphKeepingAssignments(anim);
            render();
        });
        activeGraphs.set(anim, detach);
        // The engine normally applies masks during component initialization.
        // Our deferred graph assignment creates the layers after that step.
        for (const [index, entry] of Object.entries(masks ?? {})) {
            const layer = anim.layers[Number(index)];
            const mask = (entry as { mask?: Record<string, unknown> } | undefined)?.mask;
            if (layer && mask) {
                layer.mask = Object.fromEntries(Object.entries(mask).map(([path, value]) => [decodeURI(path), value]));
            }
        }
    }
    // The engine dereferences the previous asset when assigning a loaded graph.
    // Clear a stale ID first, and also clear while waiting so A -> pending B -> A
    // cannot hit the engine's same-ID early return after A's listener was detached.
    const previous = anim.stateGraphAsset;
    if ((previous && !assets.get(previous)) || (!asset?.resource && (previous || anim.layers.length))) {
        clearGraphKeepingAssignments(anim);
    }
    if (asset?.resource) return attach(asset);
    if (!asset) return;

    const cancel = () => {
        if (pendingGraphs.get(anim) !== cancel) return;
        for (const handle of handles) handle.off();
        pendingGraphs.delete(anim);
    };
    const handles = [
        asset.once('load', () => {
            if (pendingGraphs.get(anim) !== cancel) return;
            cancel();
            if (anim.entity.anim !== anim || assets.get(id) !== asset || !asset.resource) return;
            attach(asset);
            render();
        }),
        asset.once('error', cancel),
        asset.once('remove', cancel),
        anim.entity.once('destroy', cancel)
    ];
    pendingGraphs.set(anim, cancel);
    try {
        assets.load(asset);
    } catch (error) {
        cancel();
        throw error;
    }
}

export function addViewportAnim(
    entity: Entity,
    data: Record<string, unknown>,
    render = () => editor.call('viewport:render')
) {
    const { stateGraphAsset, masks, ...rest } = data;
    entity.addComponent('anim', typeof stateGraphAsset === 'number' ? rest : data);
    if (typeof stateGraphAsset === 'number') {
        assignAnimGraph(entity.anim!, stateGraphAsset, render, masks);
    }
}

// Use the old scene value: after editing a graph the engine ID can be null.
// Observer events may replace either the reference or the entire component.
export function detachPreviousGraph(
    anim: AnimComponent | undefined,
    property: string | undefined,
    previous: PreviousGraphValue,
    currentId?: number | null
) {
    if (!anim || (property && property !== 'stateGraphAsset')) return;
    pendingGraphs.get(anim)?.();
    const id = typeof previous === 'number' ? previous : previous?.stateGraphAsset;
    if (!id || id !== currentId) activeGraphs.get(anim)?.();
}

export function unsetAnimGraph(
    anim: AnimComponent | undefined,
    property: string | undefined,
    previous: PreviousGraphValue
) {
    detachPreviousGraph(anim, property, previous);
    // Let the regular component binding handle removal of the entire component.
    if (!anim || property !== 'stateGraphAsset') return false;
    anim.stateGraphAsset = null;
    return true;
}
