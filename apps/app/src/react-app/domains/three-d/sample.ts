import { BufferGeometry, Color, Float32BufferAttribute } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Join successive rings around +Y. A zero radius is a single pole, not a ring
// of coincident vertices. Offsetting the rings also gives the fins their sweep.
type Ring = [radius: number, height: number, offsetX?: number];

function loft(profile: Ring[], segments = 32) {
  const positions: number[] = [], indices: number[] = [];
  let previous: number[] = [];
  for (const [radius, y, x = 0] of profile) {
    const ring: number[] = [];
    for (let i = 0; i < (radius ? segments : 1); i++) {
      const angle = i * 2 * Math.PI / segments;
      ring.push(positions.length / 3);
      positions.push(x + radius * Math.sin(angle), y, radius * Math.cos(angle));
    }
    if (previous.length) {
      for (let i = 0; i < segments; i++) {
        const a = previous[i % previous.length], b = previous[(i + 1) % previous.length];
        const c = ring[i % ring.length], d = ring[(i + 1) % ring.length];
        if (a !== b) indices.push(a, b, c);
        if (c !== d) indices.push(b, d, c);
      }
    }
    previous = ring;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function surface(name: string, color: number, metallicFactor: number, roughnessFactor: number, ...parts: BufferGeometry[]) {
  const baseColorFactor = [...new Color(color).toArray(), 1];
  return {
    material: { name, pbrMetallicRoughness: { baseColorFactor, metallicFactor, roughnessFactor } },
    geometry: mergeGeometries(parts),
  };
}

function starship() {
  // Local depth of the porthole is measured along +Z from the ship's axis.
  const windowY = 0.22;
  const port = (profile: Ring[]) => loft(profile).rotateX(Math.PI / 2).translate(0, windowY, 0);
  const bolts = Array.from({ length: 8 }, (_, i) => {
    const angle = (i + 0.5) * Math.PI / 4;
    return loft([[0.022, 0], [0.021, 0.014], [0, 0.022]], 8).rotateX(Math.PI / 2)
      .translate(0.38 * Math.cos(angle), windowY + 0.38 * Math.sin(angle), 1.002);
  });
  const fins = [-1, 1].flatMap(side => [0.28, 0.72].map(turn => loft([
    [0, -2.2, 1.43], [0.115, -2.2, 1.43], [0.16, -2.15, 1.43], [0.205, -1.93, 1.4],
    [0.27, -1.68, 1.31], [0.43, -1.4, 1.08], [0.485, -1.22, 0.96],
    [0.37, -0.94, 0.91], [0.22, -0.66, 0.84], [0, -0.38, 0.78],
  ], 16).scale(1, 1, 0.46).rotateY(side * turn * Math.PI)));

  // Three recessed-looking louvers on the back and faceted compass stars on the sides.
  const vents = [0.02, 0.22, 0.42].map((y, i) => loft([[0.9, -0.1], [1, 0], [0.88, 0.025], [0, 0.028]], 16)
    .scale(i === 1 ? 0.32 : 0.26, 1, 0.045).rotateX(-Math.PI / 2).translate(0, y, -0.914 + y * 0.04));
  const star = new BufferGeometry();
  star.setAttribute("position", new Float32BufferAttribute([
    0, 0, 0.98, 0, 0.29, 0.93, -0.06, 0.07, 0.935, -0.22, 0, 0.92, -0.06, -0.07, 0.935,
    0, -0.29, 0.93, 0.06, -0.07, 0.935, 0.22, 0, 0.92, 0.06, 0.07, 0.935,
  ], 3));
  star.setIndex(Array.from({ length: 8 }, (_, i) => [0, i + 1, (i + 1) % 8 + 1]).flat());
  star.computeVertexNormals();
  star.translate(0, 0.18, 0);

  // Primitive order is also the editor's surface order. Keep the hull independent.
  return [
    surface("船体", 0xfff1d9, 0.08, 0.34, loft([
      [0.49, -1.46], [0.61, -1.31], [0.74, -1.06], [0.84, -0.72], [0.9, -0.32],
      [0.92, 0.08], [0.905, 0.45], [0.85, 0.8], [0.76, 1.09],
    ])),
    surface("鼻锥", 0xff552b, 0.12, 0.28, loft([
      [0.74, 1.03], [0.79, 1.065], [0.78, 1.13], [0.71, 1.34], [0.59, 1.59],
      [0.43, 1.84], [0.25, 2.06], [0.13, 2.17], [0.065, 2.195], [0, 2.2],
    ])),
    surface("尾翼", 0x163567, 0.24, 0.32, ...fins),
    surface("舷窗", 0x13a6cd, 0.32, 0.14, port([
      [0.32, 0.978], [0.303, 1.02], [0.25, 1.06], [0.17, 1.091], [0.085, 1.108], [0, 1.113],
    ])),
    surface("星徽与腰线", 0xffaa36, 0.48, 0.29,
      star.clone().rotateY(Math.PI / 2), star.rotateY(-Math.PI / 2),
      loft([[0.71, -1.09], [0.751, -1.08], [0.79, -0.955], [0.75, -0.945]]),
      port([[0.445, 0.93], [0.433, 0.98], [0.407, 1.009], [0.353, 1.009], [0.33, 0.98]])),
    surface("钛银饰件", 0xc4d7e4, 0.8, 0.26, ...bolts,
      loft([[0.78, 0.99], [0.806, 1], [0.8, 1.045], [0.78, 1.064]]),
      loft([[0.51, -1.49], [0.582, -1.45], [0.626, -1.35], [0.59, -1.33]]),
      loft([[0.435, -1.91], [0.51, -1.91], [0.52, -1.88], [0.49, -1.83], [0.46, -1.82]])),
    surface("石墨框与喷管", 0x233049, 0.55, 0.38, ...vents,
      port([[0.46, 0.63], [0.464, 0.88], [0.451, 0.95], [0.42, 0.96], [0.326, 1.02], [0.296, 1.019], [0.29, 0.975]]),
      loft([[0.31, -1.6], [0.44, -1.59], [0.54, -1.47], [0.53, -1.42]]),
      loft([[0.24, -1.66], [0.41, -1.87], [0.44, -1.905], [0.49, -1.86], [0.38, -1.65], [0.37, -1.54]])),
    surface("星光", 0xc0fbff, 0.1, 0.22,
      loft([[0, -1.7], [0.18, -1.69], [0.3, -1.68]]),
      loft([[0.04, -0.04], [0.045, 0], [0, 0.012]], 12).scale(1, 1, 1.7)
        .rotateX(Math.PI / 2).rotateZ(-0.74).translate(-0.13, windowY + 0.135, 1.09)),
  ];
}

const align4 = (n: number) => (n + 3) & ~3;

/** Build the standalone GLB synchronously, without a renderer or external assets. */
export function createSampleGlb(): ArrayBuffer {
  const surfaces = starship();
  const chunks: Uint8Array[] = [];
  const bufferViews: { buffer: number; byteOffset: number; byteLength: number; target: number }[] = [];
  const accessors: { bufferView: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }[] = [];
  let length = 0;
  function append(values: Float32Array | Uint16Array, bounds?: { min: number[]; max: number[] }) {
    const index = values instanceof Uint16Array;
    const bufferView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: values.byteLength, target: index ? 34963 : 34962 });
    chunks.push(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
    length += align4(values.byteLength);
    return accessors.push({
      bufferView, componentType: index ? 5123 : 5126, type: index ? "SCALAR" : "VEC3",
      count: index ? values.length : values.length / 3, ...bounds,
    }) - 1;
  }
  const primitives = surfaces.map(({ geometry }, material) => {
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    const POSITION = append(geometry.attributes.position.array as Float32Array, { min: min.toArray(), max: max.toArray() });
    const NORMAL = append(geometry.attributes.normal.array as Float32Array);
    const indices = append(geometry.index!.array as Uint16Array);
    return { attributes: { POSITION, NORMAL }, indices, material };
  });
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "星舟", mesh: 0 }],
    meshes: [{ primitives }], materials: surfaces.map(s => s.material), buffers: [{ byteLength: length }], bufferViews, accessors,
  }));
  const size = align4(json.length);
  const data = new ArrayBuffer(28 + size + length);
  const view = new DataView(data);
  [0x46546c67, 2, data.byteLength, size, 0x4e4f534a].forEach((word, i) => view.setUint32(i * 4, word, true));
  new Uint8Array(data, 20, size).fill(32).set(json);
  view.setUint32(20 + size, length, true);
  view.setUint32(24 + size, 0x004e4942, true);
  const bin = new Uint8Array(data, 28 + size);
  chunks.forEach((chunk, i) => bin.set(chunk, bufferViews[i].byteOffset));
  return data;
}
