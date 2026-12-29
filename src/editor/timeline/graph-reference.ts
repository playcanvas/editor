// An unassigned graph in the scene must not fall back to stale viewport data.
export function graphReference(target?: { get(path: string): unknown } | null): number | null {
    const id = target?.get('components.anim.stateGraphAsset');
    return typeof id === 'number' ? id : null;
}
