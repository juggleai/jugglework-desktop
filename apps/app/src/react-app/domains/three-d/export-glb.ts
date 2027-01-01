import { LinearSRGBColorSpace, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Vector3 } from "three";
import { checkGlb } from "./glb-check";

// Only the fields we use from the closed schema accepted by checkGlb.
type Primitive = { material?: number; attributes: { POSITION: number }; indices?: number };
type Material = {
  name?: string;
  pbrMetallicRoughness?: { baseColorFactor?: number[]; metallicFactor?: number; roughnessFactor?: number };
};
type Document = {
  scenes: { nodes: number[] }[];
  nodes: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes: { name?: string; primitives: Primitive[] }[];
  accessors: { count: number }[];
  materials?: Material[];
};
type Part = {
  source: number; // Mesh occurrence in the original model's traversal, including instances
  matrix: Matrix4; // geometry local to pivot local (includes normalization, excludes pivot)
  material: MeshStandardMaterial;
  name: string;
};

function requireSafe(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`Cannot export GLB: ${reason}`);
}

function isZero({ x, y, z }: { x: number; y: number; z: number }) {
  return x === 0 && y === 0 && z === 0;
}

function transform(doc: Document, model: Object3D, pivot: Object3D) {
  const s = model.scale.x;
  requireSafe(model.parent === pivot && model.matrixAutoUpdate && pivot.matrixAutoUpdate && !model.pivot && !pivot.pivot
    && s > 0 && Number.isFinite(s) && model.scale.y === s && model.scale.z === s
    && model.quaternion.w === 1 && isZero(model.quaternion)
    && model.position.toArray().every(Number.isFinite), "invalid viewer normalization");
  const { scale, quaternion, position } = pivot;
  requireSafe(scale.toArray().every(v => Math.fround(v) > 0 && Number.isFinite(Math.fround(v)))
    && Math.abs(quaternion.lengthSq() - 1) < 1e-6 && position.toArray().every(Number.isFinite), "invalid pivot");
  if (scale.x === 1 && scale.y === 1 && scale.z === 1 && isZero(position) && isZero(quaternion)) return;

  // N(x) = s*x + t. N^-1 P N retains P's linear part and translates by
  // (R*S*t - t + p)/s, including the actual ground correction in p.
  const translation = model.position.clone().multiply(scale).applyQuaternion(quaternion)
    .sub(model.position).add(position).divideScalar(s);
  requireSafe(translation.toArray().every(v => Number.isFinite(Math.fround(v))), "transform out of range");
  const scene = doc.scenes[0];
  const root = doc.nodes.push({
    children: scene.nodes, translation: translation.toArray(), rotation: quaternion.toArray(), scale: scale.toArray(),
  }) - 1;
  scene.nodes = [root];
}

function bindSurfaces(doc: Document, model: Object3D, surfaces: readonly MeshStandardMaterial[]) {
  const bindings = new Map<Primitive, MeshStandardMaterial>();
  const instances: Primitive[] = [];
  const sources = new Map<MeshStandardMaterial, number | undefined>();

  function bind(primitive: Primitive, object: Object3D) {
    requireSafe(object instanceof Mesh && object.material instanceof MeshStandardMaterial, "expected a standard mesh");
    const material = object.material;
    const index = primitive.material;
    const source = index === undefined ? undefined : doc.materials![index];
    requireSafe(object.geometry.attributes.position?.count === doc.accessors[primitive.attributes.POSITION].count
      && object.geometry.index?.count === (primitive.indices === undefined ? undefined : doc.accessors[primitive.indices].count)
      && material.name === (source?.name ?? ""), "primitive mismatch");
    if (!sources.has(material)) {
      requireSafe(surfaces[sources.size] === material, "surface order mismatch");
      sources.set(material, index);
    }
    requireSafe(sources.get(material) === index && (!bindings.has(primitive) || bindings.get(primitive) === material),
      "inconsistent shared material");
    bindings.set(primitive, material);
    instances.push(primitive);
  }

  // For triangle-only GLBs GLTFLoader returns a Mesh for one primitive,
  // otherwise a Group with primitive meshes before the authored children.
  function visit(object: Object3D, id: number) {
    const node = doc.nodes[id];
    const primitives = node.mesh === undefined ? [] : doc.meshes[node.mesh].primitives;
    const children = node.children ?? [];
    const offset = primitives.length > 1 ? primitives.length : 0;
    requireSafe(object.children.length === offset + children.length && (object instanceof Mesh) === (primitives.length === 1)
      && (object.userData.name ?? "") === (node.name ?? ""), "node mismatch");
    primitives.forEach((primitive, i) => {
      const mesh = offset ? object.children[i] : object;
      requireSafe(!offset || mesh.children.length === 0, "unexpected primitive children");
      bind(primitive, mesh);
    });
    children.forEach((child, i) => visit(object.children[offset + i], child));
  }
  const roots = doc.scenes[0].nodes;
  requireSafe(model.children.length === roots.length, "scene mismatch");
  roots.forEach((id, i) => visit(model.children[i], id));
  requireSafe(sources.size === surfaces.length, "surface count mismatch");
  return { bindings, instances };
}

// GLTFLoader decomposes each node matrix into TRS. For shear, one-sided Jacobi
// rotations make the columns of A*V orthogonal, so both nodes in (A*V)*V^T
// survive that decomposition. Ordinary TRS needs no rotations or extra node.
function partTransform(matrix: Matrix4, model: Object3D) {
  requireSafe(matrix instanceof Matrix4, "invalid part matrix");
  const e = matrix.elements;
  requireSafe(e.length === 16 && e.every(Number.isFinite) && e[3] === 0 && e[7] === 0 && e[11] === 0
    && Math.abs(e[15] - 1) <= Number.EPSILON, "invalid part matrix");

  // A = N^-1 * matrix. Use live normalization, not the viewer's cached matrices.
  const s = 1 / model.scale.x;
  const outer = new Matrix4().makeScale(s, s, s).multiply(matrix);
  outer.setPosition(new Vector3().setFromMatrixPosition(matrix).sub(model.position).multiplyScalar(s));
  outer.elements[15] = 1;
  const a = new Vector3(), b = new Vector3();
  const volume = [0, 1, 2].reduce((v, i) => v * a.setFromMatrixColumn(outer, i).length(), 1);
  requireSafe(outer.elements.every(v => Number.isFinite(Math.fround(v)))
    && Math.abs(outer.determinant()) > 1e-14 * volume, "singular or out-of-range part matrix");

  const basis = new Matrix4(), rotation = new Matrix4();
  for (let sweep = 0; sweep < 12; sweep++) {
    let changed = false;
    for (let axis = 0; axis < 3; axis++) {
      a.setFromMatrixColumn(outer, (axis + 1) % 3);
      b.setFromMatrixColumn(outer, (axis + 2) % 3);
      const dot = a.dot(b);
      if (Math.abs(dot) <= 1e-14 * a.length() * b.length()) continue;
      const angle = Math.atan(2 * dot / (a.lengthSq() - b.lengthSq())) / 2;
      if (axis === 0) rotation.makeRotationX(angle);
      else if (axis === 1) rotation.makeRotationY(angle);
      else rotation.makeRotationZ(angle);
      outer.multiply(rotation);
      basis.multiply(rotation);
      changed = true;
    }
    if (!changed) {
      const scales = new Vector3().setFromMatrixScale(outer);
      requireSafe(scales.toArray().every(v => Math.fround(v) > 0 && Number.isFinite(Math.fround(v))), "part matrix scale out of range");
      return { outer: outer.toArray(), inner: sweep ? basis.transpose().toArray() : undefined };
    }
  }
  throw new Error("Cannot export GLB: unstable part matrix");
}

function rebuildParts(doc: Document, model: Object3D, instances: Primitive[], parts: readonly Part[]) {
  requireSafe(Array.isArray(parts) && parts.length > 0 && parts.length <= 2048, "empty or over-budget parts");
  const bindings = new Map<Primitive, MeshStandardMaterial>();
  doc.nodes = [];
  doc.meshes = [];
  const scene = doc.scenes[0];
  scene.nodes = [];
  for (const part of parts) {
    requireSafe(part && Number.isInteger(part.source) && part.source >= 0 && part.source < instances.length, "invalid part source");
    const { source, name, material, matrix } = part;
    requireSafe(typeof name === "string" && name.length <= 512 && material instanceof MeshStandardMaterial, "invalid part name or material");
    const { outer, inner } = partTransform(matrix, model);
    // Each occurrence needs its own key for updateMaterials, even copies of the same mesh.
    const primitive = { ...instances[source] };
    bindings.set(primitive, material);
    const mesh = doc.meshes.push({ name, primitives: [primitive] }) - 1;
    scene.nodes.push(doc.nodes.length);
    if (inner) doc.nodes.push({ matrix: outer, children: [doc.nodes.length + 1] });
    doc.nodes.push({ name, mesh, matrix: inner ?? outer });
  }
  return bindings;
}

function updateMaterials(doc: Document, bindings: Map<Primitive, MeshStandardMaterial>) {
  // Different vertex attributes can cause the loader to clone one material.
  // Keep its original slot for unchanged users, splitting only distinct edits.
  const groups = new Map<number | undefined, Map<string, { material: Material; primitives: Primitive[] }>>();
  const unchanged = new Set<number | undefined>();
  for (const { primitives } of doc.meshes) for (const primitive of primitives) {
    const index = primitive.material;
    const surface = bindings.get(primitive);
    if (!surface) { unchanged.add(index); continue; } // unused mesh definition
    const source = index === undefined ? {} : doc.materials![index];
    const pbr = { ...source.pbrMetallicRoughness };
    const [red, green, blue, alpha] = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const { r, g, b } = surface.color.getRGB({ r: 0, g: 0, b: 0 }, LinearSRGBColorSpace);
    const { metalness, roughness } = surface;
    requireSafe([r, g, b, metalness, roughness].every(v => v >= 0 && v <= 1), "invalid PBR factor");
    const colorChanged = r !== red || g !== green || b !== blue;
    const metalChanged = metalness !== (pbr.metallicFactor ?? 1);
    const roughChanged = roughness !== (pbr.roughnessFactor ?? 1);
    if (!colorChanged && !metalChanged && !roughChanged) { unchanged.add(index); continue; }
    if (colorChanged) pbr.baseColorFactor = [r, g, b, alpha];
    if (metalChanged) pbr.metallicFactor = metalness;
    if (roughChanged) pbr.roughnessFactor = roughness;
    let variants = groups.get(index);
    if (!variants) {
      variants = new Map();
      groups.set(index, variants);
    }
    const key = JSON.stringify([r, g, b, metalness, roughness]);
    let variant = variants.get(key);
    if (!variant) {
      variant = { material: { ...source, pbrMetallicRoughness: pbr }, primitives: [] };
      variants.set(key, variant);
    }
    variant.primitives.push(primitive);
  }
  for (const [index, variants] of groups) {
    const materials = doc.materials ??= [];
    let slot = unchanged.has(index) ? undefined : index;
    for (const { material, primitives } of variants.values()) {
      const target = slot ?? materials.length;
      materials[target] = material;
      for (const primitive of primitives) primitive.material = target;
      slot = undefined;
    }
  }
}

/** Patch only a private JSON copy; never update the viewer's cached matrices or re-encode the BIN. */
export function exportEditedGlb(
  data: ArrayBuffer, model: Object3D, pivot: Object3D, surfaces: readonly MeshStandardMaterial[],
  parts?: readonly Part[],
): ArrayBuffer {
  checkGlb(data);
  const length = new DataView(data).getUint32(12, true);
  const doc: Document = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)));
  const { bindings, instances } = bindSurfaces(doc, model, surfaces);
  updateMaterials(doc, parts === undefined ? bindings : rebuildParts(doc, model, instances, parts));
  transform(doc, model, pivot);

  const json = new TextEncoder().encode(JSON.stringify(doc));
  const size = (json.length + 3) & ~3;
  const output = new ArrayBuffer(data.byteLength - length + size);
  const header = new DataView(output);
  new Uint8Array(output, 0, 20).set(new Uint8Array(data, 0, 20));
  header.setUint32(8, output.byteLength, true);
  header.setUint32(12, size, true);
  new Uint8Array(output, 20, size).fill(32).set(json);
  new Uint8Array(output, 20 + size).set(new Uint8Array(data, 20 + length));
  checkGlb(output);
  return output;
}
