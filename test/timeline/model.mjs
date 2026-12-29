// Generate a skinned mesh and two animation tracks for the import tests.
export function model(animated) {
    const joints = Array.from({ length: 23 }, (_, i) => i + 1);
    const root = { name: 'Actor', children: [1] };
    /** @type {{ name: string, children?: number[], mesh?: number, skin?: number }[]} */
    const nodes = [
        root,
        { name: 'hips', children: joints.slice(1) },
        ...joints.slice(1).map((i) => ({ name: 'joint' + i }))
    ];
    const gltf = {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes,
        bufferViews: [],
        accessors: []
    };
    const chunks = [];
    let byteLength = 0;
    function accessor(type, width, data, bounds = {}) {
        const bytes = Buffer.from(data.buffer);
        chunks.push(bytes);
        const bufferView = gltf.bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length }) - 1;
        byteLength += bytes.length;
        return (
            gltf.accessors.push({
                bufferView,
                componentType: data instanceof Uint8Array ? 5121 : 5126,
                type,
                count: data.length / width,
                ...bounds
            }) - 1
        );
    }

    if (animated) {
        const input = accessor('SCALAR', 1, new Float32Array([0, 0.5, 1, 1.5]), { min: [0], max: [1.5] });
        gltf.animations = ['SlowCycle', 'FastCycle'].map((name, i) => {
            const heights = i ? [0.6, 0.8, 0.5, 0.6] : [0.4, 0.5, 0.55, 0.4];
            const positions = new Float32Array(heights.flatMap((y) => [0, y, 0]));
            const angles = [0, 0.3, -0.2, 0].map((a) => a * (i + 1));
            const rotations = new Float32Array(angles.flatMap((a) => [0, 0, Math.sin(a), Math.cos(a)]));
            return {
                name,
                samplers: [
                    { input, output: accessor('VEC3', 3, positions) },
                    { input, output: accessor('VEC4', 4, rotations) }
                ],
                channels: [
                    { sampler: 0, target: { node: 1, path: 'translation' } },
                    ...joints.slice(1).map((node) => ({ sampler: 1, target: { node, path: 'rotation' } }))
                ]
            };
        });
    } else {
        gltf.skins = [{ joints, skeleton: 1 }];
        gltf.meshes = Array.from({ length: 9 }, (_, i) => {
            const y = i / 8;
            const positions = new Float32Array([-0.25, y, 0, 0.25, y, 0, 0, y + 0.125, 0]);
            const attributes = {
                POSITION: accessor('VEC3', 3, positions, { min: [-0.25, y, 0], max: [0.25, y + 0.125, 0] }),
                JOINTS_0: accessor('VEC4', 4, new Uint8Array([0, 0, 0, 0, i + 1, 0, 0, 0, i + 10, 0, 0, 0])),
                WEIGHTS_0: accessor('VEC4', 4, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]))
            };
            root.children.push(nodes.push({ name: 'part' + i, mesh: i, skin: 0 }) - 1);
            return { name: 'mesh' + i, primitives: [{ attributes }] };
        });
    }

    gltf.buffers = [{ byteLength }];
    const json = JSON.stringify(gltf);
    const padded = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
    const header = Buffer.alloc(20);
    header.write('glTF');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(28 + padded.length + byteLength, 8);
    header.writeUInt32LE(padded.length, 12);
    header.write('JSON', 16);
    const bin = Buffer.alloc(8);
    bin.writeUInt32LE(byteLength);
    bin.write('BIN', 4);
    return Buffer.concat([header, padded, bin, ...chunks]);
}
