/**
 * The lighting data a cubemap asset provides to a StandardMaterial.
 *
 * The engine's cubemap handler gives `resources` as 7 entries: the cubemap itself followed by the
 * prefiltered lighting, which is either an env atlas (one 2D texture at index 1) or the legacy six
 * prefiltered cubemaps (indices 1 to 6). StandardMaterial has no `prefilteredCubeMap*` properties;
 * it takes `envAtlas` or `prefilteredCubemaps`.
 */
export type CubemapLighting = {
    cubeMap: unknown;
    envAtlas?: unknown;
    prefilteredCubemaps?: unknown[];
};

/**
 * Works out which material properties a cubemap asset's resources fill, in the same way as the
 * engine's material handler.
 *
 * @param resources - The resources of a cubemap asset.
 * @returns The properties to set on a material.
 */
export const getCubemapLighting = (resources: unknown[]): CubemapLighting => {
    const result: CubemapLighting = { cubeMap: resources[0] ?? null };
    const prefiltered = resources.slice(1, 7);

    if (prefiltered.length === 6 && prefiltered.every((t) => t)) {
        result.prefilteredCubemaps = prefiltered;
    } else if (prefiltered[0]) {
        result.envAtlas = prefiltered[0];
    }
    return result;
};
