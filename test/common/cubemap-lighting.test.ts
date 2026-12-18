import { expect } from 'chai';
import { describe, it } from 'mocha';

import { getCubemapLighting } from '../../src/common/cubemap-lighting';

describe('getCubemapLighting', () => {
    const cube = { name: 'cube' };
    const atlas = { name: 'atlas' };
    const faces = [1, 2, 3, 4, 5, 6].map((i) => ({ name: `face${i}` }));

    it('uses the 2D texture at index 1 as the env atlas', () => {
        const result = getCubemapLighting([cube, atlas, null, null, null, null, null]);
        expect(result.cubeMap).to.equal(cube);
        expect(result.envAtlas).to.equal(atlas);
        expect(result.prefilteredCubemaps).to.equal(undefined);
    });

    it('uses six prefiltered cubemaps as legacy prefiltered data', () => {
        const result = getCubemapLighting([cube, ...faces]);
        expect(result.cubeMap).to.equal(cube);
        expect(result.prefilteredCubemaps).to.deep.equal(faces);
        expect(result.envAtlas).to.equal(undefined);
    });

    it('gives no prefiltered lighting when there is none', () => {
        const result = getCubemapLighting([cube, null, null, null, null, null, null]);
        expect(result.cubeMap).to.equal(cube);
        expect(result.envAtlas).to.equal(undefined);
        expect(result.prefilteredCubemaps).to.equal(undefined);
    });

    it('does not use the legacy property names', () => {
        const result = getCubemapLighting([cube, ...faces]);
        expect(Object.keys(result).some((k) => k.startsWith('prefilteredCubeMap'))).to.equal(false);
    });
});
