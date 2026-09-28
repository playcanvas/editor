// the ply signature, the line that ends its header, and how far into the file that line is looked for
const PLY_MAGIC = 'ply\n';
const PLY_END = '\nend_header\n';
const PLY_SCAN = 64 * 1024;

// the spherical harmonic bands a splat has, by the first `f_rest_<n>` property it lacks
const SH_BANDS: Record<number, number> = { 9: 1, 24: 2, [-1]: 3 };
const SH_PROPS = Array.from({ length: 45 }, (_, i) => `f_rest_${i}`);

const ZIP_EOCD = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;

const NO_BOUNDS = { min: [0, 0, 0], max: [0, 0, 0] };

type Accessor = { count: number; type?: string; min?: number[]; max?: number[] };

type Gltf = {
    accessors?: Accessor[];
    animations?: { name: string; samplers: { input: number }[] }[];
    meshes?: {
        primitives: {
            attributes: Record<string, number>;
            indices?: number;
            mode?: number;
            extensions?: Record<string, unknown>;
        }[];
    }[];
    nodes?: { name?: string; mesh?: number; skin?: number }[];
};

type JsonModel = {
    model: {
        meshes?: { count: number }[];
        meshInstances?: unknown[];
        nodes?: unknown[];
        skins?: unknown[];
        vertices?: Record<string, { data: unknown[] }>[];
    };
};

/**
 * The json chunk of a glb.
 *
 * @param bytes - The glb.
 * @returns The parsed gltf json.
 */
export const glbJson = (bytes: Uint8Array) =>
    JSON.parse(
        new TextDecoder().decode(
            bytes.subarray(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true))
        )
    );

/**
 * What the hosted `animation-meta` job records for the first animation of a glb.
 *
 * @param json - The glb's json chunk.
 * @returns The animation's name and duration.
 */
export const animationMeta = (json: Gltf) => {
    const anim = json.animations?.[0];
    if (!anim) {
        throw new Error('no animations found');
    }
    const times = anim.samplers
        .map((s) => json.accessors?.[s.input])
        .filter((a) => a?.type === 'SCALAR' && a.min?.length === 1 && a.max?.length === 1);
    return {
        name: anim.name,
        duration: times.length ? Math.max(...times.map((a) => a.max[0])) - Math.min(...times.map((a) => a.min[0])) : 0
    };
};

/**
 * What the hosted `model-meta` job records for a glb or legacy json model.
 *
 * @param filename - The model's filename.
 * @param bytes - The model.
 * @returns The meta.
 */
export const modelMeta = (filename: string, bytes: Uint8Array) => {
    if (filename.toLowerCase().endsWith('.json')) {
        const { model } = JSON.parse(new TextDecoder().decode(bytes)) as JsonModel;
        const attributes: Record<string, number> = {};
        let vertices = 0;
        for (const v of model.vertices ?? []) {
            vertices += v.position.data.length / 3;
            for (const key of Object.keys(v)) {
                attributes[key] = (attributes[key] ?? 0) + 1;
            }
        }
        return {
            meshes: model.meshes?.length ?? 0,
            meshInstances: model.meshInstances?.length ?? 0,
            nodes: model.nodes?.length ?? 0,
            skins: model.skins?.length ?? 0,
            vertices,
            triangles: (model.meshes ?? []).reduce((sum, m) => sum + m.count / 3, 0),
            attributes,
            meshCompression: 'none'
        };
    }

    const json = glbJson(bytes) as Gltf;
    const meshes = json.meshes ?? [];
    const nodes = json.nodes ?? [];
    const attributes: Record<string, number> = {};
    const seen = new Set<number>();
    let vertices = 0;
    let triangles = 0;
    let meshCompression = 'none';
    for (const prim of meshes.flatMap((m) => m.primitives)) {
        const v = prim.attributes.POSITION;
        if (v != null && !seen.has(v)) {
            vertices += json.accessors[v].count;
            seen.add(v);
        }

        // hosted counts only primitives that say they are triangle lists
        const i = prim.indices ?? v;
        if (prim.mode === 4 && i != null) {
            triangles += json.accessors[i].count / 3;
        }
        for (const key of Object.keys(prim.attributes)) {
            attributes[key] = (attributes[key] ?? 0) + 1;
        }
        if (prim.extensions?.KHR_draco_mesh_compression) {
            meshCompression = 'draco';
        }
    }

    const instanced = nodes.filter((n) => n.mesh != null);
    return {
        meshes: meshes.reduce((sum, m) => sum + m.primitives.length, 0),
        meshInstances: instanced.reduce((sum, n) => sum + meshes[n.mesh].primitives.length, 0),
        meshInstancesNames: instanced.flatMap((n) => meshes[n.mesh].primitives.map(() => n.name)),
        nodes: nodes.length,
        skins: nodes.filter((n) => n.skin != null).length,
        vertices,
        triangles,
        attributes,
        meshCompression
    };
};

/**
 * The file a zip stores under a name, stored or deflated. Zip64 archives aren't read.
 *
 * @param bytes - The zip.
 * @param name - The entry's path.
 * @returns The entry's bytes.
 */
const unzip = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = bytes.length - 22;
    while (eocd >= 0 && view.getUint32(eocd, true) !== ZIP_EOCD) {
        eocd--;
    }
    if (eocd < 0) {
        throw new Error('Invalid zip');
    }

    const decoder = new TextDecoder();
    let at = view.getUint32(eocd + 16, true);
    for (let n = view.getUint16(eocd + 10, true); n > 0 && view.getUint32(at, true) === ZIP_CENTRAL; n--) {
        const nameLen = view.getUint16(at + 28, true);
        const entry = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen)).replace(/\\/g, '/');
        if (entry === name) {
            const method = view.getUint16(at + 10, true);
            const size = view.getUint32(at + 20, true);
            const local = view.getUint32(at + 42, true);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const data = bytes.subarray(start, start + size);
            if (method === 0) {
                return data;
            }
            const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return new Uint8Array(await new Response(stream).arrayBuffer());
        }
        at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    throw new Error(`Entry not found: ${name}`);
};

/**
 * What the hosted `gsplat-meta` job records for a ply or sog splat, schema defaults filled in.
 *
 * @param filename - The splat's filename.
 * @param bytes - The splat.
 * @returns The meta.
 */
export const gsplatMeta = async (filename: string, bytes: Uint8Array<ArrayBuffer>) => {
    const defaults = { comments: [] as string[], elements: {} };

    if (filename.toLowerCase().endsWith('.sog')) {
        const text = new TextDecoder().decode(await unzip(bytes, 'meta.json'));

        // hosted records an unreadable meta.json as unknown rather than failing
        const json = await Promise.resolve(text)
            .then(JSON.parse)
            .catch(() => null);
        return json
            ? {
                  format: 'SOG',
                  count: json.count,
                  bands: json.shN?.bands ?? -1,
                  bounds: { min: json.means?.mins ?? [0, 0, 0], max: json.means?.maxs ?? [0, 0, 0] },
                  ...defaults
              }
            : { format: '?', count: -1, bands: -1, bounds: NO_BOUNDS, ...defaults };
    }

    const text = new TextDecoder('ascii').decode(bytes.subarray(0, PLY_SCAN));
    const end = text.indexOf(PLY_END);
    if (!text.startsWith(PLY_MAGIC) || end === -1) {
        throw new Error('Invalid ply header');
    }

    const elements: Record<string, { count: number; props: Set<string> }> = {};
    let last: { count: number; props: Set<string> };
    for (const line of text.slice(0, end).split('\n').slice(1)) {
        const [word, a, b] = line.split(' ');
        if (word === 'element') {
            last = elements[a] = { count: parseInt(b, 10), props: new Set() };
        } else if (word === 'property') {
            last.props.add(b);
        } else if (word !== 'comment' && word !== 'format') {
            throw new Error(`Unrecognized header value '${word}' in ply header`);
        }
    }

    const { chunk, vertex, sh } = elements;
    const props = chunk && vertex && sh ? sh.props : vertex.props;
    return {
        format: chunk && vertex && sh ? 'COMPRESSED.PLY' : 'PLY',
        count: vertex.count,
        bands: SH_BANDS[SH_PROPS.findIndex((p) => !props.has(p))] ?? 0,
        bounds: NO_BOUNDS,
        ...defaults
    };
};

/**
 * Reads a png's IHDR and whether a tRNS chunk gives it alpha, as sharp's metadata reports them.
 *
 * @param bytes - The png.
 * @returns Its bits per channel, and whether it is grayscale or has alpha.
 */
export const pngInfo = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let trns = false;
    for (let i = 8; i + 8 <= bytes.length; i += 12 + view.getUint32(i)) {
        const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
        if (type === 'tRNS') {
            trns = true;
        }
        if (trns || type === 'IDAT' || type === 'IEND') {
            break;
        }
    }
    const color = bytes[25];
    return {
        depth: bytes[24] === 16 ? 16 : 8,
        grey: color === 0 || color === 4,
        alpha: color === 4 || color === 6 || trns
    };
};

/**
 * The fuzzy normal map test `texture-meta` runs: nearly every visible pixel decodes to a unit vector.
 *
 * @param px - The image's rgba pixels.
 * @returns Whether it looks like a normal map.
 */
export const isNormalMap = (px: ArrayLike<number>) => {
    let normal = 0;
    let other = 0;
    for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] > 0) {
            const r = px[i] / 128 - 1;
            const g = px[i + 1] / 128 - 1;
            const b = px[i + 2] / 128 - 1;
            const len = Math.sqrt(r * r + g * g + b * b);
            if (len < 0.7 || len > 1.3) {
                other++;
            } else {
                normal++;
            }
        }
    }
    return other / normal < 0.01;
};

/**
 * The ops `texture-meta` writes: the task cleared, then the meta merged under a `compress` the
 * asset already has, with the normal map flag, or put in whole.
 *
 * @param d - The asset document.
 * @param d.task - Its task.
 * @param d.meta - Its meta.
 * @param meta - The new meta.
 * @param normals - Whether the image looks like a normal map.
 * @returns The ops.
 */
export const textureMetaOps = (
    d: { task?: unknown; meta?: Record<string, unknown> & { compress?: Record<string, unknown> } },
    meta: Record<string, unknown>,
    normals: boolean
) => [
    { p: ['task'], oi: null, od: d.task },
    ...(d.meta?.compress
        ? [
              ...Object.entries(meta).map(([key, value]) => ({ p: ['meta', key], oi: value, od: d.meta[key] })),
              { p: ['meta', 'compress', 'normals'], oi: normals, od: d.meta.compress.normals }
          ]
        : [{ p: ['meta'], oi: meta, od: d.meta }])
];
