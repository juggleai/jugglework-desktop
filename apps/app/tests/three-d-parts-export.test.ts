import { expect, test } from "bun:test";
import { Group, LoadingManager, Matrix4, Mesh, MeshStandardMaterial, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { exportEditedGlb } from "../src/react-app/domains/three-d/export-glb";
import { checkGlb } from "../src/react-app/domains/three-d/glb-check";

const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), c => c.charCodeAt(0));

function fixture() {
  // Traversal: A0, A1, child, B0, B1, last. All six use the same finish.
  const triangle = (POSITION: number) => ({ attributes: { POSITION, TEXCOORD_0: 3 }, material: 0 });
  const length = 3 * 36 + 24 + png.length;
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, scenes: [{ name: "装配", nodes: [2, 0, 3] }],
    nodes: [
      { mesh: 1, name: "B", translation: [-4, 0, 1] },
      { mesh: 0, name: "child", translation: [1, 2, 3], rotation: [0, Math.sin(0.3), 0, Math.cos(0.3)] },
      { mesh: 1, name: "A", translation: [7, 2, 0], scale: [3, 1, 2], children: [1] },
      { mesh: 0, name: "last" },
    ],
    meshes: [{ primitives: [triangle(2)] }, { primitives: [triangle(0), triangle(1)] }],
    materials: [{ name: "玻璃", alphaMode: "BLEND", doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 1, 0.375], baseColorTexture: { index: 0 } } }],
    images: [{ bufferView: 1, mimeType: "image/png" }], textures: [{ source: 0 }],
    buffers: [{ byteLength: length }], bufferViews: [
      { buffer: 0, byteLength: 132 }, { buffer: 0, byteOffset: 132, byteLength: png.length },
    ],
    accessors: [
      ...[0, 1, 2].map(z => ({ bufferView: 0, byteOffset: z * 36, componentType: 5126, count: 3,
        type: "VEC3", min: [0, 0, z], max: [1, 1, z] })),
      { bufferView: 0, byteOffset: 108, componentType: 5126, count: 3, type: "VEC2" },
    ],
  }));
  const size = (json.length + 3) & ~3;
  const data = new ArrayBuffer(28 + size + ((length + 3) & ~3));
  const view = new DataView(data);
  [0x46546c67, 2, data.byteLength, size, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  new Uint8Array(data, 20, size).fill(32).set(json);
  view.setUint32(20 + size, data.byteLength - 28 - size, true);
  view.setUint32(24 + size, 0x004e4942, true);
  const vertices = new Float32Array(data, 28 + size, 33);
  for (const z of [0, 1, 2]) vertices.set([0, 0, z, 1, 0, z, 0, 1, z], z * 9);
  vertices.set([0, 0, 1, 0, 0, 1], 27);
  new Uint8Array(data, 28 + size + 132).set(png);
  return data;
}

function chunks(data: ArrayBuffer) {
  const length = new DataView(data).getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length))), bin: new Uint8Array(data, 20 + length) };
}

async function load(data: ArrayBuffer) {
  checkGlb(data);
  const manager = new LoadingManager().setURLModifier(() => { throw new Error("Unexpected resource request"); });
  const loader = new GLTFLoader(manager);
  loader.register(parser => ({
    name: "offline-texture",
    async loadTexture(index) {
      const image = parser.json.images[parser.json.textures[index].source];
      expect(new Uint8Array(await parser.getDependency("bufferView", image.bufferView))).toEqual(png);
      return new Texture();
    },
  }));
  const { scene: model } = await loader.parseAsync(data, "");
  const pivot = new Group().add(model);
  const meshes: Mesh[] = [];
  model.traverse(o => { if (o instanceof Mesh) meshes.push(o); });
  const materials = meshes.map(m => m.material as MeshStandardMaterial);
  const surfaces = [...new Set(materials)];
  pivot.updateMatrixWorld(true);
  function part(source: number, name: string) {
    return { source, name, matrix: meshes[source].matrixWorld.clone(), material: materials[source].clone() };
  }
  return { model, pivot, surfaces, meshes, materials, part };
}

test("select occurrences in traversal order, omit hidden/deleted parts, and split shared finishes for instances and copies", async () => {
  const data = fixture(), original = data.slice(0);
  const { model, pivot, surfaces, part } = await load(data);
  expect(surfaces).toHaveLength(1);
  const parts = [part(3, "乙"), part(0, "甲"), part(4, "乙侧"), part(2, "内件"), part(0, "副本")];
  parts[0].material.color.setRGB(0.1, 0.2, 0.3);
  parts[2].material.metalness = 0.65;
  parts[4].material.roughness = 0.2;
  parts[4].matrix.premultiply(new Matrix4().makeTranslation(0, 5, 0));
  const output = exportEditedGlb(data, model, pivot, surfaces, Object.freeze(parts));
  const { json, bin } = chunks(output);
  expect(new Uint8Array(data)).toEqual(new Uint8Array(original));
  expect(bin).toEqual(chunks(original).bin);
  expect(json.scenes[0].name).toBe("装配");
  expect(json.meshes).toHaveLength(5);
  expect(json.materials[0]).toEqual(chunks(original).json.materials[0]);
  const loaded = await load(output);
  expect(loaded.meshes).toHaveLength(5);
  const positions = [0, 0, 1, 2, 0];
  parts.forEach(({ name, matrix, material }, i) => {
    expect(json.meshes[i].name).toBe(name);
    expect(json.meshes[i].primitives).toHaveLength(1);
    expect(json.meshes[i].primitives[0].attributes.POSITION).toBe(positions[i]);
    expect(loaded.meshes[i].userData.name).toBe(name);
    expect(loaded.meshes[i].geometry.attributes.position.getZ(0)).toBe(positions[i]);
    loaded.meshes[i].matrixWorld.elements.forEach((v, j) => expect(v).toBeCloseTo(matrix.elements[j], 10));
    const result = loaded.materials[i];
    expect(result.color.toArray()).toEqual(material.color.toArray());
    expect(result.roughness).toBe(material.roughness);
    expect(result.metalness).toBe(material.metalness);
    expect(result.opacity).toBe(0.375);
    expect(result.transparent).toBe(true);
    expect(result.map).toBeInstanceOf(Texture);
  });
  // Re-edit only one of two still-identical finishes after reloading the exported GLB.
  const next = parts.map(({ name }, i) => loaded.part(i, name));
  next[3].material.roughness = 0.77;
  const again = await load(exportEditedGlb(output, loaded.model, loaded.pivot, loaded.surfaces, next));
  expect(again.materials.map(m => m.roughness)).toEqual([1, 1, 1, 0.77, 0.2]);
});

test("read back N^-1 P part in source units through GLTFLoader, including shear, reflection and stale viewer caches", async () => {
  const data = fixture();
  const { model, pivot, surfaces, part } = await load(data);
  model.scale.setScalar(0.125);
  model.position.set(-2, 1.5, -0.75);
  pivot.updateMatrixWorld(true);
  const parts = [part(2, "嵌套"), part(3, "镜像"), part(1, "倾斜")];
  parts[1].matrix.scale(new Vector3(-1, 2, 3));
  parts[2].matrix.premultiply(new Matrix4().makeRotationX(0.7).scale(new Vector3(2, 0.3, -1.2))
    .multiply(new Matrix4().makeRotationY(-0.6)).multiply(new Matrix4().makeRotationZ(0.8)).setPosition(3, 4, -2));
  pivot.position.set(0.2, -0.7, 1.6);
  pivot.rotation.set(0.3, 1.1, -0.55);
  pivot.scale.set(0.5, 1.25, 2);
  const matrices = parts.map(p => p.matrix.clone());
  const output = exportEditedGlb(data, model, pivot, surfaces, parts);
  expect(pivot.matrix.equals(new Matrix4())).toBe(true);
  expect(parts.map(p => p.matrix)).toEqual(matrices);
  expect(chunks(output).json.nodes).toHaveLength(6); // two shears, one TRS, global pivot
  const loaded = await load(output);
  expect(loaded.meshes).toHaveLength(3);
  loaded.meshes.forEach((mesh, i) => {
    const position = mesh.geometry.attributes.position;
    for (let j = 0; j < position.count; j++) {
      const local = new Vector3().fromBufferAttribute(position, j);
      const expected = local.clone().applyMatrix4(matrices[i]).multiply(pivot.scale).applyEuler(pivot.rotation)
        .add(pivot.position).sub(model.position).divideScalar(model.scale.x);
      expect(local.applyMatrix4(mesh.matrixWorld).distanceTo(expected)).toBeLessThan(1e-9);
    }
  });
});

test("validate the entire original hierarchy and surfaces even when exporting only one part", async () => {
  const data = fixture();
  const { model, pivot, surfaces, part, meshes } = await load(data);
  const parts = [part(0, "保留")];
  const save = () => exportEditedGlb(data, model, pivot, surfaces, parts);
  expect(() => exportEditedGlb(data, model, pivot, [], parts)).toThrow(/surface/);
  pivot.remove(model);
  expect(save).toThrow(/normalization/);
  pivot.add(model);
  meshes[5].material = surfaces[0].clone();
  expect(save).toThrow(/surface|shared/);
  meshes[5].removeFromParent();
  expect(save).toThrow(/scene/);
});

test("reject invalid sources, empty or excessive lists, invalid matrices and over-budget output", async () => {
  const data = fixture();
  const { model, pivot, surfaces, part } = await load(data);
  const first = part(0, "甲");
  const save = (parts: typeof first[]) => exportEditedGlb(data, model, pivot, surfaces, parts);
  expect(() => save([])).toThrow(/empty/);
  expect(() => save(Array(2049).fill(first))).toThrow(/budget/);
  for (const source of [-1, 1.5, 6, NaN]) expect(() => save([{ ...first, source }])).toThrow(/source/);
  const projective = new Matrix4();
  projective.elements[3] = 0.125;
  for (const matrix of [projective, new Matrix4().makeScale(1, 0, 1), new Matrix4().makeTranslation(1e40, 2, 3),
    new Matrix4().makeScale(NaN, 1, 2), new Matrix4().makeTranslation(0, Infinity, 0)]) {
    expect(() => save([{ ...first, matrix }])).toThrow(/matrix/);
  }
  expect(() => save([{ ...first, name: "<bad>" }])).toThrow(/metadata/);
  const variants = Array.from({ length: 513 }, (_, i) => {
    const item = part(0, `副本${i}`);
    item.material.roughness = i / 512;
    return item;
  });
  expect(() => save(variants)).toThrow(/array size/);
});
