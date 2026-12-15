import { expect } from 'chai';
import { describe, it } from 'mocha';

import { Unwrap } from '../../../src/common/unwrap';

type Attr = { data: number[]; components: number; type: string };

type Model = ReturnType<typeof model>;

const quad = () => ({
    pos: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    idx: [0, 1, 2, 0, 2, 3]
});

// 4 unshared verts per face, as an exporter with per-face normals produces
const cube = () => {
    const faces = [
        [1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1],
        [-1, -1, 1, -1, 1, 1, -1, 1, -1, -1, -1, -1],
        [-1, 1, -1, -1, 1, 1, 1, 1, 1, 1, 1, -1],
        [-1, -1, 1, -1, -1, -1, 1, -1, -1, 1, -1, 1],
        [-1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
        [1, -1, -1, -1, -1, -1, -1, 1, -1, 1, 1, -1]
    ];
    const pos = faces.flat();
    const idx = faces.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((i) => f * 4 + i));
    return { pos, idx };
};

// 8 shared corners, so faces meeting at a corner must be split apart
const sharedCube = () => ({
    pos: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
    idx: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]
});

const model = ({ pos, idx }: { pos: number[]; idx: number[] }, instances = 1) => ({
    model: {
        nodes: Array.from({ length: instances }, () => ({ scale: [1, 1, 1] })),
        parents: Array.from({ length: instances }, () => -1),
        meshes: [{ vertices: 0, indices: idx }],
        meshInstances: Array.from({ length: instances }, (_, i) => ({ mesh: 0, node: i })),
        vertices: [
            {
                position: { data: pos.slice(), components: 3, type: 'float32' },
                normal: { data: pos.map(() => 0), components: 3, type: 'float32' }
            } as Record<string, Attr>
        ]
    }
});

// mirrors the assets-unwrap worker's 'start' handler
const run = (data: Model, padding = 2) => {
    const u = new Unwrap();
    const res = u.unwrapJsonModel(data, true, padding, true);
    const area = u.calculateMultiAreaOfJsonModel(data);
    return { res, area, uvArea: u.calculateUv1AreaOfJsonModel(data) };
};

const expectValid = (data: Model) => {
    const { indices } = data.model.meshes[0];
    const { position, normal, texCoord1 } = data.model.vertices[0];
    const uv = texCoord1.data;

    expect(texCoord1.components).to.equal(2);
    expect(uv).to.have.length((position.data.length / 3) * 2);
    expect(normal.data).to.have.length(position.data.length);
    for (const v of uv) {
        expect(v).to.be.within(0, 1);
    }
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.slice(i, i + 3).map((v) => [uv[v * 2], uv[v * 2 + 1]]);
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        expect(Math.abs(area)).to.be.greaterThan(0);
    }
};

describe('Unwrap', () => {
    it('writes a valid texCoord1 for a quad', () => {
        const data = model(quad());
        run(data);
        expectValid(data);
    });

    it('writes a valid texCoord1 for a cube', () => {
        const data = model(cube());
        run(data);
        expectValid(data);
    });

    it('splits shared vertices and grows every other attribute to match', () => {
        const data = model(sharedCube());
        run(data);

        const { position } = data.model.vertices[0];
        expect(position.data.length / 3).to.be.greaterThan(8);
        expectValid(data);
    });

    it('ignores existing uvs when unwrapping from scratch', () => {
        const data = model(quad());
        data.model.vertices[0].texCoord0 = { data: [0, 0, 0, 0, 0, 0, 0, 0], components: 2, type: 'float32' };
        run(data);
        expectValid(data);
    });

    it('unwraps a mesh shared by several instances once', () => {
        const data = model(cube(), 2);
        run(data);
        expectValid(data);
    });

    it('reports world and lightmap areas', () => {
        const data = model(cube());
        const { res, area, uvArea } = run(data);

        // each axis sees two 2x2 faces
        expect(area.x).to.be.closeTo(8, 1e-6);
        expect(area.y).to.be.closeTo(8, 1e-6);
        expect(area.z).to.be.closeTo(8, 1e-6);
        expect(uvArea).to.be.greaterThan(0).and.at.most(1);
        expect(res?.totalArea).to.be.greaterThan(0);
    });

    it('uses less of the atlas as padding grows', () => {
        const small = run(model(cube()), 1).uvArea;
        const large = run(model(cube()), 32).uvArea;
        expect(large).to.be.lessThan(small);
    });

    it('reports increasing progress ending at 100', () => {
        const seen: number[] = [];
        const u = new Unwrap();
        u.progress = (p) => seen.push(p);
        u.unwrapJsonModel(model(cube()), true, 2, true);

        expect(seen).to.not.be.empty;
        expect(seen).to.deep.equal(seen.slice().sort((a, b) => a - b));
        expect(seen.at(-1)).to.equal(100);
    });
});
